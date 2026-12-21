import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { Prisma, type PmcEmployee } from "../generated/prisma/client.js";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
import { societyNumber } from "../services/atelier-society.service.js";
import {
  write,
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
  gstin: optional(z.string().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/)),
  pan: optional(z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/)),
  registrationNo: short.default(""),
  address: z.string().trim().max(4000).default(""),
  logoFileId: file,
});
router.get("/profile/firm", async (req, res) => {
  const f = await db.pmcFirm.findUnique({
    where: { workspaceId: res.locals.atelier.workspaceId },
  });
  res.json(f ? { ...(f.details as object), updatedAt: f.updatedAt } : null);
});
router.put("/profile/firm", async (req, res) => {
  const actor: Actor = res.locals.atelier,
    workspaceId = actor.workspaceId;
  const { logoFileId, ...details } = firm.parse(req.body);
  res.json(
    await write(async (tx) => {
      const old = await tx.pmcFirm.findUnique({ where: { workspaceId } });
      checkVersion(old?.updatedAt, req.body.updatedAt);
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
  mobile: phone,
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
  const { workspaceId } = res.locals.atelier;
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
  const { workspaceId } = res.locals.atelier;
  res.json(
    await db.pmcEmployee.findMany({
      where: { workspaceId, active: true, deleted: { equals: Prisma.DbNull } },
      select: {
        id: true,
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
  const actor: Actor = res.locals.atelier,
    workspaceId = actor.workspaceId,
    id = String(req.params.employeeId || ""),
    input = req.body ?? {};
  const restoring = !!id && req.method === "POST",
    deleting = req.method === "DELETE";
  const { record, invite } = await write(async (tx) => {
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
      (await tx.atelierSociety.count({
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
    });
    if (conflict)
      throw new HttpError(
        409,
        conflict.mobile === data.mobile
          ? "Someone else has this mobile number."
          : "Someone else has this email address.",
      );
    const active = restoring || (!deleting && data.active),
      deleted = deleting
        ? { on: today(), by: actor.name, reason: reason.parse(input.reason) }
        : Prisma.DbNull;
    let userId = old?.userId;
    const changed = (old?.email || "") !== email;
    if (email || userId) {
      const values = {
        name: data.name,
        email: email || userId + "@inactive.invalid",
        active: !!email && active,
      };
      const passwordHash = "!" + randomBytes(32).toString("hex");
      if (userId) {
        if (changed || !values.active) {
          await tx.atelierSession.deleteMany({ where: { userId } });
          await tx.atelierReset.deleteMany({ where: { userId } });
        }
        await tx.atelierUser.update({
          where: { id: userId, workspaceId },
          data: { ...values, ...(changed ? { passwordHash } : {}) },
        });
      } else
        userId = (
          await tx.atelierUser.create({
            data: { ...values, workspaceId, passwordHash },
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
      await tx.atelierSociety.updateMany({
        where: { workspaceId, managerId: id },
        data: { pmcManager: row.name },
      });
    return {
      record: (await present(tx, workspaceId, [row]))[0],
      invite: email && active && (changed || !old?.active),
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
