import { z } from "zod";
import { canSee } from "../services/workspace.js";
import type { RequestHandler } from "express";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
import * as vault from "../services/developer-vault.service.js";
import * as tender from "../services/procurement.service.js";
import * as bid from "../services/tender-response.service.js";

type Handler = RequestHandler<Record<string, string>>;
export const manager: Handler = (_req, res, next) => {
  if (res.locals.atelier.role !== "pmc")
    throw new HttpError(403, "A PMC manager is required for this action.");
  next();
};
export const developers: Handler = async (_req, res) => {
  res.json({
    columns: vault.developerColumns,
    rows: await vault.listDevelopers(res.locals.atelier.workspaceId),
  });
};
export const saveDeveloper: Handler = async (req, res) => {
  res.json(
    await vault.saveDeveloper(
      res.locals.atelier.workspaceId,
      req.params.id,
      req.body,
    ),
  );
};
export const importDevelopers: Handler = async (req, res) => {
  res.json(
    await vault.importDevelopers(res.locals.atelier.workspaceId, req.file),
  );
};
export const exportDevelopers: Handler = async (_req, res) => {
  res
    .attachment("developer-vault.xlsx")
    .send(await vault.exportDevelopers(res.locals.atelier.workspaceId));
};
export const index: Handler = async (_req, res) => {
  res.json(
    (await tender.listTenders(res.locals.atelier.workspaceId)).filter((row) =>
      canSee(res.locals.atelier, row.societyId),
    ),
  );
};
export const create: Handler = async (req, res) => {
  res.json(await tender.createTender(res.locals.atelier.workspaceId, req.body));
};
export const detail: Handler = async (req, res) => {
  res.json(
    await tender.getTender(res.locals.atelier.workspaceId, req.params.id),
  );
};
export const download: Handler = async (req, res) => {
  res
    .attachment("approved-tender.pdf")
    .send(
      await tender.approvedPdf(res.locals.atelier.workspaceId, req.params.id),
    );
};
export const evidence: Handler = async (req, res) => {
  const f = await tender.bidEvidence(
    res.locals.atelier.workspaceId,
    req.params.id,
    req.params.fileId,
  );
  res.attachment(f.name).type("application/pdf").send(Buffer.from(f.bytes));
};
export function action(
  fn: (workspace: string, id: string, input: unknown) => Promise<unknown>,
): Handler {
  return async (req, res) => {
    const workspace = res.locals.atelier.workspaceId;
    await fn(workspace, req.params.id, req.body);
    res.json(await tender.getTender(workspace, req.params.id));
  };
}
export const exchange: Handler = async (req, res) => {
  res.json(await bid.exchange(req.body));
};
export const authorizedBid: Handler = async (req, res, next) => {
  res.locals.bid = await bid.verifyAccess(req.headers.authorization);
  next();
};
export const view: Handler = async (_req, res) => {
  res.json(await bid.responseView(res.locals.bid));
};
export const save: Handler = async (req, res) => {
  await bid.saveResponse(res.locals.bid, req.body, req.path === "/sign");
  res.json(await bid.responseView(res.locals.bid));
};
export const attach: Handler = async (req, res) => {
  await bid.uploadEvidence(res.locals.bid, req.params.field, req.file);
  res.json(await bid.responseView(res.locals.bid));
};
export const detach: Handler = async (req, res) => {
  await bid.removeEvidence(res.locals.bid, req.params.fileId);
  res.json(await bid.responseView(res.locals.bid));
};
export const ownFile: Handler = async (req, res) => {
  const f = await db.pmcBidFile.findUniqueOrThrow({
    where: { id: req.params.fileId, invitationId: res.locals.bid.id },
  });
  res.attachment(f.name).type("application/pdf").send(Buffer.from(f.bytes));
};

export const prepareComparison: Handler = async (req, res) => {
  res.json(
    await tender.prepareComparison(
      res.locals.atelier.workspaceId,
      req.params.id,
    ),
  );
};
export const removeDeveloper: Handler = async (req, res) => {
  const where = {
    id: req.params.id,
    workspaceId: res.locals.atelier.workspaceId,
  };
  await db.pmcDeveloper.findFirstOrThrow({ where });
  const result = await db.pmcDeveloper.deleteMany({
    where: {
      ...where,
      invitations: { none: {} },
      updatedAt: z
        .string()
        .datetime()
        .transform((s) => new Date(s))
        .optional()
        .parse(req.body?.updatedAt),
    },
  });
  if (!result.count)
    throw new HttpError(
      409,
      "This developer has changed or is linked to a tender. Refresh the vault and check the record.",
    );
  res.sendStatus(204);
};
