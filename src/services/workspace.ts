import { z } from "zod";
import type { Prisma } from "../generated/prisma/client.js";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
export type Tx = Prisma.TransactionClient;
export type Actor = {
  companyName?: string;
  id: string;
  name: string;
  workspaceId: string;
  modules?: string[];
  societyIds?: string[];
  allSocieties?: boolean;
  employeeId?: string;
};
export const short = z.string().trim().max(500),
  required = short.min(1),
  reason = z.string().trim().min(1).max(2000);
export const today = () =>
  new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Kolkata" });
export const json = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value));
export function checkVersion(current: Date | undefined, version: unknown) {
  if (current?.toISOString() !== version)
    throw new HttpError(409, "This record has changed. Refresh before saving.");
}
export function write<T>(fn: (tx: Tx) => Promise<T>) {
  return db.$transaction(fn, {
    isolationLevel: "Serializable",
    timeout: 15000,
  });
}
export function canSee(actor: Actor, id: string) {
  return (
    !actor.employeeId || actor.allSocieties || actor.societyIds?.includes(id)
  );
}
export function event(
  tx: Tx,
  actor: Actor,
  societyId: string | null,
  title: string,
  link: string,
  userId: string | null = null,
) {
  return tx.pmcEvent.create({
    data: {
      workspaceId: actor.workspaceId,
      userId,
      societyId,
      title: userId ? title : actor.name + " · " + title,
      link,
    },
  });
}
export const meta = { id: true, name: true, size: true, type: true } as const;
export function validatedFile(
  file: Express.Multer.File | undefined,
  purpose: string,
) {
  if (!file?.size) throw new HttpError(400, "Choose a non-empty file.");
  const { buffer: b, size } = file;
  const type =
    b.subarray(0, 5).toString() === "%PDF-"
      ? "application/pdf"
      : b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
        ? "image/png"
        : b.subarray(0, 3).toString("hex") === "ffd8ff"
          ? "image/jpeg"
          : b.subarray(0, 4).toString() === "RIFF" &&
              b.subarray(8, 12).toString() === "WEBP"
            ? "image/webp"
            : "";
  if (purpose !== "task") {
    if (size > 4 * 1024 * 1024)
      throw new HttpError(413, "Choose a file up to 4 MB.");
    if (
      !type ||
      (type === "application/pdf" &&
        purpose !== "payment" &&
        purpose !== "member")
    )
      throw new HttpError(400, "Unsupported file type.");
  }
  return {
    name: file.originalname.slice(0, 500),
    size,
    type: type || file.mimetype || "application/octet-stream",
    content: new Uint8Array(b),
  };
}
export async function attach(
  tx: Tx,
  actor: Actor,
  ownerId: string,
  purpose: string,
  ids: string[],
  replace = false,
) {
  const workspaceId = actor.workspaceId;
  if (replace)
    await tx.pmcSharedFile.updateMany({
      where: { workspaceId, ownerId, purpose, id: { notIn: ids } },
      data: { ownerId: null },
    });
  if (!ids.length) return [];
  const files = await tx.pmcSharedFile.updateManyAndReturn({
    where: {
      workspaceId,
      purpose,
      id: { in: ids },
      OR: [{ ownerId }, { ownerId: null, uploadedBy: actor.id }],
    },
    data: { ownerId },
    select: meta,
  });
  if (files.length !== ids.length)
    throw new HttpError(404, "Attachment not found.");
  return ids.map((id) => files.find((f) => f.id === id)!);
}
