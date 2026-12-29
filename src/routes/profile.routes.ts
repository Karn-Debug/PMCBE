import {
  contactWrite,
  requireAvailableContacts,
} from "../services/pmc-contact-uniqueness.js";
import { scopes } from "../middleware/workspace-access.js";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { Prisma, type PmcEmployee } from "../generated/prisma/client.js";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
import { societyNumber } from "../services/pmc-society.service.js";
import {
  checkVersion,
  short,
  required,
  json,
  reason,
  attach,
  today,
  meta,
  type Tx,
  type Actor,
} from "../services/workspace.js";
import {
  checkContact,
  employeeMobile,
} from "../services/profile-validation.js";
import { modern, lockName } from "../services/company-login.js";
import { sendWelcome } from "../services/workspace-mail.js";

const router = Router();
const phone = z
  .string()
  .trim()
  .regex(/^[6-9]\d{9}$/, "Enter a 10-digit mobile number.");
const optional = (schema: z.ZodString) => schema.or(z.literal("")).default("");
const email = optional(z.string().trim().toLowerCase().email());
const file = required.nullish();
const firm = z.object({
  name: required,
  type: optional(
    z.string().regex(/^(LLP|Private Limited|Partnership|Proprietorship)$/),
  ),
  size: optional(z.string().regex(/^(1-11|12-50|51-200|200\+)$/)),
  contactPerson: short.default(""),
  mobile: optional(phone),
  email,
  alternateEmail: email,
  gstin: optional(
    z.string().trim().toUpperCase().max(15, "Enter a valid GST No."),
  ),
  pan: optional(z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/)),
  registrationNo: short.default(""),
  address: z.string().trim().max(4000).default(""),
  logoFileId: file,
});
router.get("/profile/firm", async (req, res) => {
  const f = await db.pmcFirm.findUnique({
    where: { workspaceId: res.locals.pmc.workspaceId },
  });
  res.json(f ? { ...(f.details as object), updatedAt: f.updatedAt } : null);
});
router.put("/profile/firm", async (req, res) => {
  const actor: Actor = res.locals.pmc,
    workspaceId = actor.workspaceId;
  const { logoFileId, ...details } = firm.parse(req.body);
  await checkContact(details);
  res.json(
    await contactWrite(async (tx) => {
      const old = await tx.pmcFirm.findUnique({ where: { workspaceId } });
      lockName((old?.details as { name?: string })?.name, details.name);
      checkVersion(old?.updatedAt, req.body.updatedAt);
      const previous = old?.details as
        { email?: string; mobile?: string } | undefined;
      await requireAvailableContacts(
        tx,
        {
          email: details.email !== previous?.email ? details.email : undefined,
          mobile:
            details.mobile !== previous?.mobile ? details.mobile : undefined,
        },
        { userId: actor.id, workspaceId },
      );
      const [logo] = await attach(
        tx,
        actor,
        workspaceId,
        "logo",
        logoFileId ? [logoFileId] : [],
        true,
      );
      const data = { details: json({ ...details, logo }) };
      const saved = await tx.pmcFirm.upsert({
        where: { workspaceId },
        create: { workspaceId, ...data },
        update: data,
      });
      return { ...(saved.details as object), updatedAt: saved.updatedAt };
    }),
  );
});
const sections = [
  "overview",
  "members",
  "pmc-engagement",
  "documents",
  "meetings",
  "feasibility",
  "permission",
  "tender",
  "billing",
  "approvals",
  "handover",
].map((n) => "society/" + n);
export const defaults = ["dashboard", "societies", ...sections, "teamspace"];
export const modules = [
  ...defaults,
  "profile",
  "tenders",
  "developer-vault",
  "permission-masters",
];
const employee = z.object({
  name: required,
  mobile: employeeMobile,
  email,
  designation: short.default(""),
  department: short.default(""),
  allSocieties: z.boolean().default(false),
  societyIds: z.array(required).default([]),
  modules: z.array(z.enum(modules)).default(defaults),
  photoFileId: file,
  signatureFileId: file,
  active: z.boolean().default(true),
});
async function present(tx: Tx, workspaceId: string, rows: PmcEmployee[]) {
  const files = new Map(
    (
      await tx.pmcSharedFile.findMany({
        where: {
          workspaceId,
          id: {
            in: rows.flatMap((e) => [e.photoId || "", e.signatureId || ""]),
          },
        },
        select: meta,
      })
    ).map((f) => [f.id, f]),
  );
  return rows.map(
    ({ workspaceId, createdAt, photoId, signatureId, email, ...e }) => ({
      ...e,
      email: email || "",
      photo: files.get(photoId || "") ?? null,
      signature: files.get(signatureId || "") ?? null,
      addedOn: createdAt.toLocaleDateString("sv-SE", {
        timeZone: "Asia/Kolkata",
      }),
    }),
  );
}
router.get("/employees", async (req, res) => {
  const { workspaceId } = res.locals.pmc;
  res.json(
    await present(
      db,
      workspaceId,
      await db.pmcEmployee.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "asc" },
      }),
    ),
  );
});
router.get("/directory", async (req, res) => {
  const workspaceId = { in: scopes(res).map((a) => a.workspaceId) };
  res.json(
    await db.pmcEmployee.findMany({
      where: { workspaceId, active: true, deleted: { equals: Prisma.DbNull } },
      select: {
        id: true,
        workspaceId: true,
        name: true,
        allSocieties: true,
        societyIds: true,
        active: true,
      },
      orderBy: { name: "asc" },
    }),
  );
});
const save: RequestHandler = async (req, res) => {
  const actor: Actor = res.locals.pmc,
    workspaceId = actor.workspaceId,
    id = String(req.params.employeeId || ""),
    input = req.body ?? {};
  const restoring = !!id && req.method === "POST",
    deleting = req.method === "DELETE";
  if (!restoring && !deleting && input.email)
    await checkContact({ email: email.parse(input.email) }, true);
  const { record, invite } = await contactWrite(async (tx) => {
    const old = id
      ? await tx.pmcEmployee.findFirstOrThrow({ where: { workspaceId, id } })
      : null;
    if (old && (!deleting || input.updatedAt))
      checkVersion(old.updatedAt, input.updatedAt);
    if (!!old?.deleted !== restoring)
      throw new HttpError(409, "Employee status has changed.");
    const { email, photoFileId, signatureFileId, ...data } = employee.parse({
      ...old,
      email: old?.email || "",
      photoFileId: old?.photoId,
      signatureFileId: old?.signatureId,
      ...(deleting || restoring ? {} : input),
    });
    if (
      data.societyIds.length !==
      (await tx.pmcSociety.count({
        where: {
          workspaceId,
          number: { in: data.societyIds.map(societyNumber) },
        },
      }))
    )
      throw new HttpError(400, "Choose societies in this workspace.");
    const conflict = await tx.pmcEmployee.findFirst({
      where: {
        workspaceId,
        id: { not: id },
        OR: [{ mobile: data.mobile }, ...(email ? [{ email }] : [])],
      },
      select: { mobile: true, deleted: true },
    });
    if (conflict) {
      const key = conflict.mobile === data.mobile ? "mobile" : "email";
      const label = key === "mobile" ? "mobile number" : "email address";
      const message = conflict.deleted
        ? "An employee with this " +
          label +
          " is in Deleted Employees. Restore that employee instead."
        : "Another employee of this PMC already uses this " + label + ".";
      throw new HttpError(409, message, { [key]: message });
    }
    const active = restoring || (!deleting && data.active),
      deleted = deleting
        ? { on: today(), by: actor.name, reason: reason.parse(input.reason) }
        : Prisma.DbNull;
    let userId = old?.userId;
    const changed = (old?.email || "") !== email;
    if (old && (old.mobile !== data.mobile || !active)) {
      await tx.$executeRaw`UPDATE "PmcEmployeeLogin" SET "employeeIds"=array_remove("employeeIds",${old.id}) WHERE "mobile"=${old.mobile} AND ${old.id}=ANY("employeeIds")`;
    }
    // The employee's contact email belongs to this consultant. It must not
    // claim a global password login, even when admins use legacy sign-in.
    const identity = { name: data.name, active };
    if (userId) {
      await tx.pmcSession.deleteMany({ where: { userId } });
      await tx.pmcReset.deleteMany({ where: { userId } });
      await tx.pmcUser.update({
        where: { id: userId, workspaceId },
        data: identity,
      });
    } else {
      userId = (
        await tx.pmcUser.create({
          data: {
            ...identity,
            workspaceId,
            email: randomBytes(24).toString("hex") + "@employee.invalid",
            passwordHash: "!",
          },
        })
      ).id;
    }
    const values = {
      ...data,
      email: email || null,
      active,
      deleted,
      userId,
      photoId: photoFileId || null,
      signatureId: signatureFileId || null,
    };
    const row = old
      ? await tx.pmcEmployee.update({
          where: { workspaceId, id },
          data: values,
        })
      : await tx.pmcEmployee.create({
          data: { ...values, workspaceId, addedBy: actor.name },
        });
    await attach(
      tx,
      actor,
      row.id,
      "photo",
      photoFileId ? [photoFileId] : [],
      true,
    );
    await attach(
      tx,
      actor,
      row.id,
      "signature",
      signatureFileId ? [signatureFileId] : [],
      true,
    );
    if (old && old.name !== row.name)
      await tx.pmcSociety.updateMany({
        where: { workspaceId, managerId: id },
        data: { pmcManager: row.name },
      });
    return {
      record: (await present(tx, workspaceId, [row]))[0],
      invite: !modern() && email && active && (changed || !old?.active),
    };
  });
  const invitation = invite ? await sendWelcome(record.email) : undefined;
  res.status(id ? 200 : 201).json({ ...record, invitation });
};
router
  .post("/employees", save)
  .patch("/employees/:employeeId", save)
  .delete("/employees/:employeeId", save)
  .post("/employees/:employeeId/restore", save);
export default router;
