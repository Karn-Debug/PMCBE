-- Run only once all API instances use the new Prisma client.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP VIEW IF EXISTS public."AtelierWorkspace";
DROP VIEW IF EXISTS public."AtelierUser";
DROP VIEW IF EXISTS public."AtelierSession";
DROP VIEW IF EXISTS public."AtelierReset";
DROP VIEW IF EXISTS public."AtelierSociety";
DROP VIEW IF EXISTS public."AtelierRevision";
DROP OPERATOR IF EXISTS public.= (public."PmcAccountRole", public."AtelierAccountRole");
DROP FUNCTION IF EXISTS public.pmc_release_role_eq(public."PmcAccountRole", public."AtelierAccountRole");
DROP DOMAIN IF EXISTS public."AtelierStage";
DROP DOMAIN IF EXISTS public."AtelierEngagement";
DROP DOMAIN IF EXISTS public."AtelierProjectStatus";
DROP DOMAIN IF EXISTS public."AtelierReview";
DROP DOMAIN IF EXISTS public."AtelierAccountRole";
COMMIT;
