import { randomInt } from "node:crypto";
import type { Tx } from "./workspace.js";
import { HttpError } from "../utils/http-error.js";

export const usernameInput = (body: { username?: unknown } | undefined) =>
  typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
export const modern = () => process.env.PMC_NEW_SIGN_IN === "1";

export async function usernameFor(tx: Tx, company: string) {
  const base = company.toLowerCase().replace(/[^a-z0-9]/g, "") || "pmc";
  const taken = new Set(
    (
      await tx.pmcUser.findMany({
        where: { username: { startsWith: base } },
        select: { username: true },
      })
    ).map((u) => u.username),
  );
  const start = randomInt(900);
  for (let i = 0; i < 900; i++) {
    const value = base + (100 + ((start + i) % 900));
    if (!taken.has(value)) return value;
  }
  throw new HttpError(409, "No username available for this company.");
}
export function lockName(previous: unknown, next?: string) {
  if (previous && next !== undefined && previous !== next)
    throw new HttpError(409, "The approved company name cannot be changed.");
}
