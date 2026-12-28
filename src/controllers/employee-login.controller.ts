import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Request, Response } from "express";
import { db } from "../config/database.js";
import { hash } from "../utils/crypto.js";
import { HttpError } from "../utils/http-error.js";
import { Prisma } from "../generated/prisma/client.js";
import { sessionCookie } from "./pmc-auth.controller.js";
import { type Actor, type Tx } from "../services/workspace.js";

const failure = () =>
  new HttpError(401, "The mobile number or OTP is incorrect.");
const unavailable = () =>
  new HttpError(
    503,
    "Employee sign-in is unavailable. Contact your PMC administrator.",
  );
const live = { active: true, deleted: { equals: Prisma.DbNull } };
const nonce = () => randomBytes(32).toString("hex");
function fixedCode() {
  const code = process.env.EMPLOYEE_DEFAULT_OTP?.trim();
  if (!code) return;
  if (
    !/^\d{4}$/.test(code) ||
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL ||
    !["localhost", "127.0.0.1", "[::1]"].includes(
      new URL(process.env.DATABASE_URL!).hostname,
    )
  )
    throw unavailable();
  return code;
}
export async function sendOtp(req: Request, res: Response) {
  const mobile = z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/)
    .parse(req.body?.mobile);
  const challenge = nonce(),
    fixed = fixedCode(),
    otp = fixed || String(randomInt(1000, 10000));
  const key = process.env.BREVO_API_KEY,
    sender = process.env.BREVO_SMS_SENDER;
  if (!fixed && (!key || !sender)) throw unavailable();
  const id = hash(challenge);
  const registered = await db.$transaction(async (tx) => {
    await tx.pmcEmployeeLogin.deleteMany({
      where: {
        OR: [
          { expiresAt: { lte: new Date() } },
          { mobile, codeHash: { not: null } },
        ],
      },
    });
    const list = await tx.pmcEmployee.findMany({
      where: { mobile, ...live },
      select: { id: true },
    });
    if (!list.length) return false;
    await tx.pmcEmployeeLogin.create({
      data: {
        id,
        mobile,
        employeeIds: list.map((e) => e.id),
        codeHash: hash(challenge + ":" + otp),
        expiresAt: new Date(Date.now() + 600000),
      },
    });
    return true;
  });
  if (!fixed && registered) {
    const sent = await fetch("https://api.brevo.com/v3/transactionalSMS/send", {
      method: "POST",
      headers: { "api-key": key!, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        sender,
        recipient: "91" + mobile,
        type: "transactional",
        content:
          "Your Stallion PMC login code is " + otp + ". Valid for 10 minutes.",
      }),
    }).then(
      (r) => r.ok,
      () => false,
    );
    if (!sent) {
      await db.pmcEmployeeLogin.deleteMany({ where: { id } });
      console.error("Employee OTP delivery failed");
    }
  }
  res.json({ challenge });
}
async function memberships(
  tx: Tx,
  mobile: string,
  ids: string[],
): Promise<Actor[]> {
  const employees = await tx.pmcEmployee.findMany({
    where: { ...live, mobile, id: { in: ids } },
    include: { workspace: { select: { firm: { select: { details: true } } } } },
    orderBy: { workspaceId: "asc" },
  });
  return employees.map((e) => ({
    id: e.userId!,
    employeeId: e.id,
    name: e.name,
    role: "pmc",
    workspaceId: e.workspaceId,
    companyName:
      (e.workspace.firm?.details as { name?: string })?.name || "PMC",
    societyIds: e.societyIds,
    allSocieties: e.allSocieties,
    modules: e.modules,
  }));
}
export function employeeReply(actors: Actor[]) {
  return {
    id: actors[0].employeeId,
    name: actors[0].name,
    role: "pmc",
    companies: actors.map(
      ({
        workspaceId,
        companyName,
        employeeId,
        modules,
        allSocieties,
        societyIds,
      }) => ({
        workspaceId,
        companyName,
        employeeId,
        modules,
        allSocieties,
        societyIds,
      }),
    ),
  };
}
export async function verifyOtp(req: Request, res: Response) {
  const parsed = z
    .object({
      challenge: z.string().regex(/^[a-f0-9]{64}$/),
      otp: z.string().regex(/^\d{4}$/),
    })
    .safeParse(req.body);
  if (!parsed.success) throw failure();
  const { challenge, otp } = parsed.data,
    id = hash(challenge),
    token = "emp_" + nonce();
  const { cookie, options } = sessionCookie(req);
  const actors = await db.$transaction(async (tx) => {
    const [attempt] = await tx.pmcEmployeeLogin.updateManyAndReturn({
      where: {
        id,
        codeHash: { not: null },
        attempts: { lt: 5 },
        expiresAt: { gt: new Date() },
      },
      data: { attempts: { increment: 1 } },
    });
    if (!attempt || attempt.codeHash !== hash(challenge + ":" + otp)) return [];
    await tx.pmcEmployeeLogin.delete({ where: { id } });
    const people = await memberships(tx, attempt.mobile, attempt.employeeIds);
    if (!people.length) return [];
    // A local user id is needed for foreign keys on revisions and notifications.
    for (const p of people)
      if (!p.id) {
        const uid = randomUUID();
        await tx.pmcUser.create({
          data: {
            id: uid,
            workspaceId: p.workspaceId,
            email: uid + "@employee.invalid",
            name: p.name,
            passwordHash: "!",
          },
        });
        if (
          !(
            await tx.pmcEmployee.updateMany({
              where: { id: p.employeeId!, userId: null },
              data: { userId: uid },
            })
          ).count
        )
          throw failure();
        p.id = uid;
      }
    await tx.pmcEmployeeLogin.create({
      data: {
        id: hash(token),
        mobile: attempt.mobile,
        employeeIds: people.map((p) => p.employeeId!),
        expiresAt: new Date(Date.now() + options.maxAge),
      },
    });
    return people;
  });
  if (!actors.length) throw failure();
  res.cookie(cookie, token, options).json(employeeReply(actors));
}
export async function employeeSession(token: string) {
  const session = await db.pmcEmployeeLogin.findFirst({
    where: { id: hash(token), codeHash: null, expiresAt: { gt: new Date() } },
  });
  return session ? memberships(db, session.mobile, session.employeeIds) : [];
}
