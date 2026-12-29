import { Resolver } from "node:dns/promises";
import { z } from "zod";
import { TOP_LEVEL_DOMAINS } from "../data/top-level-domains.js";

// Store the same ten digits for profile edits, uniqueness checks and sign-in.
export const employeeMobile = z
  .string()
  .trim()
  .max(32)
  .transform((value) =>
    value.replace(/[ ()-]/g, "").replace(/^(?:\+?91|0)(?=\d{10}$)/, ""),
  )
  .pipe(z.string().regex(/^[6-9]\d{9}$/, "Enter a 10-digit mobile number."));

async function mailDomain(host: string) {
  const resolver = new Resolver({ timeout: 1500, tries: 1 });
  const timeout = setTimeout(() => resolver.cancel(), 2500);
  try {
    for (const method of ["resolveMx", "resolve4", "resolve6"] as const) {
      try {
        if (method === "resolveMx") {
          const records = await resolver.resolveMx(host);
          if (records.length)
            return records.some((r) => !!r.exchange && r.exchange !== ".");
        } else if ((await resolver[method](host)).length) return true;
      } catch (e) {
        if (
          !["ENOTFOUND", "ENODATA"].includes(
            (e as NodeJS.ErrnoException).code || "",
          )
        )
          return null;
      }
    }
    return false;
  } finally {
    clearTimeout(timeout);
  }
}
export const validGstin = (gstin: string) =>
  /^(0[1-9]|[12]\d|3[0-8]|97|99)[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[A-Z\d]$/.test(
    gstin,
  );
export async function checkContact(
  input: {
    email?: string;
    alternateEmail?: string;
    gstin?: string;
    pan?: string;
  },
  employee = false,
) {
  const issues: z.core.$ZodIssue[] = [];
  function field(key: string, message: string) {
    issues.push({ code: "custom", path: [key], message });
  }
  const { gstin, pan } = input;
  if (gstin && !validGstin(gstin)) field("gstin", "Enter a valid GST No.");
  else if (gstin && pan && gstin.slice(2, 12) !== pan)
    field("gstin", "Characters 3 to 12 of the GSTIN must match the PAN.");
  await Promise.all(
    (["email", "alternateEmail"] as const).map(async (key) => {
      const address = input[key];
      if (!address) return;
      if (key === "alternateEmail" && address === input.email)
        return field(key, "Use an email different from the main one.");
      const host = address.split("@")[1],
        end = host.split(".").at(-1)!;
      const example = employee ? "name@company.in" : "office@company.in";
      if (!TOP_LEVEL_DOMAINS.has(end))
        return field(
          key,
          '".' +
            end +
            '" is not a real email ending. Check the address, like ' +
            example +
            ".",
        );
      if ((await mailDomain(host)) === false)
        field(key, '"' + host + '" does not receive email. Check the address.');
    }),
  );
  if (issues.length) throw new z.ZodError(issues);
}
