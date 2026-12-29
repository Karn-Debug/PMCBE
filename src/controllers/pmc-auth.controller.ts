import type { Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { db } from "../config/database.js";
import { cookieOptions } from "../config/http.js";
import { hash } from "../utils/crypto.js";
import { HttpError } from "../utils/http-error.js";

// Keep previously issued sessions usable through the original API during rollout.
export function sessionCookie(req: Request) {
  const legacy = req.baseUrl === "/api/atelier";
  return {
    cookie: legacy ? "atelier_session" : "pmc_session",
    options: { ...cookieOptions, path: legacy ? "/api/atelier" : "/api/pmc" },
  };
}
import { modern, usernameInput } from "../services/company-login.js";
import {
  employeeLoginId,
  employeeSession,
} from "./employee-login.controller.js";
import { access } from "../middleware/workspace-access.js";
const publicFields = {
  username: true,
  role: true,
  id: true,
  email: true,
  name: true,
  workspaceId: true,
} as const;
const credentials = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(128),
});
const invalid = () =>
  new HttpError(
    401,
    modern()
      ? "Username or password is incorrect."
      : "Email or password is incorrect.",
  );
export async function login(req: Request, res: Response) {
  const username = usernameInput(req.body);
  if (!username && modern()) throw invalid();
  const password = credentials.shape.password.parse(req.body?.password);
  const user = await db.pmcUser.findUnique({
    where: username
      ? { username, employee: null }
      : {
          email: credentials.shape.email.parse(req.body?.email),
          employee: null,
        },
    include: { loginInvite: true },
  });
  if (
    !user?.active ||
    (user.loginInvite && user.loginInvite.expiresAt <= new Date()) ||
    !(await bcrypt.compare(password, user.passwordHash))
  )
    throw invalid();
  await signIn(req, res, user);
}
export async function invitationLogin(req: Request, res: Response) {
  if (modern()) throw expired();
  const { email, token } = z
    .object({
      email: credentials.shape.email,
      token: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .parse(req.body);
  const user = await db.pmcUser.findUnique({
    where: { email, employee: null },
  });
  if (!user?.active) throw expired();
  await signIn(req, res, user, hash(token));
}
const expired = () =>
  new HttpError(
    401,
    "This link is invalid or expired. Use Forgot password to set a new password.",
  );
const inviteInput = z.object({
  email: credentials.shape.email,
  token: z.string().regex(/^[a-f0-9]{64}$/),
});
async function lookupInvite(input: unknown) {
  const parsed = inviteInput.safeParse(input);
  if (!parsed.success) throw expired();
  const { email, token } = parsed.data;
  const user = await db.pmcUser.findFirst({
    where: {
      email,
      active: true,
      employee: null,
      username: { not: null },
      loginInvite: { tokenHash: hash(token), expiresAt: { gt: new Date() } },
    },
  });
  if (!user) throw expired();
  return { user, inviteHash: hash(token) };
}
export async function invitation(req: Request, res: Response) {
  const { user } = await lookupInvite(req.body);
  res.json({ name: user.name, username: user.username });
}
export async function setPassword(req: Request, res: Response) {
  const { user, inviteHash } = await lookupInvite(req.body);
  const password = z
    .string()
    .min(10)
    .refine((p) => Buffer.byteLength(p) <= 72, "Use at most 72 UTF-8 bytes.")
    .parse(req.body.password);
  await signIn(req, res, user, inviteHash, await bcrypt.hash(password, 12));
}
async function signIn(
  req: Request,
  res: Response,
  user: {
    id: string;
    email: string;
    name: string;
    role: string;
    workspaceId: string;
    passwordHash: string;
    username: string | null;
  },
  inviteHash?: string,
  newPasswordHash?: string,
) {
  const { cookie, options } = sessionCookie(req);
  const token = randomBytes(32).toString("hex");
  const permissions = await access(user.id);
  await db.$transaction(async (tx) => {
    // A concurrent reset or deactivation must invalidate the pending sign-in.
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM "PmcUser" WHERE id=${user.id} AND active=true AND "passwordHash"=${user.passwordHash} AND email=${user.email} FOR UPDATE`;
    if (!rows.length) throw inviteHash ? expired() : invalid();
    if (inviteHash) {
      const claimed = await tx.pmcLoginInvite.updateMany({
        where: {
          userId: user.id,
          tokenHash: inviteHash,
          expiresAt: { gt: new Date() },
        },
        data: { tokenHash: null },
      });
      if (!claimed.count) throw expired();
      if (newPasswordHash) {
        await tx.pmcUser.update({
          where: { id: user.id },
          data: { passwordHash: newPasswordHash },
        });
        await tx.pmcLoginInvite.delete({ where: { userId: user.id } });
        await tx.pmcReset.deleteMany({ where: { userId: user.id } });
        await tx.pmcSession.deleteMany({ where: { userId: user.id } });
      }
    }
    await tx.pmcSession.deleteMany({
      where: {
        OR: [
          { expiresAt: { lte: new Date() } },
          { id: hash(req.cookies[cookie] || "") },
        ],
      },
    });
    await tx.pmcSession.create({
      data: {
        id: hash(token),
        userId: user.id,
        expiresAt: new Date(Date.now() + options.maxAge),
      },
    });
  });
  res.cookie(cookie, token, options).json({
    ...permissions,
    role: user.role,
    id: user.id,
    name: user.name,
    username: user.username,
    email: user.email,
    workspaceId: user.workspaceId,
  });
}
export async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const { cookie } = sessionCookie(req);
  const token = req.cookies[cookie];
  if (typeof token !== "string")
    throw new HttpError(401, "Sign in to continue.");
  if (token.startsWith("emp_")) {
    const actors = await employeeSession(req, token);
    if (!actors.length)
      throw new HttpError(401, "Your session has expired. Sign in again.");
    res.locals.companies = actors;
    res.locals.pmc = actors[0];
    return next();
  }
  const session = await db.pmcSession.findFirst({
    where: {
      id: hash(token),
      expiresAt: { gt: new Date() },
      user: { active: true, employee: null },
    },
    select: { user: { select: publicFields } },
  });
  if (!session)
    throw new HttpError(401, "Your session has expired. Sign in again.");
  res.locals.pmc = session.user;
  next();
}
export async function logout(req: Request, res: Response) {
  const { cookie, options } = sessionCookie(req);
  if (req.cookies[cookie]?.startsWith("emp_"))
    await db.pmcEmployeeLogin.deleteMany({
      where: { id: employeeLoginId(req, req.cookies[cookie]) },
    });
  else if (req.cookies[cookie])
    await db.pmcSession.deleteMany({
      where: { id: hash(req.cookies[cookie]) },
    });
  res
    .clearCookie(cookie, {
      path: options.path,
      secure: options.secure,
      httpOnly: true,
      sameSite: options.sameSite,
    })
    .sendStatus(204);
}
