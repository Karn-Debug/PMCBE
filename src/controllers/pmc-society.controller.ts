import { scopes, tag } from "../middleware/workspace-access.js";
import { canSee } from "../services/workspace.js";
import type { Request, Response } from "express";
import {
  listSocieties,
  createSociety,
  updateSocieties,
  findSociety,
  societyNumber,
  present,
} from "../services/pmc-society.service.js";
export async function list(_req: Request, res: Response) {
  const groups = await Promise.all(
    scopes(res).map(async (a) =>
      (await listSocieties(a.workspaceId))
        .filter((s) => canSee(a, s.id))
        .map((s) => ({ ...s, ...tag(a) })),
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
  res
    .status(201)
    .json({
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
    ).map((s) => ({ ...s, ...tag(res.locals.pmc) })),
  );
}
