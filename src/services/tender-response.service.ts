import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { PDFDocument } from "pdf-lib";
import { db } from "../config/database.js";
import { Prisma } from "../generated/prisma/client.js";
import { HttpError } from "../utils/http-error.js";
import { approvedForm, hash, lockTender } from "./procurement.service.js";

const include = {
  tender: { include: { society: { select: { societyName: true } } } },
  files: { select: { id: true, field: true, name: true } },
};
const invalid = () =>
  new HttpError(
    403,
    "Check the private invitation link and the email address it was sent to.",
  );
function signature(key: string, text: string) {
  return createHmac("sha256", key).update(text).digest("hex");
}
export async function exchange(input: unknown) {
  const { token, email } = z
    .object({
      token: z.string().regex(/^[a-f0-9]{64}$/),
      email: z.email().max(254),
    })
    .parse(input);
  const invite = await db.pmcTenderInvitation.findUnique({
    where: { tokenHash: hash(token) },
  });
  if (
    !invite ||
    invite.email !== email.trim().toLowerCase() ||
    invite.delivery !== "SENT"
  )
    throw invalid();
  const payload = invite.id + "." + String(Date.now() + 8 * 3600000);
  return { access: payload + "." + signature(invite.tokenHash!, payload) };
}
export async function verifyAccess(header?: string) {
  const match = /^Bearer ([a-zA-Z0-9_-]+)\.(\d{13})\.([a-f0-9]{64})$/.exec(
    header || "",
  );
  if (!match || Number(match[2]) <= Date.now()) throw invalid();
  const invite = await db.pmcTenderInvitation.findUnique({
    where: { id: match[1] },
    select: { id: true, tenderId: true, tokenHash: true, delivery: true },
  });
  if (
    !invite?.tokenHash ||
    invite.delivery !== "SENT" ||
    !timingSafeEqual(
      Buffer.from(match[3], "hex"),
      Buffer.from(
        signature(invite.tokenHash, match[1] + "." + match[2]),
        "hex",
      ),
    )
  )
    throw invalid();
  return { id: invite.id, tenderId: invite.tenderId };
}
type Identity = Awaited<ReturnType<typeof verifyAccess>>;
export async function responseView(identity: Identity) {
  const row = await db.pmcTenderInvitation.findUniqueOrThrow({
    where: { id: identity.id },
    include,
  });
  return {
    society: row.tender.society.societyName,
    developer: row.name,
    email: row.email,
    closesAt: row.tender.closesAt,
    form: approvedForm(row.tender),
    answers: row.answers,
    files: row.files,
    signedAt: row.signedAt,
    signer: row.signer,
    designation: row.designation,
    closed:
      row.tender.stage !== "FLOATED" ||
      !row.tender.closesAt ||
      row.tender.closesAt.getTime() <= Date.now(),
  };
}
async function writable(tx: Prisma.TransactionClient, identity: Identity) {
  await lockTender(tx, identity.tenderId);
  const row = await tx.pmcTenderInvitation.findUniqueOrThrow({
    where: { id: identity.id },
    include,
  });
  if (
    row.signedAt ||
    row.tender.stage !== "FLOATED" ||
    !row.tender.closesAt ||
    row.tender.closesAt.getTime() <= Date.now()
  )
    throw new HttpError(409, "This bid is closed for changes.");
  return row;
}
export async function saveResponse(
  identity: Identity,
  input: unknown,
  sign: boolean,
) {
  const data = z
    .object({
      answers: z.record(z.string(), z.string().trim().max(8000)),
      signer: z.string().trim().max(160).optional(),
      designation: z.string().trim().max(160).optional(),
      consent: z.boolean().optional(),
    })
    .parse(input);
  await db.$transaction(async (tx) => {
    const row = await writable(tx, identity),
      form = approvedForm(row.tender),
      allowed = new Set(form.fields.map((f) => f.id));
    if (Object.keys(data.answers).some((k) => !allowed.has(k)))
      throw new HttpError(
        400,
        "An answer refers to a field outside the approved tender.",
      );
    if (sign) {
      if (!data.consent || !data.signer || !data.designation)
        throw new HttpError(
          400,
          "Confirm the declaration and enter the authorized signatory’s name and designation.",
        );
      for (const f of form.fields) {
        const value = data.answers[f.id];
        if (
          f.required &&
          (f.kind === "document"
            ? !row.files.some((d) => d.field === f.id)
            : !value)
        )
          throw new HttpError(400, "Complete " + f.label + ".");
        if (f.kind === "number" && value && !Number.isFinite(Number(value)))
          throw new HttpError(400, "Enter a number for " + f.label + ".");
      }
    }
    await tx.pmcTenderInvitation.update({
      where: { id: row.id },
      data: {
        answers: data.answers,
        ...(sign
          ? {
              signer: data.signer,
              designation: data.designation,
              signedAt: new Date(),
            }
          : {}),
      },
    });
    if (sign)
      await tx.pmcTender.update({
        where: { id: row.tenderId },
        data: { comparison: Prisma.DbNull, revision: { increment: 1 } },
      });
  });
}
export async function uploadEvidence(
  identity: Identity,
  field: string,
  file?: Express.Multer.File,
) {
  if (!file || !file.buffer.subarray(0, 5).equals(Buffer.from("%PDF-")))
    throw new HttpError(400, "Attach a readable PDF.");
  try {
    await PDFDocument.load(file.buffer);
  } catch {
    throw new HttpError(400, "Attach an unlocked, readable PDF.");
  }
  await db.$transaction(async (tx) => {
    const row = await writable(tx, identity);
    if (!approvedForm(row.tender).fields.some((f) => f.id === field))
      throw new HttpError(400, "Choose an approved bid field.");
    if (row.files.length >= 60)
      throw new HttpError(400, "A bid can include up to 60 supporting files.");
    await tx.pmcBidFile.create({
      data: {
        invitationId: row.id,
        name: file.originalname.replace(/[\r\n\\/]/g, "_").slice(-180),
        field,
        bytes: Uint8Array.from(file.buffer),
      },
    });
  });
}
export async function removeEvidence(identity: Identity, id: string) {
  await db.$transaction(async (tx) => {
    await writable(tx, identity);
    await tx.pmcBidFile.delete({ where: { id, invitationId: identity.id } });
  });
}
