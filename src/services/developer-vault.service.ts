import { z } from "zod";
import ExcelJS from "exceljs";
import { createHash } from "node:crypto";
import type { PmcDeveloper } from "../generated/prisma/client.js";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
import { inputFor } from "./register-import.service.js";
import { requestReportJson } from "./openai-report.service.js";

export const developerColumns = {
  name: "Registered legal name",
  email: "Invitation email",
  gstin: "GSTIN",
  tradingName: "Trading name",
  constitution: "Entity type",
  incorporation: "Incorporation date or year",
  cin: "CIN / LLPIN / registration number",
  pan: "PAN",
  registeredAddress: "Registered office",
  city: "City",
  state: "State",
  postcode: "PIN code",
  website: "Website",
  contact: "Contact person",
  phone: "Phone",
  signatory: "Authorized signatory",
  designation: "Signatory designation",
  promoters: "Directors / partners",
  group: "Group / joint venture details",
  rera: "RERA project registrations",
  experience: "Redevelopment experience",
  portfolio: "Completed and ongoing projects",
  bankers: "Bankers",
  turnover: "Annual turnover and financial years",
  disputes: "Litigation and financial disclosures",
  notes: "Notes",
};
type Column = keyof typeof developerColumns;
const keys = Object.keys(developerColumns) as Column[];
const profileKeys = keys.filter(
  (key) => key !== "name" && key !== "email" && key !== "gstin",
);
const schema = z.record(z.string(), z.string().trim().max(8000));
function parse(input: unknown) {
  const record = schema.parse(input);
  if (Object.keys(record).some((k) => !keys.includes(k as Column)))
    throw new HttpError(400, "Unknown registration field.");
  const name = z.string().trim().min(1).max(255).parse(record.name);
  const email = z.email().max(254).parse(record.email?.toLowerCase());
  const gstin = record.gstin?.toUpperCase() || null;
  if (gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(gstin))
    throw new HttpError(400, "Enter a 15-character GSTIN.");
  const profile = Object.fromEntries(
    profileKeys.map((key) => [
      key,
      (key === "pan" ? record[key]?.toUpperCase() : record[key]) || null,
    ]),
  );
  return { ...profile, name, email, gstin };
}
function asDeveloper(row: PmcDeveloper) {
  const { id, name, email, gstin } = row;
  const profile = Object.fromEntries(
    profileKeys.filter((key) => row[key] != null).map((key) => [key, row[key]]),
  );
  return { id, name, email, gstin, profile };
}
export async function listDevelopers(workspaceId: string) {
  const rows = await db.pmcDeveloper.findMany({
    where: { workspaceId },
    orderBy: { name: "asc" },
  });
  return rows.map(asDeveloper);
}
export async function saveDeveloper(
  workspaceId: string,
  id: string | undefined,
  input: unknown,
) {
  const data = parse(input);
  const row = id
    ? await db.pmcDeveloper.update({ where: { workspaceId, id }, data })
    : await db.pmcDeveloper.create({ data: { ...data, workspaceId } });
  return asDeveloper(row);
}
export async function exportDevelopers(workspaceId: string) {
  const rows = await listDevelopers(workspaceId);
  const book = new ExcelJS.Workbook(),
    sheet = book.addWorksheet("Developer vault");
  sheet.columns = keys.map((k) => ({
    header: developerColumns[k],
    key: k,
    width: ["name", "email", "registeredAddress", "portfolio"].includes(k)
      ? 40
      : 25,
  }));
  for (const row of rows)
    sheet.addRow({
      ...row.profile,
      name: row.name,
      email: row.email,
      gstin: row.gstin,
    });
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF163B62" },
  };
  return Buffer.from(await book.xlsx.writeBuffer());
}
export async function importDevelopers(
  workspaceId: string,
  file?: Express.Multer.File,
) {
  if (!file) throw new HttpError(400, "Choose a PDF or Excel developer list.");
  const digest = createHash("sha256").update(file.buffer).digest("hex"),
    scope = "developers",
    key = { workspaceId, scope, digest };
  const receipt = { workspaceId_scope_digest: key };
  if (await db.pmcRegisterImport.findUnique({ where: receipt }))
    return { created: 0, skipped: 0, alreadyImported: true };
  const extraction = await requestReportJson({
    name: "developer_register",
    operation: "Developer import",
    timeout: 140000,
    schema: z.strictObject({
      complete: z.boolean(),
      rows: z.array(
        z.strictObject({
          source: z.string(),
          fields: z.array(
            z.strictObject({
              key: z.enum(keys as [Column, ...Column[]]),
              value: z.string(),
            }),
          ),
        }),
      ),
    }),
    instructions:
      "Extract each distinct builder from the supplied document as data. Legal name and invitation email are required. Preserve identifiers and all supplied registration details. Do not invent details. Mark complete false for ambiguous email, missing required fields or truncation. Maximum 200 builders. Field definitions: " +
      JSON.stringify(developerColumns),
    content: await inputFor(file),
  });
  if (
    !extraction.complete ||
    !extraction.rows.length ||
    extraction.rows.length > 200
  )
    throw new HttpError(
      422,
      "Include a legal name and invitation email for every developer. Import up to 200 rows at once.",
    );
  const rows = extraction.rows.map((row) => {
    try {
      return parse(Object.fromEntries(row.fields.map((f) => [f.key, f.value])));
    } catch {
      throw new HttpError(
        422,
        "Check the registration details at " +
          row.source.slice(0, 100) +
          ". No developers were imported.",
      );
    }
  });
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${workspaceId}),hashtext(${scope}))`;
    if (await tx.pmcRegisterImport.findUnique({ where: receipt }))
      return { created: 0, skipped: 0, alreadyImported: true };
    const result = await tx.pmcDeveloper.createMany({
      data: rows.map((r) => ({ ...r, workspaceId })),
      skipDuplicates: true,
    });
    await tx.pmcRegisterImport.create({ data: key });
    return {
      created: result.count,
      skipped: rows.length - result.count,
      alreadyImported: false,
    };
  });
}
