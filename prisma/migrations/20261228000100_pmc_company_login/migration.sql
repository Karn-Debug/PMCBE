BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "PmcUser" ADD COLUMN "username" TEXT;
CREATE UNIQUE INDEX "PmcUser_username_key" ON "PmcUser"("username");

-- Only owner logins receive permanent usernames. Existing password hashes are unchanged.
DO $$
DECLARE owner RECORD; base TEXT; candidate TEXT; start_at int;
BEGIN
 FOR owner IN
   SELECT u.id, coalesce(nullif(f.details->>'name',''), u.name) AS company
   FROM "PmcUser" u LEFT JOIN "PmcFirm" f ON f."workspaceId"=u."workspaceId"
   WHERE u.role='pmc' AND NOT EXISTS (SELECT 1 FROM "PmcEmployee" e WHERE e."userId"=u.id)
 LOOP
   base := coalesce(nullif(regexp_replace(lower(owner.company), '[^a-z0-9]', '', 'g'),''),'pmc');
   start_at := floor(random()*900)::int;
   SELECT base || (100+(start_at+i)%900)::text INTO candidate FROM generate_series(0,899) AS i
   WHERE NOT EXISTS (SELECT 1 FROM "PmcUser" WHERE username=base || (100+(start_at+i)%900)::text) LIMIT 1;
   IF candidate IS NULL THEN RAISE EXCEPTION 'No username available'; END IF;
   UPDATE "PmcUser" SET username=candidate WHERE id=owner.id;
 END LOOP;
END $$;

CREATE TABLE "PmcEmployeeLogin" (
 "id" TEXT PRIMARY KEY,
 "mobile" TEXT NOT NULL,
 "employeeIds" TEXT[],
 "codeHash" TEXT,
 "attempts" INTEGER NOT NULL DEFAULT 0,
 "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "PmcEmployeeLogin_expiresAt_idx" ON "PmcEmployeeLogin"("expiresAt");
COMMIT;
