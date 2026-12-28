import test from "node:test";
import assert from "node:assert/strict";
import { Resolver } from "node:dns/promises";
import { checkContact } from "../src/services/profile-validation.js";

test("GST state, registration digit and PAN must agree", async () => {
  const pan = "ABCDE1234F";
  for (const gstin of ["39" + pan + "1ZA", "27" + pan + "0ZA"])
    await assert.rejects(checkContact({ gstin, pan }), /Enter a valid GST No/);
  await assert.rejects(
    checkContact({ gstin: "27" + pan + "1ZA", pan: "ABCDE1234G" }),
    /must match the PAN/,
  );
  await checkContact({ gstin: "27" + pan + "1ZA", pan });
});
test("Reject non-mail domains but tolerate DNS outages and address record fallback", async (t) => {
  t.mock.method(Resolver.prototype, "resolveMx", async (host: string) => {
    if (host === "outage.com")
      throw Object.assign(new Error(), { code: "ETIMEOUT" });
    if (host === "nomail.com") return [{ exchange: "." }];
    return [];
  });
  t.mock.method(Resolver.prototype, "resolve4", async (host: string) =>
    host === "address.com" ? ["192.0.2.1"] : [],
  );
  t.mock.method(Resolver.prototype, "resolve6", async () => []);
  for (const email of ["office@nomail.com", "office@none.com"])
    await assert.rejects(checkContact({ email }), /does not receive email/);
  for (const email of ["office@outage.com", "office@address.com"])
    await checkContact({ email });
  await assert.rejects(
    checkContact({
      email: "info@address.com",
      alternateEmail: "info@address.com",
    }),
    /different from the main/,
  );
  await assert.rejects(
    checkContact({ email: "info@address.cpm" }),
    /not a real email ending/,
  );
});
