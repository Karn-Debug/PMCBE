import { scopes, tag } from "../middleware/workspace-access.js";
import { Router, type RequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  Prisma,
  type PmcTeamTask,
  type PmcTeamTopic,
} from "../generated/prisma/client.js";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
import { societyNumber, societyRef } from "../services/pmc-society.service.js";
import {
  write,
  attach,
  event,
  canSee,
  checkVersion,
  short,
  required,
  json,
  reason,
  today,
  type Tx,
  type Actor,
} from "../services/workspace.js";
const router = Router();
const body = z.string().trim().max(20000);
const ids = z.array(required).max(200);
const topic = z.object({
  name: required,
  description: body.default(""),
  memberIds: ids.default([]),
});
const task = z.object({
  title: required,
  description: body.default(""),
  societyId: short.default(""),
  topicId: short.default(""),
  assigneeId: short.default(""),
  dueDate: z.iso.date(),
  priority: z.enum(["High", "Medium", "Low"]).default("Medium"),
  status: z.enum(["Open", "In progress", "Completed"]).default("Open"),
  fileIds: ids.default([]),
  newTopic: short.optional(),
});
const names = async (tx: Tx, workspaceId: string) =>
  new Map(
    (
      await tx.pmcEmployee.findMany({
        where: { workspaceId },
        select: { id: true, name: true },
      })
    ).map((x) => [x.id, x.name]),
  );
function showTopic(t: PmcTeamTopic, people: Map<string, string>) {
  const { workspaceId, nameKey, ...other } = t;
  return {
    ...other,
    members: t.memberIds.map((id) => people.get(id)).filter(Boolean),
  };
}
function showTask(t: PmcTeamTask, people: Map<string, string>) {
  const { workspaceId, societyNumber, topicId, assigneeId, ...other } = t;
  return {
    ...other,
    societyId: societyNumber ? societyRef(societyNumber) : "",
    topicId: topicId || "",
    assigneeId: assigneeId || "",
    assignee: people.get(assigneeId || "") || "",
  };
}
router.get("/", async (req, res) => {
  const groups = await Promise.all(
    scopes(res).map(async (actor) => {
      const workspaceId = actor.workspaceId;
      const [people, topics, tasks] = await Promise.all([
        names(db, workspaceId),
        db.pmcTeamTopic.findMany({
          where: { workspaceId },
          orderBy: { name: "asc" },
        }),
        db.pmcTeamTask.findMany({
          where: {
            workspaceId,
            ...(actor.employeeId && !actor.allSocieties
              ? {
                  OR: [
                    { societyNumber: null },
                    {
                      societyNumber: {
                        in: actor.societyIds!.map(societyNumber),
                      },
                    },
                  ],
                }
              : {}),
          },
          orderBy: { createdAt: "asc" },
        }),
      ]);
      return {
        topics: topics.map((t) => ({ ...showTopic(t, people), ...tag(actor) })),
        tasks: tasks.map((t) => ({ ...showTask(t, people), ...tag(actor) })),
      };
    }),
  );
  res.json({
    topics: groups.flatMap((g) => g.topics),
    tasks: groups.flatMap((g) => g.tasks),
  });
});
async function saveTopic(
  tx: Tx,
  workspaceId: string,
  data: z.infer<typeof topic>,
  old?: PmcTeamTopic,
) {
  const nameKey = data.name.toLowerCase();
  if (
    (await tx.pmcEmployee.count({
      where: { workspaceId, active: true, id: { in: data.memberIds } },
    })) !== data.memberIds.length
  )
    throw new HttpError(400, "Choose active team members.");
  if (
    await tx.pmcTeamTopic.findFirst({
      where: { workspaceId, nameKey, NOT: old ? { id: old.id } : undefined },
    })
  )
    throw new HttpError(409, "A topic with this name already exists.");
  return old
    ? tx.pmcTeamTopic.update({
        where: { id: old.id },
        data: { ...data, nameKey },
      })
    : tx.pmcTeamTopic.create({ data: { ...data, nameKey, workspaceId } });
}
const topics: RequestHandler = async (req, res) => {
  const workspaceId: string = res.locals.pmc.workspaceId,
    id = String(req.params.topicId || "");
  const result = await write(async (tx) => {
    const old = id
      ? await tx.pmcTeamTopic.findFirstOrThrow({ where: { workspaceId, id } })
      : undefined;
    if (old && (req.method !== "DELETE" || req.body?.updatedAt))
      checkVersion(old.updatedAt, req.body?.updatedAt);
    if (req.method === "DELETE") {
      await tx.pmcTeamTask.updateMany({
        where: { workspaceId, topicId: id },
        data: { topicId: null },
      });
      await tx.pmcTeamTopic.delete({ where: { id, workspaceId } });
      return;
    }
    const row = await saveTopic(
      tx,
      workspaceId,
      topic.parse({ ...old, ...req.body }),
      old,
    );
    return showTopic(row, await names(tx, workspaceId));
  });
  if (!result) res.sendStatus(204);
  else res.status(id ? 200 : 201).json({ ...result, ...tag(res.locals.pmc) });
};
router
  .post("/topics", topics)
  .patch("/topics/:topicId", topics)
  .delete("/topics/:topicId", topics);
