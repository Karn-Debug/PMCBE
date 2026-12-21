import type { RequestHandler } from "express";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
import { canSee, type Actor } from "../services/workspace.js";
import { societyRef } from "../services/atelier-society.service.js";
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
export const guard: RequestHandler = async (req, res, next) => {
  const actor: Actor = res.locals.atelier;
  Object.assign(actor, await access(actor.id));
  if (!actor.employeeId) return next();
  const has = (key: string) => actor.modules!.includes(key);
  const deny = () => {
    throw new HttpError(403, "You do not have access to this module.");
  };
  const society = (id: string) => {
    if (!canSee(actor, id)) throw new HttpError(404, "Society not found.");
  };
  const [, root, id, area, sub] = req.path.toLowerCase().split("/");
  const read = req.method === "GET" || req.method === "HEAD";
  const allowed: Record<string, string> = {
    employees: "profile",
    profile: "profile",
    developers: "developer-vault",
    teamspace: "teamspace",
    "permission-masters": "permission-masters",
    terms: "society/pmc-engagement",
    places: "societies",
  };
  if (root in allowed && !has(allowed[root])) deny();
  if ((root === "employees" || root === "profile") && !read) deny();
  if (root === "societies") {
    if (id && id !== "import") {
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
          id: decodeURIComponent(req.path.split("/")[2]),
          society: { workspaceId: actor.workspaceId },
        },
        select: { societyNumber: true },
      });
      society(societyRef(tender.societyNumber));
    } else if (!read) society(req.body?.societyId);
  }
  next();
};
