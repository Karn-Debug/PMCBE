import { usernameFor } from "../src/services/company-login.js";
import { db } from "../src/config/database.js";
import { notifyUsername } from "../src/services/account-mail.js";

// Dry run by default. Use --send only after coordinating the portal release.
// Pass --id=<admin id> to retry an individual failed delivery.
try {
  const id = process.argv.find((s) => s.startsWith("--id="))?.slice(5);
  // Include accounts created by the previous server during staged rollout.
  const send = process.argv.includes("--send");
  if (send) {
    await db.$transaction(async (tx) => {
      const missing = await tx.pmcUser.findMany({
        where: { id, role: "pmc", employee: null, username: null },
        select: {
          id: true,
          name: true,
          workspace: { select: { firm: { select: { details: true } } } },
        },
      });
      for (const owner of missing) {
        const company =
          (owner.workspace.firm?.details as { name?: string })?.name ||
          owner.name;
        await tx.pmcUser.updateMany({
          where: { id: owner.id, username: null },
          data: { username: await usernameFor(tx, company) },
        });
      }
    });
  }
  const users = await db.pmcUser.findMany({
    where: {
      id,
      role: "pmc",
      employee: null,
      active: true,
    },
    select: { id: true, email: true, username: true },
  });
  console.log("Existing admins eligible for notification", users.length);
  if (send) {
    for (const u of users)
      try {
        if (!u.username) throw new Error("Missing username");
        await notifyUsername(u.email, u.username);
        console.log("Sent", u.id);
      } catch {
        console.error("Delivery failed", u.id);
        process.exitCode = 1;
      }
  } else console.log("Dry run. No emails sent.");
} finally {
  await db.$disconnect();
}
