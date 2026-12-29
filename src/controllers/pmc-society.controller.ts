import { scopes, tag } from "../middleware/workspace-access.js";
import { canSee, type Actor } from "../services/workspace.js";
import type { Request, Response } from "express";
import {
  listSocieties,
  createSociety,
  updateSocieties,
  findSociety,
  societyNumber,
  present,
} from "../services/pmc-society.service.js";
// A society can be listed even when its full profile is not assigned.
// Return the portfolio columns and only the fields used by granted sections.
function summary(a: Actor, s: ReturnType<typeof present>) {
  if (!a.employeeId || a.modules?.includes("society/overview"))
    return { ...s, ...tag(a) };
  return {
    ...tag(a),
    id: s.id,
    societyReference: s.societyReference,
    societyName: s.societyName,
    city: s.city,
    numberOfUnits:
      s.numberOfUnits ?? s.residentialPremises + s.commercialPremises,
    locality: s.locality,
    engagementStatus: s.engagementStatus,
    redevelopmentStage: s.redevelopmentStage,
    projectStatus: s.projectStatus,
    pmcManager: s.pmcManager,
    nextAction: s.nextAction,
    lastUpdated: s.lastUpdated,
    updatedAt: s.updatedAt,
    ...(a.modules?.includes("society/permission") && {
      proposalNumber: s.proposalNumber,
      csNumber: s.csNumber,
      ctsNumber: s.ctsNumber,
    }),
    ...(a.modules?.includes("society/pmc-engagement") && {
      managerId: s.managerId,
      appointmentDate: s.appointmentDate,
      engagementReference: s.engagementReference,
    }),
  };
}
export async function list(_req: Request, res: Response) {
  const groups = await Promise.all(
    scopes(res).map(async (a) =>
      (await listSocieties(a.workspaceId))
        .filter((s) => canSee(a, s.id))
        .map((s) => summary(a, s)),
    ),
  );
  res.json(groups.flat());
}
export async function get(req: Request, res: Response) {
  res.json({
    ...tag(res.locals.pmc),
    ...present(
      await findSociety(
        res.locals.pmc.workspaceId,
        societyNumber(req.params.id),
      ),
    ),
  });
}
export async function create(req: Request, res: Response) {
  res.status(201).json({
    ...(await createSociety(res.locals.pmc.workspaceId, req.body)),
    ...tag(res.locals.pmc),
  });
}
export async function update(req: Request, res: Response) {
  res.json(
    (
      await updateSocieties(
        res.locals.pmc.workspaceId,
        req.body,
        res.locals.pmc,
      )
    ).map((s) => summary(res.locals.pmc, s)),
  );
}
