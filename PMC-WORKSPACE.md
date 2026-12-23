# PMC workspace integration

## Database names and release compatibility

The six portal tables are now PmcWorkspace, PmcUser, PmcSession, PmcReset, PmcSociety and PmcRevision. Migration `20261223000100_pmc_names` renames the existing PostgreSQL objects, including enums, constraints, indexes and the society number sequence. The table identifiers, foreign keys, session hashes, stable workspace IDs, source JSON and uploaded bytes stay in place.

Fresh installations use Prisma migrations in their original order. Keep applied migration directories and SQL unchanged. Changing an old directory changes the identity Prisma uses to track it. The HTTP compatibility prefix and cookie remain available for existing clients.

The hosted database supports a rolling release. The previous server still uses six writable views of the same tables and five enum domains. The bid notification query also needs an equality operator for its old account role parameter. These objects hold no independent business data. The verified migration uses a transaction with a table lock, row digests, foreign key and sequence checks, and the Prisma migration checksum. It rolls back by default. Do not run the rename twice.

After every server and job uses the updated Prisma client, verify both API prefixes, login, society reads, feasibility and signed bids. Then run `scripts/migrations/finish-rolling-release.sql` on the hosted database to retire the old SQL aliases. Keep them until old deployments are drained and rollback is no longer needed. The script does not drop tables.

### Table usage reviewed

| Data | Why it stays |
| --- | --- |
| Organisation, user, session, project, audit and entity records | Existing authentication, team, project and record APIs |
| ProjectCoordinator, TenderTerm and TenderUnitType | Project edits and the dynamic tender child mappings still read and write these even when empty |
| TenderSetup and its children | Existing tender setup routes and templates |
| PmcMember, PmcMemberFile, PmcDecision, PmcMeetingFile and PmcRegisterImport | Premises, documents, decisions and import deduplication |
| PmcPermissionEntry, PmcPermissionFile and PmcCitizenSnapshot | Saved permission hierarchies, attachments and MCGM records |
| PmcFirm, PmcTerms, PmcEmployee, PmcTeamTopic, PmcTeamTask, PmcEvent, PmcFeeRecord and PmcSharedFile | Workspace modules, billing and notifications |

## Rollout

The Next.js app sends requests to `/api/pmc` using its existing session cookie. The frontend backend selector stays in `constants/api.mjs`. Release the API before switching the frontend.

1. Verify the target database, take a backup and check pending Prisma migrations. Test on a separate database before updating any existing installation.
2. Configure the server environment below. Run `npm run build` to regenerate Prisma Client and compile the backend. The build does not deploy migrations.
3. In the approved environment run `npm run db:migrate` once before serving the new API. The migration `20261222000000_pmc_workspace` creates the new workspace tables and updates society, member, permission and tender records. No reset or demo seed is needed.
4. Build the frontend with `npm run build`. Verify two signed-in users can see the same saved records within their assigned societies. Verify another workspace cannot access those records or download their files.

Previously browser-only entries and IndexedDB attachments stay on the original device. Review them separately before clearing browser data. Demo and sample records are never silently copied to a workspace.

## Server configuration

- `PMC_AADHAAR_KEY` is 32 random bytes encoded in base64. Set a stable value per environment and back it up separately from the database. Replacing it without re-encrypting existing records makes those IDs unreadable.
- `GOOGLE_MAPS_API_KEY` enables Google Places search and details within the Mumbai map bounds. Without it, paste a Maps link.
- `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME` and `PMC_PORTAL_ORIGIN` configure account setup and reset mail. The portal origin falls back to `TENDER_PORTAL_ORIGIN`. A local reset code is limited to development with a loopback server and database.
- Shared uploads use PostgreSQL. The API accepts task files up to 25 MB and profile images, payment attachments and member documents up to 4 MB each. Confirm that the hosting platform and reverse proxy support these sizes for requests and downloads.

## API behavior

| Area | Paths under `/api/pmc` |
| --- | --- |
| Firm, employees and assignments | `/profile/firm`, `/employees`, `/directory` |
| Society details and members | `/societies`, `/societies/:id/committee`, `/societies/:id/premises/:recordId` and document routes |
| Contracts | `/terms/standard`, `/societies/:id/terms`, `/societies/:id/fees` |
| Billing | `/societies/:id/fees/stages/:stageId/invoice`, `/societies/:id/fees/payments`, payment deletion and restoration |
| TeamSpace | `/teamspace`, `/teamspace/topics`, `/teamspace/tasks`, comments and restoration |
| Supporting services | `/files`, `/notifications`, `/notifications/read`, `/societies/:id/activity`, `/places/search`, `/places/:placeId` |

Use the latest server `updatedAt` on versioned writes. On HTTP 409 reload and review the conflicting record. Contracts and Billing share the fee record. The server assigns invoice numbers and validates payments and available advances.

Employee module permissions supplement existing account roles. An employee with no email can receive assignments without a sign-in. Inactive and deleted employees cannot sign in. Profile changes are restricted to existing management accounts. TeamSpace users share topics and can view unlinked tasks and tasks within their society scope.
