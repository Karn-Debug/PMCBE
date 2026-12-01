import type { Request, Response } from "express";
import { z } from "zod";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";

const metadata = z
  .object({
    kind: z.enum([
      "certificate",
      "demand_note",
      "receipt_note",
      "notesheet",
      "drawings",
    ]),
    remark: z.string().trim().max(10000).nullable(),
    expDate: z.iso.date().nullable(),
  })
  .partial()
  .strict();
const owner = (req: Request, res: Response) => ({
  id: String(req.params.recordId),
  societyNumber: res.locals.society.number,
});
const fileScope = (req: Request, res: Response) => ({
  id: String(req.params.fileId),
  entry: owner(req, res),
});
function fileDetails(body: unknown) {
  const { expDate, ...rest } = metadata.parse(body);
  return {
    ...rest,
    expDate:
      expDate === undefined ? undefined : expDate ? new Date(expDate) : null,
  };
}
export async function upload(req: Request, res: Response) {
  const entry = await db.pmcPermissionEntry.findUniqueOrThrow({
    where: owner(req, res),
    select: { id: true },
  });
  const file = req.file;
  if (!file?.size) throw new HttpError(400, "Select a non-empty file.");
  const data = fileDetails(req.body);
  if (!data.kind) throw new HttpError(400, "Choose a file category.");
  const filename = file.originalname
    .replace(/[\\/\x00-\x1f\x7f]/g, "_")
    .slice(0, 255);
  const head = file.buffer.subarray(0, 8);
  const mime =
    head.subarray(0, 5).toString() === "%PDF-"
      ? "application/pdf"
      : head.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        ? "image/png"
        : head[0] === 255 && head[1] === 216
          ? "image/jpeg"
          : "application/octet-stream";
  const result = await db.pmcPermissionFile.create({
    data: {
      ...data,
      kind: data.kind,
      filename,
      entryId: entry.id,
      bytes: Uint8Array.from(file.buffer),
      mime,
      uploadedBy: res.locals.atelier.name,
    },
    select: { id: true },
  });
  res.status(201).json(result);
}
export async function editFile(req: Request, res: Response) {
  await db.pmcPermissionFile.update({
    where: fileScope(req, res),
    data: fileDetails(req.body),
    select: { id: true },
  });
  res.sendStatus(204);
}
export async function deleteFile(req: Request, res: Response) {
  await db.pmcPermissionFile.delete({
    where: fileScope(req, res),
    select: { id: true },
  });
  res.sendStatus(204);
}
export async function readFile(req: Request, res: Response) {
  const f = await db.pmcPermissionFile.findUniqueOrThrow({
    where: fileScope(req, res),
  });
  res.attachment(f.filename);
  if (req.path.endsWith("/view") && f.mime !== "application/octet-stream")
    res.set(
      "Content-Disposition",
      String(res.get("Content-Disposition")).replace(/^attachment/, "inline"),
    );
  res
    .set("Cache-Control", "private, no-store")
    .type(f.mime)
    .send(Buffer.from(f.bytes));
}
