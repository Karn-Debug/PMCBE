import { setTimeout as delay } from "node:timers/promises";
import { Prisma } from "../generated/prisma/client.js";
import { HttpError } from "../utils/http-error.js";
import { write, type Tx } from "./workspace.js";

type Contact = { email?: string; mobile?: string };
type Current = { requestId?: string; workspaceId?: string; userId?: string };

// All contact writers use a serializable transaction. Retry a race so the loser
// can report the actual field claimed by the winning transaction.
export async function contactWrite<T>(operation: (tx: Tx) => Promise<T>) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await write(operation);
    } catch (error) {
      // At COMMIT the PostgreSQL adapter may report SQLSTATE 40001
      // directly as a DriverAdapterError instead of Prisma's P2034.
      const retryable =
        error instanceof Prisma.PrismaClientKnownRequestError
          ? ["P2034", "P2002"].includes(error.code)
          : error instanceof Error &&
            error.name === "DriverAdapterError" &&
            (error.cause as { kind?: string } | undefined)?.kind ===
              "TransactionWriteConflict";
      if (!retryable) throw error;
      if (attempt >= 5)
        throw new HttpError(
          409,
          "The account changed during this request. Please try again.",
        );
      // A competing write may still be committing. Give it time before
      // opening a fresh serializable snapshot for the field checks.
      await delay(25 * 2 ** attempt + Math.floor(Math.random() * 20));
    }
  }
}

// Check both the login and company contact. A firm can have a different primary
// email from its admin. Employee mobile numbers belong to a separate namespace.
export async function requireAvailableContacts(
  tx: Tx,
  contact: Contact,
  current: Current = {},
) {
  const email = contact.email?.trim().toLowerCase() || null;
  const mobile = contact.mobile?.trim() || null;
  if (!email && !mobile) return;
  const [taken] = await tx.$queryRaw<
    { email: boolean | null; mobile: boolean | null }[]
  >`
    WITH contacts AS (
      SELECT lower(btrim(email)) AS email, btrim(mobile) AS mobile
      FROM "PmcAccessRequest"
      WHERE id IS DISTINCT FROM ${current.requestId ?? null}::text
      UNION ALL
      SELECT lower(btrim(email)), NULL::text
      FROM "PmcUser"
      WHERE id IS DISTINCT FROM ${current.userId ?? null}::text
      UNION ALL
      SELECT lower(btrim(details->>'email')), btrim(details->>'mobile')
      FROM "PmcFirm"
      WHERE "workspaceId" IS DISTINCT FROM ${current.workspaceId ?? null}::text
    )
    SELECT bool_or(email = ${email}::text) AS email, bool_or(mobile = ${mobile}::text) AS mobile
    FROM contacts`;
  const fields: Contact = {};
  if (taken.email)
    fields.email =
      "This email address is already in use. Enter a different email address.";
  if (taken.mobile)
    fields.mobile =
      "This mobile number is already in use. Enter a different mobile number.";
  if (taken.email || taken.mobile)
    throw new HttpError(409, Object.values(fields).join(" "), fields);
}
