-- Preserve relation OIDs, row IDs, attachments, defaults, sequence state and FKs.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_catalog;

ALTER TABLE "AtelierWorkspace" RENAME TO "PmcWorkspace";
ALTER TABLE "AtelierUser" RENAME TO "PmcUser";
ALTER TABLE "AtelierSession" RENAME TO "PmcSession";
ALTER TABLE "AtelierReset" RENAME TO "PmcReset";
ALTER TABLE "AtelierSociety" RENAME TO "PmcSociety";
ALTER TABLE "AtelierRevision" RENAME TO "PmcRevision";
ALTER TYPE "AtelierStage" RENAME TO "PmcStage";
ALTER TYPE "AtelierEngagement" RENAME TO "PmcEngagement";
ALTER TYPE "AtelierProjectStatus" RENAME TO "PmcProjectStatus";
ALTER TYPE "AtelierReview" RENAME TO "PmcReview";
ALTER TYPE "AtelierAccountRole" RENAME TO "PmcAccountRole";
ALTER SEQUENCE "AtelierSociety_number_seq" RENAME TO "PmcSociety_number_seq";

-- PostgreSQL keeps the original names of indexes and constraints on table
-- rename. Renaming a PK / unique constraint also renames its backing index.
DO $rename$
DECLARE
  item record;
  renamed_tables text[] := ARRAY['PmcWorkspace', 'PmcUser', 'PmcSession', 'PmcReset', 'PmcSociety', 'PmcRevision'];
BEGIN
  FOR item IN
    SELECT t.relname, c.conname FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relnamespace = 'public'::regnamespace AND t.relname = ANY(renamed_tables)
      AND c.conname LIKE 'Atelier%'
  LOOP
    EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT %I TO %I',
      item.relname, item.conname, regexp_replace(item.conname, '^Atelier', 'Pmc'));
  END LOOP;
  FOR item IN
    SELECT indexname FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = ANY(renamed_tables)
      AND indexname LIKE 'Atelier%'
  LOOP
    EXECUTE format('ALTER INDEX public.%I RENAME TO %I',
      item.indexname, regexp_replace(item.indexname, '^Atelier', 'Pmc'));
  END LOOP;
END
$rename$;
COMMIT;
