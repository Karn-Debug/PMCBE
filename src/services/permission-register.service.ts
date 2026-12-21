import { z } from "zod";
import { db } from "../config/database.js";
import {
  Prisma,
  type PmcPermissionStatus,
} from "../generated/prisma/client.js";
import { HttpError } from "../utils/http-error.js";
import {
  ensureCatalogue,
  nameField,
  nameKey,
  textField,
} from "./permission-catalog.service.js";

const heads = [
  ["pre_iod", "Pre IOD"],
  ["iod", "IOD"],
  ["post_iod", "Post IOD"],
  ["plinth_cc", "Plinth CC"],
  ["further_cc", "Further CC"],
  ["oc", "OC"],
];
type Tx = Prisma.TransactionClient;
type Actor = { workspaceId: string; id: string; name: string };
export async function lockSociety(tx: Tx, number: number) {
  await tx.$queryRaw`SELECT number FROM "AtelierSociety" WHERE number = ${number} FOR UPDATE`;
}
export async function setupPermissions(societyNumber: number) {
  await db.$transaction(async (tx) => {
    await lockSociety(tx, societyNumber);
    let iodId: string | undefined;
    for (const [index, [key, name]] of heads.entries()) {
      const subgroup = index >= 3;
      const entry = await tx.pmcPermissionEntry.upsert({
        where: { societyNumber_headKey: { societyNumber, headKey: key } },
        update: {},
        create: {
          societyNumber,
          headKey: key,
          name,
          nameKey: null,
          phase: subgroup ? "iod" : key,
          stage: subgroup ? key : null,
          parentId: subgroup ? iodId : null,
        },
      });
      if (key === "iod") iodId = entry.id;
    }
  });
}
const fileMeta = {
  id: true,
  entryId: true,
  kind: true,
  filename: true,
  mime: true,
  remark: true,
  expDate: true,
  uploadedBy: true,
  createdAt: true,
} as const;
const entries = {
  files: { select: fileMeta, orderBy: { createdAt: "asc" as const } },
  master: { select: { ref: true, type: true } },
};
type Entry = Prisma.PmcPermissionEntryGetPayload<{ include: typeof entries }>;
type Node = ReturnType<typeof nodeFields> & { children: Node[] };
function nodeFields(
  row: Entry,
  base: string,
  users: Map<string, { id: string; name: string }>,
) {
  const kinds = [...new Set(row.files.map((f) => f.kind))];
  const file_groups = kinds.map((file_type) => ({
    file_type,
    files: row.files
      .filter((f) => f.kind === file_type)
      .map((f) => {
        const url = base + "/" + row.id + "/files/" + f.id;
        return {
          id: f.id,
          file_name: f.filename,
          file_type,
          exp_date: f.expDate,
          remark: f.remark,
          created_at: f.createdAt,
          uploader: { name: f.uploadedBy },
          view_url: url + "/view",
          download_url: url + "/download",
        };
      }),
  }));
  return {
    key: row.headKey,
    label: row.name,
    summary: {
      leaf_permissions: 0,
      issued: 0,
      pending: 0,
      expired: 0,
      expiring: 0,
      file_count: row.files.length,
      progress_percent: 0,
    },
    id: row.id,
    updatedAt: row.updatedAt,
    name: row.name,
    parent_id: row.parentId,
    permission_id: row.masterId,
    head_key: row.headKey,
    is_heading: !!row.headKey,
    permission_phase: row.phase,
    permission_stage: row.stage,
    source: row.master?.ref || row.headKey === "pre_iod" ? "global" : "custom",
    type: row.type ?? row.master?.type,
    iod_refs: row.iodRefs,
    external_ref: row.externalRef,
    added_by_ai: row.addedByAi,
    ai_confidence: row.aiConfidence,
    permission_flag: row.flagged,
    compliance: row.compliance,
    ai_permissions_text: row.aiText,
    remark: row.remark,
    updated_by_user: { name: row.updatedBy },
    manual_permission_status: row.status,
    permission_status: row.status,
    assigned_user: users.get(row.teamId || ""),
    consultant_assigned_user: users.get(row.consultantId || ""),
    exp_date: row.expDate,
    file_groups,
    file_count: row.files.length,
    has_certificate_pdf: row.files.some(
      (f) => f.kind === "certificate" && f.mime === "application/pdf",
    ),
  };
}
export async function getRegister(
  number: number,
  workspaceId: string,
  base: string,
  expiryDays: number,
) {
  const [rows, users] = await Promise.all([
    db.pmcPermissionEntry.findMany({
      where: { societyNumber: number },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: entries,
    }),
    db.atelierUser.findMany({
      where: { workspaceId, active: true },
      select: { id: true, name: true, role: true },
      orderBy: { name: "asc" },
    }),
  ]);
  const people = new Map(users.map((u) => [u.id, u]));
  const nodes = new Map<string, Node>(
    rows.map((r) => [r.id, { ...nodeFields(r, base, people), children: [] }]),
  );
  for (const node of nodes.values())
    if (node.parent_id) nodes.get(node.parent_id)?.children.push(node);
  const groups = heads
    .slice(0, 3)
    .flatMap(([key]) => [...nodes.values()].filter((n) => n.head_key === key));
  const today = Date.parse(new Date().toISOString().slice(0, 10));
  function rollup(n: Node): PmcPermissionStatus {
    if (n.head_key === "iod")
      n.children.sort(
        (a, b) =>
          heads.findIndex(([key]) => key === a.head_key) -
          heads.findIndex(([key]) => key === b.head_key),
      );
    const childStatuses = n.children.map(rollup);
    if (childStatuses.length)
      n.permission_status = childStatuses.every((s) => s === "approved")
        ? "approved"
        : childStatuses.some((s) => s !== "pending" && s !== "not_applied")
          ? "in_progress"
          : "pending";
    else if (!n.is_heading && n.has_certificate_pdf)
      n.permission_status = "approved";
    const totals = n.summary;
    if (!n.is_heading && !n.children.length) {
      totals.leaf_permissions = 1;
      totals.issued = Number(n.permission_status === "approved");
      totals.pending = 1 - totals.issued;
      if (n.exp_date) {
        const days = (n.exp_date.getTime() - today) / 86400000;
        totals.expired = Number(days < 0);
        totals.expiring = Number(days >= 0 && days <= expiryDays);
      }
    }
    for (const child of n.children) {
      for (const field of [
        "leaf_permissions",
        "issued",
        "pending",
        "expired",
        "expiring",
        "file_count",
      ] as const)
        totals[field] += child.summary[field];
    }
    if (totals.leaf_permissions)
      totals.progress_percent = Math.round(
        (100 * totals.issued) / totals.leaf_permissions,
      );
    return n.permission_status;
  }
  groups.forEach(rollup);
  return {
    groups,
    phase_summaries: groups.map((g) => ({
      key: g.head_key,
      label: g.name,
      permission_status: g.permission_status,
      summary: g.summary,
    })),
    initialized: groups.length === 3,
    hierarchy_version: 2,
    expiry_days: expiryDays,
    users,
    total_permissions: rows.filter((n) => !n.headKey).length,
    total_files: rows.reduce((s, r) => s + r.files.length, 0),
  };
}
const fields = z
  .object({
    updatedAt: z.iso.datetime(),
    name: nameField,
    parentId: z.string().min(1),
    masterId: z.string().min(1).nullable(),
    status: z.enum([
      "pending",
      "applied",
      "in_progress",
      "approved",
      "expired",
      "rejected",
      "document_missing",
      "not_applied",
      "paid",
    ]),
    expDate: z.iso.date().nullable(),
    teamId: z.string().nullable(),
    consultantId: z.string().nullable(),
    compliance: textField,
    aiText: textField,
    remark: textField,
    type: z.enum(["IOD", "CC", "OC"]).nullable(),
    iodRefs: z.string().trim().max(255).nullable(),
    externalRef: nameField.nullable(),
    addedByAi: z.boolean(),
    aiConfidence: z.number().min(0).max(1).nullable(),
    flagged: z.boolean(),
  })
  .partial()
  .strict();
