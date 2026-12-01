import { db } from "../src/config/database.js";
import { seedCatalogue } from "../src/services/permission-catalog.service.js";
import { setupPermissions } from "../src/services/permission-register.service.js";
try {
  const workspaces = await db.atelierWorkspace.findMany({
    select: { id: true, societies: { select: { number: true } } },
  });
  let societies = 0;
  for (const workspace of workspaces) {
    await seedCatalogue(workspace.id);
    for (const society of workspace.societies) {
      await setupPermissions(society.number);
      societies++;
    }
  }
  console.log(
    "Permission catalogues seeded for",
    workspaces.length,
    "workspaces and hierarchy set up for",
    societies,
    "societies.",
  );
} finally {
  await db.$disconnect();
}
