import { db } from "../config/database.js";
import { lockSociety } from "./permission-register.service.js";
import { z } from "zod";
import { HttpError } from "../utils/http-error.js";

const searchField = z.string().trim().max(300).optional();
const searchFilters = z
  .object({
    ctsNo: searchField,
    projectNo: searchField,
    applicantName: searchField,
    architect: searchField,
    divisionVillage: searchField,
    roadName: searchField,
    ward: searchField,
    plotNo: searchField,
    sacNo: searchField,
  })
  .strict()
  .refine(
    (input) => Object.values(input).some(Boolean),
    "Enter a CTS number or another search field.",
  );

const projectMatch = z.object({
  projectNo: z.string().trim().nullish(),
  ctsNo: z.string().nullish(),
  ward: z.string().nullish(),
  zone: z.string().nullish(),
  divisionVillage: z.string().nullish(),
  applicantName: z.string().nullish(),
  architect: z.string().nullish(),
  roadName: z.string().nullish(),
  plotNo: z.string().nullish(),
  status: z.string().nullish(),
});
const matchesResponse = z.object({
  result: z.object({
    records: z.array(projectMatch),
    totalRecords: z.number(),
  }),
});

async function readService(url: URL, service: string, init: RequestInit = {}) {
  const signal = init.signal ?? AbortSignal.timeout(55000);
  try {
    const response = await fetch(url, { ...init, signal, redirect: "error" });
    if (response.status === 404)
      throw new HttpError(404, service + " has no record for this proposal.");
    if (!response.ok)
      throw new HttpError(502, service + " could not complete this request.");
    if (Number(response.headers.get("content-length")) > 64 * 1024 * 1024)
      throw new HttpError(502, service + " returned an oversized record.");
    const reader = response.body?.getReader();
    if (!reader)
      throw new HttpError(502, service + " returned an empty response.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 64 * 1024 * 1024) {
          await reader.cancel();
          throw new HttpError(502, service + " returned an oversized record.");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const payload = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
    if (!payload || payload.success === false)
      throw new HttpError(502, service + " returned an unsuccessful response.");
    return payload;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (signal.aborted)
      throw new HttpError(504, service + " timed out. Try again.");
    throw new HttpError(502, service + " is unavailable. Try again.");
  }
}

export async function searchCitizenProjects(input: unknown) {
  const filters = searchFilters.parse(input);
  const payload = await readService(
    citizenUrl("/api/citizen-search"),
    "Citizen Search",
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...filters,
        details: false,
        maxDetailRecords: 3,
        fileMode: "onDemand",
      }),
    },
  );
  const parsed = matchesResponse.safeParse(payload);
  if (!parsed.success)
    throw new HttpError(502, "Citizen Search returned an unreadable result.");
  return {
    ...parsed.data.result,
    records: parsed.data.result.records.filter((row) => row.projectNo?.trim()),
  };
}

function citizenUrl(path: string) {
  return new URL(
    path,
    process.env.CITIZEN_SEARCH_BASE_URL ||
      "https://citizen-search-bsqoooz56-stallion7.vercel.app",
  );
}
const sections = [
  "challans",
  "processFlow",
  "notesheets",
  "certificates",
  "documents",
  "complianceCheck",
  "additionalDocuments",
  "nocApplications",
];
type SocietyScope = {
  number: number;
  workspaceId: string;
  proposalNumber: string | null;
};
export async function syncProject(
  row: SocietyScope,
  actor: string,
  selection?: string,
) {
  const proposal = selection ?? row.proposalNumber;
  if (!proposal)
    throw new HttpError(409, "Select a proposal for this society first.");
  if (row.proposalNumber && row.proposalNumber !== proposal)
    throw new HttpError(409, "This society already has a linked proposal.");
  const requestedAt = new Date();
  const payload = await readService(
    citizenUrl("/api/citizen-search/project"),
    "MCGM Citizen Search",
    {
      method: "POST",
      signal: AbortSignal.timeout(240000),
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        projectNo: proposal,
        downloadFiles: false,
        sections,
      }),
    },
  );
  const returned =
    payload.projectNo ??
    payload.project?.projectNo ??
    payload.details?.fileNumber;
  if (
    !payload.details ||
    typeof payload.details !== "object" ||
    Array.isArray(payload.details) ||
    typeof returned !== "string" ||
    returned.trim().toLowerCase() !== proposal.toLowerCase()
  )
    throw new HttpError(
      502,
      "MCGM did not return details for the selected proposal. The previous record was retained.",
    );
  return db.$transaction(async (tx) => {
    await lockSociety(tx, row.number);
    const current = await tx.atelierSociety.findUniqueOrThrow({
      where: { number: row.number, workspaceId: row.workspaceId },
      select: { proposalNumber: true },
    });
    if (
      current.proposalNumber !== row.proposalNumber &&
      current.proposalNumber !== proposal
    )
      throw new HttpError(
        409,
        "The society proposal changed while syncing. Reload to continue.",
      );
    const previous = await tx.pmcCitizenSnapshot.findUnique({
      where: { societyNumber: row.number },
      select: { requestedAt: true, proposal: true },
    });
    if (previous?.proposal === proposal && previous.requestedAt > requestedAt)
      return;
    if (current.proposalNumber !== proposal)
      await tx.atelierSociety.update({
        where: { number: row.number },
        data: { proposalNumber: proposal },
      });
    const data = {
      proposal,
      response: payload,
      fetchedBy: actor,
      fetchedAt: new Date(),
      requestedAt,
    };
    await tx.pmcCitizenSnapshot.upsert({
      where: { societyNumber: row.number },
      create: { ...data, societyNumber: row.number },
      update: data,
    });
  });
}
export async function savedProject(row: SocietyScope, actor: string) {
  if (!row.proposalNumber)
    throw new HttpError(409, "Select a proposal for this society first.");
  const where = { societyNumber: row.number, proposal: row.proposalNumber };
  let snapshot = await db.pmcCitizenSnapshot.findFirst({ where });
  if (!snapshot) {
    await syncProject(row, actor);
    snapshot = await db.pmcCitizenSnapshot.findFirstOrThrow({ where });
  }
  return {
    project_number: snapshot.proposal,
    fetched_at: snapshot.fetchedAt,
    response: snapshot.response,
  };
}
