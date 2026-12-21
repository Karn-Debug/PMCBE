import type { Request, Response, NextFunction } from "express";
import { z } from "zod";
import {
  findSociety,
  societyNumber,
  societyRef,
} from "../services/atelier-society.service.js";
import {
  searchCitizenProjects,
  savedProject,
  syncProject,
} from "../services/society-permissions.service.js";
import {
  getRegister,
  setupPermissions,
  saveEntry,
  removeEntry,
} from "../services/permission-register.service.js";
import {
  saveMaster,
  listMasters,
} from "../services/permission-catalog.service.js";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
export async function scope(req: Request, res: Response, next: NextFunction) {
  res.locals.society = await findSociety(
    res.locals.atelier.workspaceId,
    societyNumber(req.params.id),
  );
  next();
}
export async function candidates(req: Request, res: Response) {
  if (res.locals.society.proposalNumber)
    throw new HttpError(409, "This society already has a linked proposal.");
  res.json(await searchCitizenProjects(req.body));
}
export async function project(_req: Request, res: Response) {
  res.json(await savedProject(res.locals.society, res.locals.atelier.id));
}
export async function refresh(req: Request, res: Response) {
  const input = z
    .object({ projectNo: z.string().trim().min(1).max(300).optional() })
    .strict()
    .parse(req.body ?? {});
  await syncProject(res.locals.society, res.locals.atelier.id, input.projectNo);
  res.sendStatus(204);
}
export async function structure(_req: Request, res: Response) {
  const s = res.locals.society;
  res.json(
    await getRegister(
      s.number,
      s.workspaceId,
      "/api/pmc/societies/" + societyRef(s.number) + "/permissions/structure",
      s.permissionExpiryDays,
    ),
  );
}
export async function setup(_req: Request, res: Response) {
  await setupPermissions(res.locals.society.number);
  res.sendStatus(204);
}
export async function updateDays(req: Request, res: Response) {
  const days = z.number().int().min(0).max(3650).parse(req.body?.days);
  // Permission preferences have their own lifecycle, separate from profile edits.
  await db.$executeRaw`UPDATE "AtelierSociety" SET "permissionExpiryDays"=${days} WHERE "number"=${res.locals.society.number}`;
  res.sendStatus(204);
}
export async function persistEntry(req: Request, res: Response) {
  res.json(
    await saveEntry(
      res.locals.society.number,
      res.locals.atelier,
      req.params.recordId as string | undefined,
      req.body,
    ),
  );
}
export async function dropEntry(req: Request, res: Response) {
  await removeEntry(res.locals.society.number, String(req.params.recordId));
  res.sendStatus(204);
}
export async function masters(_req: Request, res: Response) {
  res.json(await listMasters(res.locals.atelier.workspaceId));
}
export async function persistMaster(req: Request, res: Response) {
  if (res.locals.atelier.role !== "pmc")
    throw new HttpError(
      403,
      "Only a PMC manager may change the permission catalogue.",
    );
  res.json(
    await saveMaster(
      res.locals.atelier.workspaceId,
      req.params.masterId as string | undefined,
      req.body,
    ),
  );
}
