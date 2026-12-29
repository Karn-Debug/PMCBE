import type { RequestHandler, Response } from "express";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
import { canSee, type Actor } from "../services/workspace.js";
import { societyNumber, societyRef } from "../services/pmc-society.service.js";
import { modules } from "../routes/profile.routes.js";
export async function access(id: string) {
  const employee = await db.pmcEmployee.findUnique({
    where: { userId: id },
    select: {
      id: true,
      modules: true,
      societyIds: true,
      allSocieties: true,
      active: true,
      deleted: true,
    },
  });
  if (!employee) return { modules, allSocieties: true, societyIds: [] };
  if (!employee.active || employee.deleted)
    throw new HttpError(401, "Your account is inactive.");
  const { modules: allowed, societyIds, allSocieties } = employee;
  return {
    employeeId: employee.id,
    modules: allowed,
    societyIds,
    allSocieties,
  };
}
export function scopes(res: Response): Actor[] {
  return res.locals.scopes ?? [res.locals.pmc];
}
export function tag(actor: Actor) {
  return {
    workspaceId: actor.workspaceId,
    companyName: actor.companyName ?? "",
  };
}
export function selectScope(
  res: Response,
  requested: unknown,
  choices = scopes(res),
) {
  if (requested === undefined || requested === "") {
    if (choices.length !== 1) throw new HttpError(400, "Choose a PMC company.");
    res.locals.pmc = choices[0];
  } else {
    const found = choices.find((a) => a.workspaceId === requested);
    if (!found)
      throw new HttpError(403, "You do not have access to this company.");
    res.locals.pmc = found;
  }
  res.locals.scopes = [res.locals.pmc];
}
export function selectUpload(
  res: Response,
  workspace: unknown,
  module: string,
) {
  selectScope(
    res,
    workspace,
    scopes(res).filter((a) => !a.employeeId || a.modules?.includes(module)),
  );
}
const missing = () => new HttpError(404, "Record not found.");
// A record's stored workspace takes precedence over any client supplied id.
async function resolveRecord(
  root: string,
  id: string,
  part: string,
  ids: string[],
) {
  const where = { id, workspaceId: { in: ids } },
    select = { workspaceId: true };
  let row;
  if (root === "teamspace" && part === "tasks")
    row = await db.pmcTeamTask.findFirst({ where, select });
  else if (root === "teamspace" && part === "topics")
    row = await db.pmcTeamTopic.findFirst({ where, select });
  else if (root === "developers")
    row = await db.pmcDeveloper.findFirst({ where, select });
  else if (root === "permission-masters")
    row = await db.pmcPermissionMaster.findFirst({ where, select });
  else if (root === "files")
    row = await db.pmcSharedFile.findFirst({ where, select });
  else if (root === "tenders")
    row = (
      await db.pmcTender.findFirst({
        where: { id, society: { workspaceId: { in: ids } } },
        select: { society: { select } },
      })
    )?.society;
  else if (root === "societies")
    row = await db.pmcSociety.findFirst({
      where: {
        number: societyNumber(id.toUpperCase()),
        workspaceId: { in: ids },
      },
      select,
    });
  if (!row) throw missing();
  return row.workspaceId;
}
export const guard: RequestHandler = async (req, res, next) => {
  const current: Actor = res.locals.pmc;
  if (!res.locals.companies) {
    const [rights, firm] = await Promise.all([
      access(current.id),
      db.pmcFirm.findUnique({
        where: { workspaceId: current.workspaceId },
        select: { details: true },
      }),
    ]);
    Object.assign(current, rights, {
      companyName: (firm?.details as { name?: string })?.name || current.name,
    });
  }
  const [, resource, rawId, rawPart, sub] = req.path.split("/");
  const root = resource.toLowerCase(),
    id = rawId ? decodeURIComponent(rawId) : "",
    part = rawPart ? decodeURIComponent(rawPart) : "",
    area = part.toLowerCase();
  const read = req.method === "GET" || req.method === "HEAD";
  const deny = (): never => {
    throw new HttpError(403, "You do not have access to this module.");
  };
  const allowed: Record<string, string> = {
    employees: "profile",
    profile: "profile",
    developers: "developer-vault",
    teamspace: "teamspace",
    "permission-masters": "permission-masters",
    terms: "society/pmc-engagement",
    places: "societies",
  };
  const needed = allowed[root];
  const companies: Actor[] = res.locals.companies ?? [current];
  let choices = companies.filter(
    (a) => !a.employeeId || !needed || a.modules?.includes(needed),
  );
  // The portal bootstraps these two lists even for employees who have
  // only TeamSpace or Vault. Never borrow society access from another PMC.
  if (root === "societies" || root === "registers") {
    choices = choices.filter(
      (a) => !a.employeeId || a.modules?.includes("societies"),
    );
    if (read && !id && !choices.length) {
      res.json(
        root === "societies"
          ? []
          : { premises: [], documents: [], meetings: [] },
      );
      return;
    }
  }
  if (
    root === "societies" &&
    req.method === "POST" &&
    (!id || id.toLowerCase() === "import")
  )
    choices = choices.filter(
      (a) =>
        !a.employeeId ||
        (a.allSocieties &&
          a.modules?.includes("societies") &&
          a.modules.includes("society/overview")),
    );
  if (root === "tenders")
    choices = choices.filter(
      (a) =>
        !a.employeeId ||
        a.modules?.includes("tenders") ||
        (read && a.modules?.includes("society/tender")),
    );
  if (!choices.length) deny();
  res.locals.scopes = choices;
  res.locals.pmc = choices[0];
  const upload =
    req.is("multipart/form-data") &&
    (root === "files" ||
      (["societies", "developers"].includes(root) &&
        id.toLowerCase() === "import"));
  const requested = req.query.workspaceId ?? req.body?.workspaceId;
  const recordId =
    root === "teamspace"
      ? part
      : root === "societies" && id.toLowerCase() !== "import"
        ? id
        : root === "developers" &&
            !["export", "import"].includes(id.toLowerCase())
          ? id
          : ["files", "permission-masters", "tenders"].includes(root)
            ? id
            : "";
  if (recordId && companies.length > 1) {
    selectScope(
      res,
      await resolveRecord(
        root,
        recordId,
        id.toLowerCase(),
        choices.map((a) => a.workspaceId),
      ),
    );
  } else if (!recordId && root === "tenders" && !read && req.body?.societyId) {
    selectScope(
      res,
      await resolveRecord(
        "societies",
        String(req.body.societyId),
        "",
        choices.map((a) => a.workspaceId),
      ),
    );
  } else if (
    root === "societies" &&
    req.method === "PATCH" &&
    Array.isArray(req.body) &&
    req.body.length &&
    companies.length > 1
  ) {
    const nums = req.body.map((item) => societyNumber(item?.id));
    const targets = await db.pmcSociety.findMany({
      where: {
        number: { in: nums },
        workspaceId: { in: choices.map((a) => a.workspaceId) },
      },
      select: { workspaceId: true },
    });
    if (targets.length !== new Set(nums).size) throw missing();
    if (new Set(targets.map((t) => t.workspaceId)).size > 1)
      throw new HttpError(400, "Save one company's societies at a time.");
    selectScope(res, targets[0].workspaceId);
  } else if (
    !upload &&
    (requested !== undefined ||
      ["terms", "profile", "employees", "permission-masters"].includes(root) ||
      (!read && ["developers", "teamspace", "societies"].includes(root)))
  ) {
    selectScope(res, requested);
  }
  if (req.body && Object.hasOwn(req.body, "workspaceId"))
    delete req.body.workspaceId;
  const actor: Actor = res.locals.pmc;
  if (
    !actor.employeeId ||
    (root === "societies" && id.toLowerCase() === "import")
  )
    return next();
  const has = (key: string) => actor.modules!.includes(key);
  const society = (key: string) => {
    if (!canSee(actor, key)) throw new HttpError(404, "Society not found.");
  };
  if ((root === "employees" || root === "profile") && !read) deny();
  if (root === "societies") {
    if (id && id.toLowerCase() !== "import") {
      society(id.toUpperCase());
      const parts: Record<string, string> = {
        premises: "members",
        documents: "documents",
        meetings: "meetings",
        permissions: "permission",
        feasibility: "feasibility",
        terms: "pmc-engagement",
        committee: "overview",
      };
      if (area === "fees") {
        if (!has("society/billing") && !(has("society/pmc-engagement") && !sub))
          deny();
      } else if (!has("society/" + (parts[area] || "overview"))) deny();
    } else if (!read) {
      if (!has("societies")) deny();
      if (req.method === "PATCH" && Array.isArray(req.body)) {
        for (const item of req.body) {
          society(item?.id);
          const keys = Object.keys(item?.fields ?? {});
          if (keys.includes("projectAssignments")) deny();
          if (
            !has("society/overview") &&
            (!has("society/pmc-engagement") ||
              keys.some(
                (k) =>
                  ![
                    "pmcManager",
                    "managerId",
                    "engagementReference",
                    "engagementStatus",
                    "appointmentDate",
                  ].includes(k),
              ))
          )
            deny();
        }
      } else if (!actor.allSocieties || !has("society/overview")) deny();
    }
  }
  if (root === "tenders") {
    if (!has("tenders") && !(read && has("society/tender"))) deny();
    if (id) {
      const tender = await db.pmcTender.findFirstOrThrow({
        where: {
          id,
          society: { workspaceId: actor.workspaceId },
        },
        select: { societyNumber: true },
      });
      society(societyRef(tender.societyNumber));
    } else if (!read) society(req.body?.societyId);
  }
  next();
};
