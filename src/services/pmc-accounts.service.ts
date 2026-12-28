import { modern, usernameFor, lockName } from "./company-login.js";
import { checkContact, validGstin } from "./profile-validation.js";
import bcrypt from "bcryptjs";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "../config/database.js";
import { Prisma } from "../generated/prisma/client.js";
import { HttpError } from "../utils/http-error.js";
import { hash } from "../utils/crypto.js";
import { json, write, type Tx } from "./workspace.js";
import { seedCatalogue } from "./permission-catalog.service.js";
import { sendAccess } from "./account-mail.js";

const text = z.string().trim().min(1).max(200);
const optionalCode = (pattern: RegExp) =>
  z.string().trim().toUpperCase().regex(pattern).or(z.literal(""));
const fields = z.strictObject({
  name: text,
  email: z.string().trim().max(254).toLowerCase().email(),
  companyName: text,
  mobile: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/),
  address: z.string().trim().min(1).max(4000),
  size: z.enum(["", "1-11", "12-50", "51-200", "200+"]).optional(),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .max(15, "Enter a valid GST No.")
    .optional(),
  pan: optionalCode(/^[A-Z]{5}\d{4}[A-Z]$/).optional(),
  registrationNo: z.string().trim().max(40).toUpperCase().optional(),
});
const storedFields = z.object(fields.shape);
type Details = z.infer<typeof fields>;
function validate(d: Details) {
  if (d.gstin && !validGstin(d.gstin))
    throw new z.ZodError([
      { code: "custom", path: ["gstin"], message: "Enter a valid GST No." },
    ]);
  if (d.gstin && d.pan && d.gstin.slice(2, 12) !== d.pan)
    throw new z.ZodError([
      {
        code: "custom",
        path: ["gstin"],
        message: "Characters 3 to 12 of the GSTIN must match the PAN.",
      },
    ]);
  return d;
}
function firm(d: Details) {
  return {
    name: d.companyName,
    contactPerson: d.name,
    email: d.email,
    address: d.address,
    mobile: d.mobile,
    size: d.size || "",
    gstin: d.gstin || "",
    pan: d.pan || "",
    registrationNo: d.registrationNo || "",
    type: "",
    alternateEmail: "",
  };
}
const owner = { role: "pmc", employee: null } as const;
const columns = {
  id: true,
  username: true,
  email: true,
  name: true,
  workspaceId: true,
  active: true,
  createdAt: true,
  updatedAt: true,
  loginInvite: { select: { expiresAt: true, sentAt: true } },
  workspace: { select: { firm: { select: { details: true } } } },
} as const;
type Owner = Prisma.PmcUserGetPayload<{ select: typeof columns }>;
function present(u: Owner) {
  const d = (u.workspace.firm?.details ?? {}) as Record<string, string>;
  return {
    id: u.id,
    username: u.username,
    name: u.name,
    email: u.email,
    companyName: d.name || "",
    mobile: d.mobile || "",
    address: d.address || "",
    size: (d.size || "") as NonNullable<Details["size"]>,
    gstin: d.gstin || "",
    pan: d.pan || "",
    registrationNo: d.registrationNo || "",
    workspaceId: u.workspaceId,
    status: u.active ? "active" : "inactive",
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
    reason: null,
    invitation: u.loginInvite,
  };
}
function application(r: Prisma.PmcAccessRequestGetPayload<{}>) {
  return {
    ...storedFields.parse(r),
    id: r.id,
    username: null,
    email: r.email,
    workspaceId: null,
    status: r.rejectedAt ? "rejected" : "pending",
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    reason: r.reason,
    invitation: null,
  };
}
const conflict = () =>
  new HttpError(409, "This email is already registered or awaiting review.");
const stale = () =>
  new HttpError(
    409,
    "The account status has changed. Refresh the list and try again.",
  );

export async function requestAccess(input: unknown) {
  const data = validate(fields.parse(input));
  await checkContact(data);
  // Do not reveal whether the address is already registered. Never overwrite an earlier submission.
  try {
    await write(async (tx) => {
      if (await tx.pmcUser.count({ where: { email: data.email } })) return;
      await tx.pmcAccessRequest.createMany({
        data: [data],
        skipDuplicates: true,
      });
    });
  } catch (e) {
    if (!(
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === "P2034" &&
      (await db.pmcAccessRequest.count({ where: { email: data.email } }))
    ))
      throw e;
  }
}
export async function account(id: string) {
  const u = await db.pmcUser.findFirst({
    where: { ...owner, id },
    select: columns,
  });
  if (u) return present(u);
  return application(
    await db.pmcAccessRequest.findUniqueOrThrow({ where: { id } }),
  );
}

