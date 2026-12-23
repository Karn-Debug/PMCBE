import type { Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { db } from "../config/database.js";
import { cookieOptions } from "../config/http.js";
import { hash } from "../utils/crypto.js";
import { HttpError } from "../utils/http-error.js";

// Keep previously issued sessions usable through the original API during rollout.
function sessionCookie(req: Request) {
  const legacy = req.baseUrl === "/api/atelier";
  return {
    cookie: legacy ? "atelier_session" : "pmc_session",
    options: { ...cookieOptions, path: legacy ? "/api/atelier" : "/api/pmc" },
  };
}
import { access } from "../middleware/workspace-access.js";
const publicFields = {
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
const invalid = () => new HttpError(401, "Email or password is incorrect.");
export async function login(req: Request, res: Response) {
  const { email, password } = credentials.parse(req.body);
  const user = await db.pmcUser.findUnique({
    where: { email },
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
  const { email, token } = z
    .object({
      email: credentials.shape.email,
      token: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .parse(req.body);
  const user = await db.pmcUser.findUnique({ where: { email } });
  if (!user?.active) throw expired();
  await signIn(req, res, user, hash(token));
}
const expired = () =>
  new HttpError(
    401,
    "This link is invalid or expired. Use Forgot password to set a new password.",
  );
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
  },
  inviteHash?: string,
) {
  const { cookie, options } = sessionCookie(req);
  const token = randomBytes(32).toString("hex");
  const permissions = await access(user.id);
  await db.$transaction(async (tx) => {
    // A concurrent reset or deactivation must invalidate the pending sign-in.
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM "PmcUser" WHERE id=${user.id} AND active=true AND "passwordHash"=${user.passwordHash} AND email=${user.email} FOR UPDATE`;
    if (!rows.length) throw invalid();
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
  res
    .cookie(cookie, token, options)
    .json({
      ...permissions,
      role: user.role,
      id: user.id,
      name: user.name,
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
  const session = await db.pmcSession.findFirst({
    where: {
      id: hash(token),
      expiresAt: { gt: new Date() },
      user: { active: true },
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
  if (req.cookies[cookie])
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
