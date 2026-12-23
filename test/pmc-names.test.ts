import { test } from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/config/database.js";

test("PMC models use physical tables and the original foreign keys", async (t) => {
  if (
    !["localhost", "127.0.0.1"].includes(
      new URL(process.env.DATABASE_URL!).hostname,
    )
  )
    return t.skip("Local QA only");
  t.after(() => db.$disconnect());
  const tables = await db.$queryRaw<{ name: string }[]>`
    SELECT tablename AS name FROM pg_tables
    WHERE schemaname='public' AND (
      tablename LIKE 'Atelier%' OR tablename IN
        ('PmcSession','PmcReset','PmcWorkspace','PmcSociety','PmcUser','PmcRevision')
    ) ORDER BY tablename`;
  assert.deepEqual(
    tables.map((t) => t.name),
    [
      "PmcReset",
      "PmcRevision",
      "PmcSession",
      "PmcSociety",
      "PmcUser",
      "PmcWorkspace",
    ],
  );
  const refs = await db.$queryRaw<{ name: string }[]>`
    SELECT DISTINCT t.relname AS name FROM pg_constraint fk
    JOIN pg_class t ON t.oid=fk.conrelid
    WHERE fk.contype='f' AND fk.convalidated AND fk.confrelid='public."PmcSociety"'::regclass`;
  for (const table of [
    "PmcRevision",
    "PmcTender",
    "PmcPermissionEntry",
    "PmcFeeRecord",
    "PmcTeamTask",
  ]) {
    assert.ok(
      refs.some((row) => row.name === table),
      table,
    );
  }
  const [row] = await db.$queryRaw<{ sequence: string }[]>`
    SELECT pg_get_serial_sequence('public."PmcSociety"','number') AS sequence`;
  assert.match(row.sequence, /PmcSociety_number_seq/);
});
