import { z } from "zod";
import { HttpError } from "../utils/http-error.js";
import { db } from "../config/database.js";
import catalogue from "../data/global-permissions.json" with { type: "json" };

export const nameKey = (name: string) =>
  name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
export const nameField = z.string().trim().min(1).max(255);
export const stageField = z.enum(["plinth_cc", "further_cc", "oc"]).nullable();
export const textField = z.string().trim().max(20000).nullable();
const masterFields = z
  .object({
    name: nameField,
    active: z.boolean().default(true),
    type: z.enum(["IOD", "CC", "OC"]).nullable().default(null),
    schemes: z.array(nameField).max(100).default([]),
    stage: stageField.default(null),
    compliance: textField.default(null),
    aiText: textField.default(null),
  })
  .strict();

export async function seedCatalogue(
  workspaceId: string,
  client: Pick<typeof db, "pmcPermissionMaster"> = db,
) {
  await client.pmcPermissionMaster.createMany({
    data: catalogue.map((row) => ({
      ...row,
      workspaceId,
      nameKey: nameKey(row.name),
    })),
    skipDuplicates: true,
  });
}
export async function ensureCatalogue(workspaceId: string) {
  if (
    !(await db.pmcPermissionMaster.count({
      where: { workspaceId, ref: { not: null } },
    }))
  )
    await seedCatalogue(workspaceId);
}
export async function listMasters(workspaceId: string) {
  await ensureCatalogue(workspaceId);
  return db.pmcPermissionMaster.findMany({
    where: { workspaceId },
    orderBy: { name: "asc" },
  });
}
export async function saveMaster(
  workspaceId: string,
  id: string | undefined,
  input: unknown,
) {
  const data = masterFields.parse(input);
  await ensureCatalogue(workspaceId);
  const values = {
    ...data,
    schemes: [...new Set(data.schemes)],
    nameKey: nameKey(data.name),
  };
  if (!id)
    return db.pmcPermissionMaster.create({ data: { ...values, workspaceId } });
  const master = await db.pmcPermissionMaster.findUniqueOrThrow({
    where: { id, workspaceId },
    select: { ref: true },
  });
  if (master.ref !== null)
    throw new HttpError(403, "Global permission definitions are read-only.");
  return db.pmcPermissionMaster.update({
    where: { id, workspaceId, ref: null },
    data: values,
  });
}
