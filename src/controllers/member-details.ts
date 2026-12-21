import { z } from "zod";
import type { Request, Response } from "express";
import { db } from "../config/database.js";
import {
  memberInclude,
  presentPremises,
} from "../services/society-register.service.js";
import { validatedFile, write, event } from "../services/workspace.js";
import { societyRef } from "../services/atelier-society.service.js";
import { seal, isAadhaarNumber } from "../utils/aadhaar.js";
const where = (req: Request, res: Response) => ({
  id: String(req.params.recordId),
  societyNumber: Number(res.locals.societyNumber),
});
export async function saveMember(req: Request, res: Response) {
  const key = where(req, res),
    id = key.id;
  const result = await write(async (tx) => {
    const existing = await tx.pmcPremises.findUniqueOrThrow({ where: key });
    if (
      req.body?.updatedAt &&
      existing.updatedAt.toISOString() !== req.body.updatedAt
    )
      throw new HttpError(
        409,
        "Member details have changed. Refresh and retry.",
      );
    if (req.method === "PUT") {
      const { aadhaarNumber, ...data } = z
        .object({
          contactNumber: z.string().regex(/^[6-9]\d{9}$/),
          email: z.union([z.email(), z.literal("")]).default(""),
          aadhaarNumber: z
            .string()
            .refine((v) => !v || isAadhaarNumber(v), "Invalid Aadhaar number.")
            .optional(),
          residential: z.enum(["Yes", "No"]),
        })
        .parse(req.body);
      await tx.pmcPremises.update({
        where: key,
        data: {
          ...data,
          aadhaarCipher:
            aadhaarNumber === undefined ? undefined : seal(aadhaarNumber, id),
        },
      });
    } else {
      if (req.method === "DELETE")
        await tx.pmcMemberFile.delete({
          where: { id: String(req.params.documentId), premisesId: id },
        });
      else {
        const kind = z
          .enum(["paaa", "consent", "personal"])
          .parse(req.body.kind);
        const data = validatedFile(req.file, "member");
        if (kind !== "personal")
          await tx.pmcMemberFile.deleteMany({
            where: { premisesId: id, kind },
          });
        await tx.pmcMemberFile.create({
          data: {
            ...data,
            premisesId: id,
            kind,
            slot: kind === "personal" ? null : kind,
          },
        });
      }
      await tx.pmcPremises.update({
        where: key,
        data: { updatedAt: new Date() },
      });
    }
    const ref = societyRef(key.societyNumber);
    await event(
      tx,
      res.locals.atelier,
      ref,
      "Updated member register",
      "/societies/" + ref + "/members",
    );
    return tx.pmcPremises.findUniqueOrThrow({
      where: key,
      include: memberInclude,
    });
  });
  res.json(presentPremises(result));
}
import { HttpError } from "../utils/http-error.js";
export async function getFile(req: Request, res: Response) {
  const f = await db.pmcMemberFile.findFirstOrThrow({
    where: { id: String(req.params.documentId), premises: where(req, res) },
  });
  res.type(f.type).send(Buffer.from(f.content));
}
