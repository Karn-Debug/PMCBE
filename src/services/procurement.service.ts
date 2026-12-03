import { z } from "zod";
import { randomBytes, createHash } from "node:crypto";
import { db } from "../config/database.js";
import { Prisma } from "../generated/prisma/client.js";
import { HttpError } from "../utils/http-error.js";
import {
  findSociety,
  societyNumber,
  societyRef,
} from "./atelier-society.service.js";
import { readBidEvidence } from "./tender-evidence.service.js";
import {
  draftForms,
  formSchema,
  compareForms,
} from "./procurement-form.service.js";
import {
  tenderPdf,
  tenderMail,
  mailSettings,
} from "./tender-delivery.service.js";
export const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
import {
  tenderSociety as brief,
  issuedForm,
  tenderDetails,
} from "./issued-tender.service.js";
const fileMeta = { id: true, name: true, field: true, createdAt: true };
const tenderQuery = {
  society: { select: brief },
  invitations: {
    select: {
      id: true,
      developerId: true,
      name: true,
      email: true,
      delivery: true,
      sentAt: true,
      signedAt: true,
      signer: true,
      designation: true,
      answers: true,
      assessment: true,
      research: true,
      files: { select: fileMeta },
    },
    orderBy: { name: "asc" as const },
  },
};
const revisionField = z.number().int().nonnegative();
export const approvedForm = (t: {
  selected: number | null;
  variants: unknown;
}) => formSchema.parse(z.array(formSchema).parse(t.variants)[t.selected ?? -1]);
async function owned(workspaceId: string, id: string) {
  return db.pmcTender.findFirstOrThrow({
    where: { id, society: { workspaceId } },
    include: tenderQuery,
  });
}
export async function getTender(workspaceId: string, id: string) {
  const t = await owned(workspaceId, id);
  return {
    ...t,
    variants: z
      .array(formSchema)
      .parse(t.variants)
      .map((v, i) =>
        t.selected === i ? issuedForm(tenderDetails(t.society), v) : v,
      ),
    societyId: societyRef(t.societyNumber),
    invitations: t.invitations.map((i) =>
      i.signedAt ? i : { ...i, answers: {}, files: [] },
    ),
  };
}
export async function listTenders(workspaceId: string) {
  const rows = await db.pmcTender.findMany({
    where: { society: { workspaceId } },
    select: {
      id: true,
      stage: true,
      updatedAt: true,
      society: { select: brief },
      invitations: { select: { signedAt: true } },
    },
    orderBy: { updatedAt: "desc" },
  });
  return rows.map(({ invitations, society, ...r }) => ({
    ...r,
    societyName: society.societyName,
    societyId: societyRef(society.number),
    invited: invitations.length,
    submitted: invitations.filter((i) => i.signedAt).length,
  }));
}
export async function createTender(workspaceId: string, input: unknown) {
  const { societyId } = z.object({ societyId: z.string() }).parse(input);
  const s = await findSociety(workspaceId, societyNumber(societyId));
  // The unique society foreign key enforces one tender across concurrent requests.
  await db.pmcTender.createMany({
    data: [{ societyNumber: s.number }],
    skipDuplicates: true,
  });
  return db.pmcTender.findUniqueOrThrow({
    where: { societyNumber: s.number },
    select: { id: true },
  });
}
async function changed(
  id: string,
  revision: number,
  stage: "DRAFT" | "APPROVED" | "FLOATED",
  data: Prisma.PmcTenderUpdateManyMutationInput,
) {
  const result = await db.pmcTender.updateMany({
    where: { id, revision, stage },
    data: { ...data, revision: { increment: 1 } },
  });
  if (!result.count)
    throw new HttpError(
      409,
      "This tender has changed. Reopen it before continuing.",
    );
}
export async function generate(
  workspaceId: string,
  id: string,
  input: unknown,
) {
  const { revision, index, instruction } = z
    .object({
      revision: revisionField,
      index: z.number().int().min(0).max(2).optional(),
      instruction: z.string().trim().max(2500).default(""),
    })
    .parse(input);
  const t = await owned(workspaceId, id);
  if (t.stage !== "DRAFT" || t.revision !== revision)
    throw new HttpError(409, "Only the current draft can be revised.");
  const previous = z.array(formSchema).parse(t.variants);
  if (index !== undefined && !previous[index])
    throw new HttpError(400, "Choose a generated draft to revise.");
  const generated = await draftForms(
    t.society.societyName,
    instruction,
    index === undefined ? undefined : previous[index],
  );
  const variants =
    index === undefined
      ? generated
      : previous.map((v, i) => (i === index ? generated[0] : v));
  const log = z
    .array(z.object({ request: z.string(), reply: z.string() }))
    .parse(t.conversation);
  await changed(id, revision, "DRAFT", {
    variants,
    conversation: [
      ...log,
      {
        request: instruction || "Generate three tender forms",
        reply:
          index === undefined
            ? "Three draft forms are ready for review."
            : "Updated " + variants[index].title + ".",
      },
    ],
  });
}
export async function approve(workspaceId: string, id: string, input: unknown) {
  const { revision, index, closesAt } = z
    .object({
      revision: revisionField,
      index: z.number().int().min(0).max(2),
      closesAt: z.iso.datetime(),
    })
    .parse(input);
  const t = await owned(workspaceId, id);
  if (!z.array(formSchema).parse(t.variants)[index])
    throw new HttpError(400, "Choose a generated form.");
  if (Date.parse(closesAt) <= Date.now())
    throw new HttpError(400, "Choose a future submission deadline.");
  await changed(id, revision, "DRAFT", {
    selected: index,
    closesAt: new Date(closesAt),
    stage: "APPROVED",
  });
}
export async function approvedPdf(workspaceId: string, id: string) {
  const t = await owned(workspaceId, id);
  if (!t.closesAt || t.selected === null)
    throw new HttpError(409, "Approve a form first.");
  return tenderPdf(tenderDetails(t.society), approvedForm(t), t.closesAt);
}
export async function lockTender(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM "PmcTender" WHERE id=${id} FOR UPDATE`;
}
export async function floatTender(
  workspaceId: string,
  id: string,
  input: unknown,
) {
  const { developerIds } = z
    .object({ developerIds: z.array(z.string()).min(1).max(50) })
    .parse(input);
  const developers = await db.pmcDeveloper.findMany({
    where: { workspaceId, id: { in: developerIds } },
  });
  if (developers.length !== new Set(developerIds).size)
    throw new HttpError(400, "Choose developers from this workspace.");
  const recipientsToInvite = developers.map(
    ({ id: developerId, name, email }) => {
      if (!email)
        throw new HttpError(
          400,
          "Add an invitation email for " +
            name +
            " in the developer vault first.",
        );
      return { developerId, name, email, tenderId: id };
    },
  );
  mailSettings();
  const t = await db.$transaction(async (tx) => {
    await lockTender(tx, id);
    const tender = await tx.pmcTender.findFirstOrThrow({
      where: { id, society: { workspaceId } },
      include: { society: { select: brief } },
    });
    if (
      !["APPROVED", "FLOATED"].includes(tender.stage) ||
      !tender.closesAt ||
      tender.closesAt.getTime() <= Date.now()
    )
      throw new HttpError(
        409,
        "Approve an open tender before sending invitations.",
      );
    await tx.pmcTenderInvitation.createMany({
      data: recipientsToInvite,
      skipDuplicates: true,
    });
    await tx.pmcTender.update({ where: { id }, data: { stage: "FLOATED" } });
    return tender;
  });
  const details = tenderDetails(t.society);
  const pdf = await tenderPdf(details, approvedForm(t), t.closesAt!);
  const recipients = await db.pmcTenderInvitation.findMany({
    where: { tenderId: id, developerId: { in: developerIds } },
  });
  async function deliver(i: (typeof recipients)[number]) {
    const recipient = recipientsToInvite.find(
      (r) => r.developerId === i.developerId,
    )!;
    const token = randomBytes(32).toString("hex"),
      tokenHash = hash(token);
    const claim = await db.pmcTenderInvitation.updateMany({
      where: {
        id: i.id,
        tender: { stage: "FLOATED" },
        OR: [
          { delivery: { in: ["PENDING", "FAILED"] } },
          { delivery: "SENDING", leaseUntil: { lt: new Date() } },
        ],
      },
      data: {
        delivery: "SENDING",
        email: recipient.email,
        name: recipient.name,
        tokenHash,
        leaseUntil: new Date(Date.now() + 10 * 60000),
      },
    });
    if (!claim.count) return;
    try {
      await tenderMail.send(
        recipient.email,
        recipient.name,
        details,
        token,
        pdf,
        t.closesAt!,
      );
    } catch {
      await db.pmcTenderInvitation.updateMany({
        where: { id: i.id, tokenHash },
        data: { delivery: "FAILED", leaseUntil: null },
      });
      return;
    }
    await db.pmcTenderInvitation.updateMany({
      where: { id: i.id, tokenHash },
      data: { delivery: "SENT", sentAt: new Date(), leaseUntil: null },
    });
  }
  for (let n = 0; n < recipients.length; n += 5)
    await Promise.all(recipients.slice(n, n + 5).map(deliver));
}
export async function compare(workspaceId: string, id: string) {
  const t = await owned(workspaceId, id);
  const signed = t.invitations.filter((i) => i.signedAt);
  if (t.stage !== "FLOATED" || signed.length < 2)
    throw new HttpError(409, "Two signed bids are needed for a comparison.");
  const reviewed = await db.pmcBidFile.findMany({
    where: { invitation: { tenderId: id, signedAt: { not: null } } },
    select: { invitationId: true, field: true, name: true, review: true },
  });
  if (reviewed.some((f) => !f.review))
    throw new HttpError(
      409,
      "Finish reviewing the signed bid documents before comparison.",
    );
  const bids = signed.map((i) => ({
    invitationId: i.id,
    developer: i.name,
    answers: i.answers,
    files: reviewed.filter((f) => f.invitationId === i.id),
  }));
  const form = approvedForm(t);
  const comparison = await compareForms(
    issuedForm(tenderDetails(t.society), form),
    bids,
  );
  const recommended = signed.find((i) => i.id === comparison.recommendedId);
  if (recommended) {
    // An incomplete bid can be submitted, but AI needs substantive evidence in both sections to recommend it.
    const assessment = z
      .object({
        rows: z.array(z.object({ id: z.string(), quality: z.string() })),
      })
      .safeParse(recommended.assessment);
    const addressed = new Set(
      assessment.data?.rows
        .filter((r) => ["Specific", "Partial"].includes(r.quality))
        .map((r) => r.id),
    );
    if (
      !["Technical bid", "Financial bid"].every((section) =>
        form.fields.some((f) => f.section === section && addressed.has(f.id)),
      )
    ) {
      comparison.recommendedId = "";
      comparison.rationale =
        "A recommendation requires a scored response in both bid sections. Review the missing information before selecting a developer.";
    }
  }
  await changed(id, t.revision, "FLOATED", { comparison });
}
export async function award(workspaceId: string, id: string, input: unknown) {
  const { invitationId, revision } = z
    .object({ invitationId: z.string(), revision: revisionField })
    .parse(input);
  await db.$transaction(async (tx) => {
    await lockTender(tx, id);
    const bid = await tx.pmcTenderInvitation.findFirst({
      where: {
        id: invitationId,
        tenderId: id,
        signedAt: { not: null },
        tender: { society: { workspaceId } },
      },
    });
    if (!bid) throw new HttpError(400, "Choose a signed bid from this tender.");
    const result = await tx.pmcTender.updateMany({
      where: { id, stage: "FLOATED", revision },
      data: { winnerId: bid.id, stage: "AWARDED", revision: { increment: 1 } },
    });
    if (!result.count)
      throw new HttpError(
        409,
        "The tender changed. Review the current bids before awarding.",
      );
  });
}
export async function bidEvidence(
  workspaceId: string,
  id: string,
  fileId: string,
) {
  return db.pmcBidFile.findFirstOrThrow({
    where: {
      id: fileId,
      invitation: {
        signedAt: { not: null },
        tenderId: id,
        tender: { society: { workspaceId } },
      },
    },
  });
}

export async function reopen(workspaceId: string, id: string, input: unknown) {
  const { revision } = z.object({ revision: revisionField }).parse(input);
  await owned(workspaceId, id);
  await changed(id, revision, "APPROVED", {
    stage: "DRAFT",
    selected: null,
    closesAt: null,
  });
}

export async function prepareComparison(workspaceId: string, id: string) {
  const tender = await db.pmcTender.findFirstOrThrow({
    where: { id, society: { workspaceId } },
    select: {
      stage: true,
      _count: {
        select: { invitations: { where: { signedAt: { not: null } } } },
      },
    },
  });
  if (
    !["FLOATED", "AWARDED"].includes(tender.stage) ||
    !tender._count.invitations
  )
    throw new HttpError(409, "A signed bid is needed for review.");
  const where = { invitation: { tenderId: id, signedAt: { not: null } } };
  const missing = { ...where, review: { equals: Prisma.DbNull } };
  const files = await db.pmcBidFile.findMany({
    where: missing,
    select: { id: true, name: true, field: true, invitationId: true },
    orderBy: { id: "asc" },
    take: 3,
  });
  await Promise.all(files.map((f) => readBidEvidence(f.invitationId, [f])));
  const [total, remaining] = await Promise.all([
    db.pmcBidFile.count({ where }),
    db.pmcBidFile.count({ where: missing }),
  ]);
  return { total, remaining };
}