export async function saveEntry(
  societyNumber: number,
  actor: Actor,
  id: string | undefined,
  input: unknown,
) {
  const batch = Array.isArray(input);
  const items = batch
    ? z.array(fields).min(1).max(60).parse(input)
    : [fields.parse(input)];
  if (batch && id)
    throw new HttpError(400, "Edit one existing permission at a time.");
  if (!id) await ensureCatalogue(actor.workspaceId);
  return db.$transaction(
    async (tx) => {
      await lockSociety(tx, societyNumber);
      const result = [];
      for (const item of items)
        result.push(await persistEntry(tx, societyNumber, actor, id, item));
      return batch ? result : result[0];
    },
    { timeout: 30000 },
  );
}
async function persistEntry(
  tx: Tx,
  societyNumber: number,
  actor: Actor,
  id: string | undefined,
  { updatedAt, ...data }: z.infer<typeof fields>,
) {
  if (!id && data.externalRef) {
    const existing = await tx.pmcPermissionEntry.findUnique({
      where: {
        societyNumber_externalRef: {
          societyNumber,
          externalRef: data.externalRef,
        },
      },
    });
    if (existing) return existing;
  }
  const current = id
    ? await tx.pmcPermissionEntry.findUniqueOrThrow({
        where: { id, societyNumber },
      })
    : null;
  if (current && updatedAt && updatedAt !== current.updatedAt.toISOString())
    throw new HttpError(409, "This permission changed. Refresh before saving.");
  if (current?.headKey) {
    const values = fields
      .pick({ remark: true, expDate: true, compliance: true, aiText: true })
      .strict()
      .parse(data);
    return tx.pmcPermissionEntry.update({
      where: { id: current.id, societyNumber },
      data: {
        ...values,
        expDate:
          values.expDate === undefined
            ? undefined
            : values.expDate
              ? new Date(values.expDate)
              : null,
        updatedBy: actor.name,
      },
    });
  }
  if (
    current &&
    data.masterId !== undefined &&
    data.masterId !== current.masterId
  )
    throw new HttpError(400, "The catalogue link cannot be replaced.");
  const parentId = data.parentId || current?.parentId;
  if (!parentId) throw new HttpError(400, "Choose a permission branch.");
  const rows = await tx.pmcPermissionEntry.findMany({
    where: { societyNumber },
    select: {
      id: true,
      parentId: true,
      headKey: true,
      phase: true,
      stage: true,
    },
  });
  if (id && data.status && rows.some((r) => r.parentId === id))
    throw new HttpError(409, "Parent status comes from its children.");
  const parent = rows.find((r) => r.id === parentId);
  if (!parent || parent.headKey === "iod")
    throw new HttpError(400, "Choose Pre IOD, Post IOD or a stage within IOD.");
  const descendants = new Set<string>();
  if (id) {
    const queue = [id];
    for (let pos = 0; pos < queue.length; pos++) {
      const k = queue[pos];
      descendants.add(k);
      queue.push(...rows.filter((r) => r.parentId === k).map((r) => r.id));
    }
    if (descendants.has(parentId))
      throw new HttpError(
        400,
        "A permission cannot be placed inside its own branch.",
      );
  }
  const master =
    data.masterId && !current
      ? await tx.pmcPermissionMaster.findFirstOrThrow({
          where: {
            id: data.masterId,
            workspaceId: actor.workspaceId,
            active: true,
          },
        })
      : null;
  const name = data.name || master?.name || current?.name;
  if (!name)
    throw new HttpError(
      400,
      "Enter a permission name or choose a catalogue item.",
    );
  const people = [
    ...new Set(
      [data.teamId, data.consultantId].filter((s): s is string => !!s),
    ),
  ];
  if (
    people.length !==
    (await tx.atelierUser.count({
      where: {
        id: { in: people },
        workspaceId: actor.workspaceId,
        active: true,
      },
    }))
  )
    throw new HttpError(400, "Choose an active workspace assignee.");
  const { masterId, expDate, ...updates } = data;
  const values = {
    ...updates,
    name,
    nameKey: nameKey(name),
    parentId,
    phase: parent.phase,
    stage: parent.stage,
    updatedBy: actor.name,
    expDate:
      expDate === undefined ? undefined : expDate ? new Date(expDate) : null,
  };
  if (id) {
    if (current?.parentId !== parentId)
      await tx.pmcPermissionEntry.updateMany({
        where: { societyNumber, id: { in: [...descendants] } },
        data: { phase: parent.phase, stage: parent.stage },
      });
    return tx.pmcPermissionEntry.update({
      where: { id, societyNumber },
      data: values,
    });
  }
  const catalogEntry =
    master ??
    (await tx.pmcPermissionMaster.upsert({
      where: {
        workspaceId_nameKey: {
          workspaceId: actor.workspaceId,
          nameKey: nameKey(name),
        },
      },
      create: {
        workspaceId: actor.workspaceId,
        name,
        nameKey: nameKey(name),
        stage: parent.stage,
        type: data.type,
        compliance: data.compliance,
        aiText: data.aiText,
      },
      update: {},
    }));
  if (!catalogEntry.active)
    throw new HttpError(409, "This catalogue permission is inactive.");
  return tx.pmcPermissionEntry.create({
    data: {
      ...values,
      societyNumber,
      masterId: catalogEntry.id,
      type: data.type ?? catalogEntry.type,
      compliance: data.compliance ?? catalogEntry.compliance,
      aiText: data.aiText ?? catalogEntry.aiText,
    },
  });
}
export async function removeEntry(societyNumber: number, id: string) {
  await db.$transaction(async (tx) => {
    await lockSociety(tx, societyNumber);
    const row = await tx.pmcPermissionEntry.findUniqueOrThrow({
      where: { id, societyNumber },
      include: { _count: { select: { children: true } } },
    });
    if (row.headKey || row._count.children)
      throw new HttpError(
        409,
        "Fixed headings and permissions with children cannot be removed. Move the children first.",
      );
    await tx.pmcPermissionEntry.delete({ where: { id, societyNumber } });
  });
}
