import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Request, Response } from "express";
import { db } from "../config/database.js";
import { hash } from "../utils/crypto.js";
import { HttpError } from "../utils/http-error.js";
import { Prisma } from "../generated/prisma/client.js";
import { employeeMobile } from "../services/profile-validation.js";
import { sessionCookie } from "./pmc-auth.controller.js";
import { type Actor, type Tx } from "../services/workspace.js";

const failure = () =>
  new HttpError(401, "The mobile number or OTP is incorrect.");

const unavailable = () =>
  new HttpError(
    503,
    "Employee sign-in is unavailable. Contact your PMC administrator.",
  );

const live = {
  active: true,
  deleted: { equals: Prisma.DbNull },
};

const nonce = () => randomBytes(32).toString("hex");

// Local development challenges are isolated to the issuing process.
const localScope = nonce();

function fixedCode(req: Request) {
  const isLocalEnvironment = ["development", "test"].includes(
    process.env.NODE_ENV ?? "",
  );

  const isLocalHost = ["localhost", "127.0.0.1", "::1"].includes(
    process.env.HOST || "127.0.0.1",
  );

  if (
    !isLocalEnvironment ||
    process.env.VERCEL ||
    process.env.RENDER ||
    !isLocalHost
  ) {
    return undefined;
  }

  const code = process.env.EMPLOYEE_DEFAULT_OTP?.trim() ?? "2121";
  if (!code) return;
  const origin = req.get("origin");
  if (
    !/^\d{4}$/.test(code) ||
    !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
      req.socket.remoteAddress ?? "",
    ) ||
    (origin &&
      !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin))
  )
    throw unavailable();

  return code;
}

export function employeeLoginId(req: Request, value: string) {
  return fixedCode(req) ? "dev_" + hash(localScope + value) : hash(value);
}

export async function sendOtp(req: Request, res: Response) {
  const mobile = employeeMobile.parse(req.body?.mobile);

  const challenge = nonce();
  const fixed = fixedCode(req);

  const otp = fixed || String(randomInt(1000, 10000));

  const key = process.env.BREVO_API_KEY?.trim();
  const sender = process.env.BREVO_SMS_SENDER?.trim();
  if (!fixed && (!key || !sender)) throw unavailable();

  const id = employeeLoginId(req, challenge);

  const registered = await db.$transaction(async (tx) => {
    await tx.pmcEmployeeLogin.deleteMany({
      where: {
        OR: [
          { expiresAt: { lte: new Date() } },
          {
            mobile,
            codeHash: { not: null },
            id: fixed
              ? { startsWith: "dev_" }
              : { not: { startsWith: "dev_" } },
          },
        ],
      },
    });

    const employees = await tx.pmcEmployee.findMany({
      where: {
        mobile,
        ...live,
      },
      select: {
        id: true,
      },
    });

    if (!employees.length) return false;

    await tx.pmcEmployeeLogin.create({
      data: {
        id,
        mobile,
        employeeIds: employees.map((employee) => employee.id),
        codeHash: hash(challenge + ":" + otp),
        expiresAt: new Date(Date.now() + 600000),
      },
    });

    return true;
  });

  if (registered && !fixed) {
    const sent = await fetch("https://api.brevo.com/v3/transactionalSMS/send", {
      method: "POST",
      headers: {
        "api-key": key!,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        sender,
        recipient: "91" + mobile,
        type: "transactional",
        content:
          "Your Stallion PMC login code is " + otp + ". Valid for 10 minutes.",
      }),
    }).then(
      (response) => response.ok,
      () => false,
    );

    if (!sent) {
      await db.pmcEmployeeLogin.deleteMany({
        where: { id },
      });

      console.error("Employee OTP delivery failed");

      throw unavailable();
    }
  }

  res.json({
    challenge,
    ...(fixed && { local: true }),
  });
}

async function memberships(
  tx: Tx,
  mobile: string,
  ids: string[],
): Promise<Actor[]> {
  const employees = await tx.pmcEmployee.findMany({
    where: {
      ...live,
      mobile,
      id: { in: ids },
    },
    include: {
      workspace: {
        select: {
          firm: {
            select: {
              details: true,
            },
          },
        },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  return employees.map((employee) => ({
    id: employee.userId!,
    employeeId: employee.id,
    name: employee.name,
    role: "pmc",
    workspaceId: employee.workspaceId,
    companyName:
      (employee.workspace.firm?.details as { name?: string })?.name || "PMC",
    societyIds: employee.societyIds,
    allSocieties: employee.allSocieties,
    modules: employee.modules.includes("societies")
      ? employee.modules
      : employee.modules.filter((key) => !key.startsWith("society/")),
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

  const { challenge, otp } = parsed.data;

  const id = employeeLoginId(req, challenge);
  const token = "emp_" + nonce();

  const { cookie, options } = sessionCookie(req);

  const actors = await db.$transaction(async (tx) => {
    const [attempt] = await tx.pmcEmployeeLogin.updateManyAndReturn({
      where: {
        id,
        codeHash: { not: null },
        attempts: { lt: 5 },
        expiresAt: { gt: new Date() },
      },
      data: {
        attempts: { increment: 1 },
      },
    });

    if (!attempt) return [];

    const isValidOtp = attempt.codeHash === hash(challenge + ":" + otp);

    if (!isValidOtp) return [];

    await tx.pmcEmployeeLogin.delete({
      where: { id },
    });

    const people = await memberships(tx, attempt.mobile, attempt.employeeIds);

    if (!people.length) return [];

    // Ensure every employee has a local user ID.
    for (const person of people) {
      if (!person.id) {
        const uid = randomUUID();

        await tx.pmcUser.create({
          data: {
            id: uid,
            workspaceId: person.workspaceId,
            email: uid + "@employee.invalid",
            name: person.name,
            passwordHash: "!",
          },
        });

        const updated = await tx.pmcEmployee.updateMany({
          where: {
            id: person.employeeId!,
            userId: null,
          },
          data: {
            userId: uid,
          },
        });

        if (!updated.count) throw failure();

        person.id = uid;
      }
    }

    // Create authenticated employee session.
    await tx.pmcEmployeeLogin.create({
      data: {
        id: employeeLoginId(req, token),
        mobile: attempt.mobile,
        employeeIds: people.map((person) => person.employeeId!),
        expiresAt: new Date(Date.now() + options.maxAge),
      },
    });

    return people;
  });

  if (!actors.length) throw failure();

  res.cookie(cookie, token, options).json(employeeReply(actors));
}

export async function employeeSession(req: Request, token: string) {
  const session = await db.pmcEmployeeLogin.findFirst({
    where: {
      id: employeeLoginId(req, token),
      codeHash: null,
      expiresAt: { gt: new Date() },
    },
  });

  return session ? memberships(db, session.mobile, session.employeeIds) : [];
}