type Operation = "add" | "patch" | "comment" | "delete" | "restore";
function tasks(op: Operation): RequestHandler {
  return async (req, res) => {
    const actor: Actor = res.locals.pmc,
      workspaceId = actor.workspaceId,
      id = String(req.params.taskId || randomUUID()),
      input = req.body ?? {};
    const result = await write(async (tx) => {
      const old =
        op === "add"
          ? null
          : await tx.pmcTeamTask.findFirstOrThrow({
              where: { id, workspaceId },
            });
      if (old?.societyNumber && !canSee(actor, societyRef(old.societyNumber)))
        throw new HttpError(404, "Task not found.");
      if (old && (op === "patch" || input.updatedAt))
        checkVersion(old.updatedAt, input.updatedAt);
      if (!!old?.deleted !== (op === "restore"))
        throw new HttpError(409, "Refresh the task before continuing.");
      const people = await names(tx, workspaceId);
      const author = { by: actor.name, at: new Date().toISOString() };
      const history = (text: string) =>
        json([{ ...author, text }, ...((old?.history as unknown[]) ?? [])]);
      let result: PmcTeamTask;
      if (old && op === "comment") {
        const { text, fileIds } = z
          .object({ text: body.default(""), fileIds: ids.default([]) })
          .parse(input);
        if (!text && !fileIds.length)
          throw new HttpError(400, "Add text or a file.");
        const files = await attach(tx, actor, id, "task", fileIds);
        result = await tx.pmcTeamTask.update({
          where: { id },
          data: {
            comments: json([
              ...(old.comments as unknown[]),
              { ...author, id: randomUUID(), text, files },
            ]),
          },
        });
      } else if (old && (op === "delete" || op === "restore")) {
        const deleted =
          op === "delete"
            ? {
                by: actor.name,
                on: today(),
                reason: reason.parse(input.reason),
              }
            : null;
        result = await tx.pmcTeamTask.update({
          where: { id },
          data: {
            deleted: deleted ?? Prisma.DbNull,
            history: history(
              deleted
                ? "deleted the task: " + deleted.reason
                : "restored the task",
            ),
          },
        });
      } else {
        const prev = old ? showTask(old, people) : undefined;
        const data = task.parse({
          ...prev,
          fileIds: ((old?.files as { id: string }[]) ?? []).map((f) => f.id),
          ...input,
        });
        if (!old && data.status === "Completed")
          throw new HttpError(400, "New tasks must be open or in progress.");
        const { societyId, topicId, assigneeId, fileIds, newTopic, ...fields } =
          data;
        if (
          societyId &&
          (!canSee(actor, societyId) ||
            !(await tx.pmcSociety.count({
              where: { workspaceId, number: societyNumber(societyId) },
            })))
        )
          throw new HttpError(404, "Society not found.");
        if (assigneeId) {
          const employee = await tx.pmcEmployee.findFirst({
            where: { workspaceId, id: assigneeId, active: true },
          });
          if (
            !employee ||
            (societyId &&
              !employee.allSocieties &&
              !employee.societyIds.includes(societyId))
          )
            throw new HttpError(
              400,
              "Choose an active employee with access to this society.",
            );
        }
        const topicKey = newTopic
          ? (
              await saveTopic(tx, workspaceId, {
                name: newTopic,
                description: "",
                memberIds: assigneeId ? [assigneeId] : [],
              })
            ).id
          : topicId;
        if (
          topicKey &&
          !(await tx.pmcTeamTopic.count({
            where: { workspaceId, id: topicKey },
          }))
        )
          throw new HttpError(404, "Topic not found.");
        const files = await attach(tx, actor, id, "task", fileIds);
        const removed = ((old?.files as { id: string }[]) ?? [])
          .filter((f) => !fileIds.includes(f.id))
          .map((f) => f.id);
        if (removed.length)
          await tx.pmcSharedFile.updateMany({
            where: { workspaceId, ownerId: id, id: { in: removed } },
            data: { ownerId: null },
          });
        const changes: string[] = [];
        if (prev) {
          if (prev.status !== data.status)
            changes.push("moved it to " + data.status);
          if (prev.assigneeId !== assigneeId)
            changes.push(
              assigneeId
                ? "assigned it to " + people.get(assigneeId)
                : "left it unassigned",
            );
          if (prev.dueDate !== data.dueDate)
            changes.push(
              "set the due date to " +
                data.dueDate.slice(2).split("-").reverse().join("-"),
            );
          if (prev.priority !== data.priority)
            changes.push("set the priority to " + data.priority);
          if (
            prev.title !== data.title ||
            prev.description !== data.description ||
            prev.topicId !== topicKey ||
            prev.societyId !== societyId ||
            JSON.stringify(fileIds) !==
              JSON.stringify((prev.files as { id: string }[]).map((f) => f.id))
          )
            changes.push("edited the details");
        } else changes.push("created the task");
        const save = {
          ...fields,
          societyNumber: societyId ? societyNumber(societyId) : null,
          topicId: topicKey || null,
          assigneeId: assigneeId || null,
          files: json(files),
          history: changes.length
            ? history(changes.join(", "))
            : json(old!.history),
          completedOn:
            data.status === "Completed" ? old?.completedOn || today() : null,
        };
        result = old
          ? await tx.pmcTeamTask.update({ where: { id }, data: save })
          : await tx.pmcTeamTask.create({
              data: {
                ...save,
                id,
                workspaceId,
                comments: [],
                createdBy: actor.name,
              },
            });
      }
      const shown = showTask(result, people);
      const title =
        op === "comment"
          ? "New comment on " + result.title
          : "Task assigned to you · " + result.title;
      if (
        result.assigneeId &&
        (op === "comment" || result.assigneeId !== old?.assigneeId)
      ) {
        const assignee = await tx.pmcEmployee.findUnique({
          where: { id: result.assigneeId },
        });
        if (assignee?.userId)
          await event(
            tx,
            actor,
            shown.societyId || null,
            title,
            "/teamspace",
            assignee.userId,
          );
      }
      if (shown.societyId)
        await event(
          tx,
          actor,
          shown.societyId,
          "TeamSpace · " + result.title,
          "/teamspace",
        );
      return shown;
    });
    res.status(op === "add" ? 201 : 200).json({ ...result, ...tag(actor) });
  };
}
router
  .post("/tasks", tasks("add"))
  .patch("/tasks/:taskId", tasks("patch"))
  .post("/tasks/:taskId/comments", tasks("comment"))
  .delete("/tasks/:taskId", tasks("delete"))
  .post("/tasks/:taskId/restore", tasks("restore"));
export default router;
