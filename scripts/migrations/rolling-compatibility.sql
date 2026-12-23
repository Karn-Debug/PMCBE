-- Only for a rolling deployment while clients compiled against the old schema are running.
-- Caller wraps this and the rename in a single transaction.
CREATE DOMAIN public."AtelierStage" AS public."PmcStage";
CREATE DOMAIN public."AtelierEngagement" AS public."PmcEngagement";
CREATE DOMAIN public."AtelierProjectStatus" AS public."PmcProjectStatus";
CREATE DOMAIN public."AtelierReview" AS public."PmcReview";
CREATE DOMAIN public."AtelierAccountRole" AS public."PmcAccountRole";
CREATE VIEW public."AtelierWorkspace" WITH (security_invoker = true) AS SELECT * FROM public."PmcWorkspace";
CREATE VIEW public."AtelierUser" WITH (security_invoker = true) AS SELECT * FROM public."PmcUser";
CREATE VIEW public."AtelierSession" WITH (security_invoker = true) AS SELECT * FROM public."PmcSession";
CREATE VIEW public."AtelierReset" WITH (security_invoker = true) AS SELECT * FROM public."PmcReset";
CREATE VIEW public."AtelierSociety" WITH (security_invoker = true) AS SELECT * FROM public."PmcSociety";
CREATE VIEW public."AtelierRevision" WITH (security_invoker = true) AS SELECT * FROM public."PmcRevision";

-- The previous bid notification query compares an enum column with a
-- parameter cast to the former name. PostgreSQL's polymorphic enum
-- equality cannot infer a common type when one operand is a domain.
CREATE FUNCTION public.pmc_release_role_eq(public."PmcAccountRole", public."AtelierAccountRole")
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS 'SELECT $1 OPERATOR(pg_catalog.=) $2::public."PmcAccountRole"';
CREATE OPERATOR public.= (
  LEFTARG = public."PmcAccountRole",
  RIGHTARG = public."AtelierAccountRole",
  FUNCTION = public.pmc_release_role_eq
);