const filters = z.strictObject({
  status: z
    .enum(["all", "active", "inactive", "pending", "rejected"])
    .default("all"),
  q: z.string().trim().max(200).default(""),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export async function accounts(input: unknown, exportAll = false) {
  const { status, q, page, limit } = filters.parse(input);
  const active =
    status === "active" ? true : status === "inactive" ? false : undefined;
  const search = { contains: q, mode: "insensitive" as const };
  // Only project the admin fields. Employees are managed inside each workspace.
  const usersWhere: Prisma.PmcUserWhereInput = {
    ...owner,
    active,
    ...(status === "pending" || status === "rejected"
      ? { id: { in: [] } }
      : {}),
    ...(q
      ? {
          OR: [
            { username: search },
            { name: search },
            { email: search },
            ...["name", "mobile", "gstin", "pan", "registrationNo"].map(
              (k) => ({
                workspace: {
                  firm: {
                    details: {
                      path: [k],
                      string_contains: q,
                      mode: "insensitive" as const,
                    },
                  },
                },
              }),
            ),
          ],
        }
      : {}),
  };
  const requestsWhere: Prisma.PmcAccessRequestWhereInput = {
    ...(active !== undefined ? { id: { in: [] } } : {}),
    rejectedAt:
      status === "pending"
        ? null
        : status === "rejected"
          ? { not: null }
          : undefined,
    ...(q
      ? {
          OR: [
            { email: search },
            { name: search },
            { companyName: search },
            { mobile: search },
            { pan: search },
            { gstin: search },
            { registrationNo: search },
          ],
        }
      : {}),
  };
  const take = exportAll ? undefined : page * limit;
  const orderBy = [{ createdAt: "desc" as const }, { id: "asc" as const }];
  const [users, requests, userCount, requestCount] = await db.$transaction(
    [
      db.pmcUser.findMany({
        where: usersWhere,
        select: columns,
        take,
        orderBy,
      }),
      db.pmcAccessRequest.findMany({ where: requestsWhere, take, orderBy }),
      db.pmcUser.count({ where: usersWhere }),
      db.pmcAccessRequest.count({ where: requestsWhere }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  const rows = [...users.map(present), ...requests.map(application)].sort(
    (a, b) =>
      b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id),
  );
  return {
    rows: exportAll ? rows : rows.slice((page - 1) * limit, page * limit),
    total: userCount + requestCount,
    page,
    limit,
  };
}

async function credentials() {
  const password = modern() ? "" : randomBytes(15).toString("base64url");
  const token = randomBytes(32).toString("hex");
  return {
    password,
    token,
    passwordHash: modern() ? "!" : await bcrypt.hash(password, 12),
    invite: {
      tokenHash: hash(token),
      expiresAt: new Date(Date.now() + 86400000),
      sentAt: null,
    },
  };
}
type Credentials = Awaited<ReturnType<typeof credentials>>;
async function deliver(user: Owner, creds: Credentials) {
  const delivery = await sendAccess(user, creds.password, creds.token);
  if (delivery === "sent")
    await db.pmcLoginInvite.updateMany({
      where: { userId: user.id, tokenHash: creds.invite.tokenHash },
      data: { sentAt: new Date() },
    });
  return { user: await account(user.id), delivery };
}
export async function provision(input: unknown, id?: string) {
  const data = id ? undefined : validate(fields.parse(input));
  if (data) await checkContact(data);
  const creds = await credentials();
  const result = await write(async (tx) => {
    let details = data;
    if (id) {
      const row = await tx.pmcAccessRequest.findUnique({ where: { id } });
      if (!row || row.rejectedAt) throw stale();
      const claimed = await tx.pmcAccessRequest.deleteMany({
        where: { id, rejectedAt: null, updatedAt: row.updatedAt },
      });
      if (!claimed.count) throw stale();
      details = validate(storedFields.parse(row));
    }
    if (!details) throw stale();
    const email = details.email;
    if (
      (await tx.pmcUser.count({ where: { email } })) ||
      (!id && (await tx.pmcAccessRequest.count({ where: { email } })))
    )
      throw conflict();
    const workspaceId = randomUUID();
    await tx.pmcWorkspace.create({
      data: {
        id: workspaceId,
        firm: { create: { details: json(firm(details)) } },
      },
    });
    const u = await tx.pmcUser.create({
      data: {
        id,
        workspaceId,
        username: await usernameFor(tx, details.companyName),
        name: details.name,
        email,
        passwordHash: creds.passwordHash,
        role: "pmc",
        loginInvite: { create: creds.invite },
      },
      select: columns,
    });
    await seedCatalogue(workspaceId, tx);
    return u;
  });
  return deliver(result, creds);
}

export async function reject(id: string, input: unknown) {
  const { reason } = z
    .strictObject({ reason: z.string().trim().max(1000).optional() })
    .parse(input ?? {});
  const result = await db.pmcAccessRequest.updateMany({
    where: { id, rejectedAt: null },
    data: { rejectedAt: new Date(), reason },
  });
  if (!result.count) throw stale();
  return account(id);
}
async function revoke(tx: Tx, userId: string) {
  await tx.pmcSession.deleteMany({ where: { userId } });
  await tx.pmcReset.deleteMany({ where: { userId } });
  await tx.pmcLoginInvite.updateMany({
    where: { userId },
    data: { tokenHash: null, expiresAt: new Date() },
  });
}
export async function deactivate(id: string) {
  await write(async (tx) => {
    const user = await tx.pmcUser.findFirstOrThrow({ where: { ...owner, id } });
    if (user.active)
      await tx.pmcUser.update({ where: { id }, data: { active: false } });
    await revoke(tx, id);
  });
  return account(id);
}
export async function renew(id: string, reactivate: boolean) {
  const creds = await credentials();
  const u = await write(async (tx) => {
    const user = await tx.pmcUser.findFirstOrThrow({
      where: { ...owner, id },
      select: columns,
    });
    if (user.active === reactivate || (!reactivate && !user.loginInvite))
      throw stale();
    await revoke(tx, id);
    return tx.pmcUser.update({
      where: { id, updatedAt: user.updatedAt },
      data: {
        active: true,
        passwordHash: creds.passwordHash,
        loginInvite: { upsert: { create: creds.invite, update: creds.invite } },
      },
      select: columns,
    });
  });
  return deliver(u, creds);
}
export async function update(id: string, input: unknown) {
  const patch = fields
    .partial()
    .refine((v) => Object.keys(v).length > 0, "Provide at least one field.")
    .parse(input);
  if (patch.email || patch.gstin) await checkContact(patch);
  const creds = patch.email ? await credentials() : undefined;
  const result = await write(async (tx) => {
    const pending = await tx.pmcAccessRequest.findUnique({ where: { id } });
    if (patch.email) {
      const email = patch.email;
      if (
        (await tx.pmcAccessRequest.count({
          where: { id: { not: id }, email },
        })) ||
        (await tx.pmcUser.count({ where: { id: { not: id }, email } }))
      )
        throw conflict();
    }
    if (pending) {
      if (pending.rejectedAt) throw stale();
      const details = validate(storedFields.parse({ ...pending, ...patch }));
      await tx.pmcAccessRequest.update({
        where: { id, rejectedAt: null },
        data: details,
      });
      return null;
    }
    const u = await tx.pmcUser.findFirstOrThrow({
      where: { id, ...owner },
      select: columns,
    });
    const rotate = !!patch.email && patch.email !== u.email;
    if (rotate && !u.active) throw stale();
    lockName(present(u).companyName, patch.companyName);
    const next = validate({ ...present(u), ...patch });
    const profile = (u.workspace.firm?.details ?? {}) as Record<
      string,
      unknown
    >;
    const changes = { ...firm(next), ...profile };
    for (const [k, v] of Object.entries(patch)) {
      const field =
        k === "name" ? "contactPerson" : k === "companyName" ? "name" : k;
      if (field === "email" && profile.email && profile.email !== u.email)
        continue;
      Object.assign(changes, { [field]: v });
    }
    await tx.pmcFirm.upsert({
      where: { workspaceId: u.workspaceId },
      create: { workspaceId: u.workspaceId, details: json(changes) },
      update: { details: json(changes) },
    });
    if (rotate) {
      await tx.$queryRaw`SELECT id FROM "PmcUser" WHERE id=${id} FOR UPDATE`;
      await revoke(tx, id);
    }
    const saved = await tx.pmcUser.update({
      where: { id, updatedAt: u.updatedAt },
      data: {
        name: next.name,
        email: next.email,
        ...(creds && rotate
          ? {
              passwordHash: creds.passwordHash,
              loginInvite: {
                upsert: { create: creds.invite, update: creds.invite },
              },
            }
          : {}),
      },
      select: columns,
    });
    return rotate ? saved : null;
  });
  return result && creds
    ? deliver(result, creds)
    : { user: await account(id), delivery: "unchanged" };
}
