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
  res.json(
    (await listSocieties(res.locals.pmc.workspaceId)).filter((row) =>
      canSee(res.locals.pmc, row.id),
    ),
  );
}
export async function get(req: Request, res: Response) {
  res.json(
    present(
      await findSociety(
        res.locals.pmc.workspaceId,
        societyNumber(req.params.id),
      ),
    ),
  );
}
export async function create(req: Request, res: Response) {
  res
    .status(201)
    .json(await createSociety(res.locals.pmc.workspaceId, req.body));
}
export async function update(req: Request, res: Response) {
  res.json(
    await updateSocieties(
      res.locals.pmc.workspaceId,
      req.body,
      res.locals.pmc,
    ),
  );
}
