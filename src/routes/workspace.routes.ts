import { Prisma } from "../generated/prisma/client.js";
import { Router, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
import { z } from "zod";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
import {
  today,
  meta,
  canSee,
  validatedFile,
  type Actor,
} from "../services/workspace.js";
import {
  societyNumber,
  findSociety,
  societyRef,
} from "../services/pmc-society.service.js";
import teamspace from "./teamspace.routes.js";
import profile from "./profile.routes.js";
import contract from "./contract.routes.js";
import { guard, scopes, selectUpload } from "../middleware/workspace-access.js";
const router = Router();
router.use(guard, profile, contract).use("/teamspace", teamspace);
const upload = multer({
  limits: { files: 1, fields: 2, fileSize: 25 * 1024 * 1024 },
}).single("file");
const parse: RequestHandler = (req, res, next) =>
  upload(req, res, (e) =>
    next(
      e?.code === "LIMIT_FILE_SIZE"
        ? new HttpError(413, "Choose a file up to 25 MB.")
        : e,
    ),
  );
function rights(a: Actor, purpose: string) {
  if (!a.employeeId) return;
  if (
    !a.modules?.includes(
      purpose === "task"
        ? "teamspace"
        : purpose === "payment"
          ? "society/billing"
          : "profile",
    )
  )
    throw new HttpError(403, "File access denied.");
}
router.post("/files", parse, async (req, res) => {
  const purpose = z
    .enum(["task", "payment", "logo", "signature", "photo"])
    .parse(req.body.purpose);
  selectUpload(
    res,
    req.body.workspaceId,
    purpose === "task"
      ? "teamspace"
      : purpose === "payment"
        ? "society/billing"
        : "profile",
  );
  const actor: Actor = res.locals.pmc,
    workspaceId = actor.workspaceId;
  rights(actor, purpose);
  const data = validatedFile(req.file, purpose);
  await db.pmcSharedFile.deleteMany({
    where: {
      workspaceId,
      ownerId: null,
      createdAt: { lt: new Date(Date.now() - 86400000) },
    },
  });
  const f = await db.pmcSharedFile.create({
    data: {
      ...data,
      workspaceId,
      purpose,
      uploadedBy: actor.id,
      id: "file_" + crypto.randomUUID(),
    },
    select: meta,
  });
  res.status(201).json({ ...f, url: "/api/pmc/files/" + f.id });
});
const file: RequestHandler = async (req, res) => {
  const actor: Actor = res.locals.pmc,
    id = String(req.params.fileId),
    workspaceId = actor.workspaceId;
  const f = await db.pmcSharedFile.findFirstOrThrow({
    where: { workspaceId, id },
  });
  rights(actor, f.purpose);
  const missing = () => {
    throw new HttpError(404, "File not found.");
  };
  if (!f.ownerId && f.uploadedBy !== actor.id) missing();
  if (f.ownerId && f.purpose === "payment" && !canSee(actor, f.ownerId))
    missing();
  if (f.ownerId && f.purpose === "task") {
    const t = await db.pmcTeamTask.findFirstOrThrow({
      where: { workspaceId, id: f.ownerId },
      select: { societyNumber: true },
    });
    if (t.societyNumber && !canSee(actor, societyRef(t.societyNumber)))
      missing();
  }
  if (req.method === "DELETE") {
    if (f.ownerId) throw new HttpError(409, "A record still uses this file.");
    await db.pmcSharedFile.delete({
      where: { id, workspaceId, ownerId: null },
    });
    res.sendStatus(204);
    return;
  }
  res
    .set("Content-Security-Policy", "default-src 'none'; sandbox")
    .set(
      "Content-Disposition",
      "attachment; filename*=UTF-8''" + encodeURIComponent(f.name),
    )
    .type(f.type)
    .send(Buffer.from(f.content));
};
router.route("/files/:fileId").get(file).delete(file);
// Compute due reminders from live assignments. Store only read receipts so
// completed, deleted or reassigned tasks disappear immediately.
async function dueReminders(actor: Actor) {
  if (!actor.employeeId || !actor.modules?.includes("teamspace")) return [];
  const now = today();
  const until = new Date(now + "T00:00:00Z");
  until.setUTCDate(until.getUTCDate() + 7);
  const tasks = await db.pmcTeamTask.findMany({
    where: {
      workspaceId: actor.workspaceId,
      assigneeId: actor.employeeId,
      status: { not: "Completed" },
      deleted: { equals: Prisma.DbNull },
      dueDate: { lte: until.toISOString().slice(0, 10) },
      ...(!actor.allSocieties
        ? {
            OR: [
              { societyNumber: null },
              { societyNumber: { in: actor.societyIds!.map(societyNumber) } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      title: true,
      dueDate: true,
      societyNumber: true,
      updatedAt: true,
    },
    orderBy: { dueDate: "asc" },
    take: 100,
  });
  return tasks.map((t) => ({
    id: ["due", actor.id, t.id, t.dueDate].join(":"),
    workspaceId: actor.workspaceId,
    userId: actor.id,
    societyId: t.societyNumber ? societyRef(t.societyNumber) : null,
    title:
      (t.dueDate < now
        ? "Overdue"
        : t.dueDate === now
          ? "Due today"
          : "Due " + t.dueDate) +
      " · " +
      t.title,
    link: "/teamspace",
    createdAt: t.updatedAt,
  }));
}
router.get("/notifications", async (_req, res) => {
  const groups = await Promise.all(
    scopes(res).map(async (actor) => {
      const scope = { workspaceId: actor.workspaceId, userId: actor.id };
      const [reminders, events] = await Promise.all([
        dueReminders(actor),
        db.pmcEvent.findMany({
          where: {
            ...scope,
            NOT: { id: { startsWith: "due:" } },
            ...(!actor.modules?.includes("teamspace")
              ? { link: { not: "/teamspace" } }
              : {}),
          },
          orderBy: { createdAt: "desc" },
          take: 100,
        }),
      ]);
      const receipts = reminders.length
        ? await db.pmcEvent.findMany({
            where: { ...scope, id: { in: reminders.map((r) => r.id) } },
            select: { id: true, readAt: true },
          })
        : [];
      const read = new Map(receipts.map((e) => [e.id, e.readAt]));
      return [
        ...reminders.map((r) => ({ ...r, readAt: read.get(r.id) ?? null })),
        ...events.filter((e) => !e.societyId || canSee(actor, e.societyId)),
      ];
    }),
  );
  res.json(groups.flat());
});
router.post("/notifications/read", async (req, res) => {
  await Promise.all(
    scopes(res).map(async (actor) => {
      const ids = z.array(z.string()).max(200).parse(req.body?.ids);
      const readAt = new Date();
      if (ids.some((id) => id.startsWith("due:"))) {
        const data = (await dueReminders(actor))
          .filter((r) => ids.includes(r.id))
          .map((r) => ({ ...r, readAt }));
        if (data.length)
          await db.pmcEvent.createMany({ data, skipDuplicates: true });
      }
      await db.pmcEvent.updateMany({
        where: {
          workspaceId: actor.workspaceId,
          userId: actor.id,
          id: { in: ids },
          readAt: null,
        },
        data: { readAt },
      });
    }),
  );
  res.sendStatus(204);
});
router.get("/societies/:id/activity", async (req, res) => {
  const { workspaceId } = res.locals.pmc,
    societyId = String(req.params.id);
  await findSociety(workspaceId, societyNumber(societyId));
  res.json(
    await db.pmcEvent.findMany({
      where: { workspaceId, societyId, userId: null },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
  );
});
router.use(
  "/places",
  rateLimit({
    windowMs: 60000,
    limit: 60,
    keyGenerator: (_req, res) => res.locals.pmc.id,
    message: { error: "Try again in a minute." },
  }),
);
const box = {
  low: { latitude: 18.89, longitude: 72.77 },
  high: { latitude: 19.31, longitude: 72.99 },
};
async function places(path: string, mask: string, body?: unknown) {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key)
    throw new HttpError(
      501,
      "Place lookup is unavailable. Paste a Google Maps link.",
    );
  const r = await fetch("https://places.googleapis.com/v1/places" + path, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": mask,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!r?.ok)
    throw new HttpError(502, "Place lookup failed. Paste a Google Maps link.");
  return r.json();
}
router.get("/places/search", async (req, res) => {
  const input = z.string().trim().min(2).max(256).parse(req.query.q);
  const data = await places(
    ":autocomplete",
    "suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat",
    {
      input,
      includedRegionCodes: ["in"],
      locationRestriction: { rectangle: box },
    },
  );
  type Suggestion = {
    placePrediction?: {
      placeId: string;
      structuredFormat: {
        mainText: { text: string };
        secondaryText?: { text: string };
      };
    };
  };
  res.json({
    results: (data.suggestions ?? []).flatMap(
      ({ placePrediction: p }: Suggestion) =>
        p
          ? [
              {
                id: p.placeId,
                name: p.structuredFormat.mainText.text,
                secondaryText: p.structuredFormat.secondaryText?.text || "",
              },
            ]
          : [],
    ),
  });
});
router.get("/places/:placeId", async (req, res) => {
  const id = z
    .string()
    .regex(/^[\w-]{1,256}$/)
    .parse(req.params.placeId);
  const p = await places("/" + id, "displayName,formattedAddress,location");
  const { latitude: lat, longitude: lng } = p.location ?? {};
  if (!(
    lat >= box.low.latitude &&
    lat <= box.high.latitude &&
    lng >= box.low.longitude &&
    lng <= box.high.longitude
  ))
    throw new HttpError(400, "Select a place in Mumbai.");
  res.json({
    id,
    name: p.displayName.text,
    address: p.formattedAddress,
    googleMapsUrl:
      "https://www.google.com/maps/search/?api=1&query=" +
      lat +
      "," +
      lng +
      "&query_place_id=" +
      id,
    lat,
    lng,
  });
});
export default router;
