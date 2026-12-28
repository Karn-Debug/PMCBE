import type { Request, Response } from "express";
import { modern, usernameInput } from "../services/company-login.js";
import { sendCode } from "../services/account-mail.js";
import { mailReady } from "../services/workspace-mail.js";
import { randomBytes, randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
import { hash } from "../utils/crypto.js";

function localResetCode() {
  const otp = process.env.PMC_LOCAL_RESET_OTP;
  const local = (host: string) =>
    ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
  if (
    process.env.NODE_ENV !== "development" ||
    !local(process.env.HOST || "") ||
    !local(new URL(process.env.DATABASE_URL!).hostname) ||
    !otp ||
    !/^\d{6}$/.test(otp)
  )
    throw new HttpError(
      503,
      "Password recovery is unavailable in this environment.",
    );
  return otp;
}
export async function beginReset(req: Request, res: Response) {
  const deliver = mailReady();
  const code = deliver ? String(randomInt(100000, 1000000)) : localResetCode();
  const username = usernameInput(req.body);
  const email =
    username || modern()
      ? null
      : z.email().toLowerCase().parse(req.body?.email);
  const challenge = randomBytes(32).toString("hex");
  const issued = await db.$transaction(async (tx) => {
    // Serialize issuance with email changes and deactivation so a code sent
    // to the old mailbox cannot reset the new owner's credentials.
    const [user] = await tx.$queryRaw<
      { id: string; email: string }[]
    >`SELECT id,email FROM "PmcUser" u WHERE active AND
      ((username=${username} AND NOT EXISTS (SELECT 1 FROM "PmcEmployee" WHERE "userId"=u.id)) OR email=${email}) FOR UPDATE`;
    if (!user) return false;
    const data = {
      tokenHash: hash(challenge) + "." + hash(challenge + ":" + code),
      expiresAt: new Date(Date.now() + 10 * 60_000),
      attempts: 0,
    };
    await tx.pmcReset.upsert({
      where: { userId: user.id },
      create: { userId: user.id, ...data },
      update: data,
    });
    return user.email;
  });
  if (issued && deliver) {
    try {
      await sendCode(issued, code);
    } catch {
      await db.pmcReset.deleteMany({
        where: { tokenHash: { startsWith: hash(challenge) + "." } },
      });
      console.error("Unable to deliver PMC password reset code.");
    }
  }
  res.json({ challenge });
}
export async function finishReset(req: Request, res: Response) {
  const { challenge, code, password } = z
    .object({
      challenge: z.string().regex(/^[a-f0-9]{64}$/),
      code: z.string().regex(/^\d{6}$/),
      password: z
        .string()
        .min(10)
        .max(72)
        .refine(
          (p) => Buffer.byteLength(p) <= 72,
          "Use at most 72 UTF-8 bytes.",
        ),
    })
    .parse(req.body);
  const tokenHash = hash(challenge) + "." + hash(challenge + ":" + code);
  const where = {
    tokenHash,
    expiresAt: { gt: new Date() },
    attempts: { lt: 5 },
    user: { active: true, ...(modern() ? { employee: null } : {}) },
  };
  if (!(await db.pmcReset.findFirst({ where }))) {
    await db.pmcReset.updateMany({
      where: { ...where, tokenHash: { startsWith: hash(challenge) + "." } },
      data: { attempts: { increment: 1 } },
    });
  } else {
    const passwordHash = await bcrypt.hash(password, 12);
    const changed = await db.$transaction(async (tx) => {
      const entry = await tx.pmcReset.findFirst({ where });
      if (!entry || !(await tx.pmcReset.deleteMany({ where })).count)
        return false;
      await tx.pmcUser.update({
        where: { id: entry.userId },
        data: { passwordHash },
      });
      await tx.pmcLoginInvite.deleteMany({ where: { userId: entry.userId } });
      await tx.pmcSession.deleteMany({ where: { userId: entry.userId } });
      return true;
    });
    if (changed) {
      res.sendStatus(204);
      return;
    }
  }
  throw new HttpError(
    400,
    "The code is incorrect or expired. Try again or request a new code.",
  );
}
