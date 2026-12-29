import {
  contactWrite,
  requireAvailableContacts,
} from "../src/services/pmc-contact-uniqueness.js";
import { usernameFor } from "../src/services/company-login.js";
import bcrypt from "bcryptjs";
import { PmcAccountRole } from "../src/generated/prisma/enums.js";
import { z } from "zod";
import fs from "node:fs";
import { db } from "../src/config/database.js";
import { createSociety } from "../src/services/pmc-society.service.js";
const host = new URL(process.env.DATABASE_URL!).hostname;
if (host !== "127.0.0.1")
  throw new Error("This setup is for local development only.");
const email = (process.env.PMC_EMAIL || process.env.ADMIN_EMAIL)
  ?.trim()
  .toLowerCase();
const role = z.enum(PmcAccountRole).parse(process.env.PMC_ROLE || "pmc");
const password = process.env.PMC_PASSWORD || process.env.ADMIN_PASSWORD;
if (!email || !password || password.length < 8)
  throw new Error(
    "Set PMC_EMAIL and PMC_PASSWORD or the existing local ADMIN credentials.",
  );
try {
  const user = await contactWrite(async (tx) => {
    const existing = await tx.pmcUser.findUnique({ where: { email } });
    if (existing) return existing;
    const workspaceId = "pmc-local";
    await requireAvailableContacts(tx, { email }, { workspaceId });
    await tx.pmcWorkspace.upsert({
      where: { id: workspaceId },
      create: { id: workspaceId },
      update: {},
    });
    return tx.pmcUser.create({
      data: {
        workspaceId,
        role,
        username:
          role === "pmc"
            ? await usernameFor(tx, process.env.PMC_NAME || "PMC Admin")
            : null,
        email,
        passwordHash: await bcrypt.hash(password, 12),
        name: process.env.PMC_NAME || "PMC Admin",
      },
    });
  });
  const workspaceId = user.workspaceId;
  if (
    process.argv.includes("--with-demo-societies") &&
    !(await db.pmcSociety.count({ where: { workspaceId } }))
  ) {
    for (const seed of JSON.parse(
      fs.readFileSync("reference/pmc-demo-societies.json", "utf8"),
    )) {
      const { id, societyReference, lastUpdated, ...data } = seed;
      for (const a of data.projectAssignments)
        if (a.userId === "pmc-admin") a.userId = user.id;
      await createSociety(workspaceId, data);
    }
  }
  console.log("Local portal account ready:", user.username || email);
} finally {
  await db.$disconnect();
}
