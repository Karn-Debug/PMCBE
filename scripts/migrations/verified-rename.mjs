// Used for rolling upgrades only. Normal installs use prisma migrate deploy.
import { readFileSync, readdirSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const migration = "20261223000100_pmc_names";
const migrations = new URL("../../prisma/migrations/", import.meta.url);
const source = readFileSync(
  new URL(migration + "/migration.sql", migrations),
  "utf8",
);
const bridge = readFileSync(
  new URL("rolling-compatibility.sql", import.meta.url),
  "utf8",
);
const names = ["Workspace", "User", "Session", "Reset", "Society", "Revision"];
const ident = (name) => '"' + name.replaceAll('"', '""') + '"';
const canonical = (name) => name.replace(/^Atelier/, "Pmc");

// Only digests leave Postgres. Sorting row hashes makes the comparison
// independent of query order and preserves decimal precision and file bytes.
export async function manifest(client, all = false) {
  const { rows: tables } = await client.query(`
 SELECT oid::text AS oid, relname FROM pg_class
 WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')
 AND relname <> '_prisma_migrations' ORDER BY oid`);
  const selected = tables.filter(
    (t) => all || names.some((n) => canonical(t.relname) === "Pmc" + n),
  );
  assert.equal(selected.length, all ? tables.length : names.length);
  const digests = selected.map(
    ({ oid, relname }) =>
      `SELECT '${oid}' AS oid,count(*)::int AS n,
      encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h),''),'UTF8')),'hex') AS digest
    FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS h
    FROM public.${ident(relname)} t) AS row_hashes`,
  );
  const { rows } = await client.query(digests.join(" UNION ALL "));
  const { rows: keys } =
    await client.query(`SELECT oid,conrelid,confrelid,convalidated FROM pg_constraint
 WHERE connamespace='public'::regnamespace AND contype='f' ORDER BY oid`);
  const { rows: sequences } =
    await client.query(`SELECT oid::text,pg_sequence_last_value(oid) AS last
 FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='S' ORDER BY oid`);
  return {
    tables: tables.map(({ oid, relname }) => ({
      oid,
      name: canonical(relname),
    })),
    rows: rows.sort((a, b) => a.oid.localeCompare(b.oid)),
    keys,
    sequences,
  };
}

export async function rollingRename(client, { apply = false } = {}) {
  const q = async (sql, params) => (await client.query(sql, params)).rows;
  const expected = readdirSync(migrations, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name < migration)
    .map((d) => d.name)
    .sort();
  await q("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try {
    await q(
      "SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='20s'; SET LOCAL TIME ZONE 'UTC'; SET LOCAL search_path=public,pg_catalog",
    );
    assert.equal(
      (await q("SELECT pg_try_advisory_xact_lock(72707369) AS ok"))[0].ok,
      true,
      "Another migration is running",
    );
    const applied = await q(
      "SELECT migration_name, finished_at FROM public._prisma_migrations WHERE rolled_back_at IS NULL ORDER BY migration_name",
    );
    assert.deepEqual(
      applied.map((r) => r.migration_name),
      expected,
    );
    assert.ok(
      applied.every((r) => r.finished_at),
      "Unfinished migration",
    );
    const original = names.map((n) => "Atelier" + n);
    const relations = await q(
      `SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace
     AND relkind='r' AND relname = ANY($1::text[]) AND relowner=current_user::regrole AND relacl IS NULL AND NOT relrowsecurity`,
      [original],
    );
    assert.equal(
      relations.length,
      names.length,
      "Check ownership, grants and row access rules",
    );
    await q(
      "LOCK TABLE " +
        original.map((n) => "public." + ident(n)).join(", ") +
        " IN ACCESS EXCLUSIVE MODE NOWAIT",
    );
    const before = await manifest(client);
    const sql = source.replace(/^BEGIN;\s*$/m, "").replace(/^COMMIT;\s*$/m, "");
    assert.doesNotMatch(
      sql,
      /^\s*(BEGIN;|COMMIT;|ROLLBACK;|DROP |TRUNCATE |DELETE |UPDATE |INSERT )/im,
    );
    await q(sql + "\n" + bridge);
    const after = await manifest(client);
    assert.deepEqual(
      after,
      before,
      "Table identity, row contents, foreign keys or sequences changed",
    );
    const aliases = await q(
      `SELECT table_name FROM information_schema.views WHERE table_schema='public'
      AND table_name=ANY($1::text[]) AND is_insertable_into='YES' AND is_updatable='YES'`,
      [original],
    );
    assert.equal(aliases.length, names.length);
    await q(
      `SELECT id FROM public."AtelierUser" WHERE role='pmc'::public."AtelierAccountRole" LIMIT 1`,
    );
    await q(
      `SELECT id FROM public."PmcUser" WHERE role='pmc'::public."PmcAccountRole" LIMIT 1`,
    );
    // Record the exact SQL checksum in the same transaction as the DDL so a
    // subsequent deploy cannot reapply the rename. Aliases are release-only.
    await q(
      `INSERT INTO public._prisma_migrations
     (id,checksum,finished_at,migration_name,started_at,applied_steps_count)
     VALUES ($1,$2,clock_timestamp(),$3,transaction_timestamp(),1)`,
      [
        randomUUID(),
        createHash("sha256").update(source).digest("hex"),
        migration,
      ],
    );
    await q(apply ? "COMMIT" : "ROLLBACK");
    return {
      mode: apply ? "committed" : "rolled back",
      tables: before.tables.length,
      foreignKeys: before.keys.length,
      verifiedRows: before.rows.reduce((n, t) => n + t.n, 0),
      aliases: aliases.length,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}
