-- AlterTable
ALTER TABLE "AtelierSociety" ADD COLUMN     "committee" JSONB,
ADD COLUMN     "managerId" TEXT;

-- AlterTable
ALTER TABLE "PmcPremises" ADD COLUMN     "aadhaarCipher" TEXT,
ADD COLUMN     "contactNumber" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "email" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "residential" TEXT;

-- CreateTable
CREATE TABLE "PmcMemberFile" (
    "id" TEXT NOT NULL,
    "premisesId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "slot" TEXT,
    "name" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "content" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PmcMemberFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcFeeRecord" (
    "societyNumber" INTEGER NOT NULL,
    "record" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmcFeeRecord_pkey" PRIMARY KEY ("societyNumber")
);

-- CreateTable
CREATE TABLE "PmcTerms" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmcTerms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcFirm" (
    "workspaceId" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmcFirm_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "PmcEmployee" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "name" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "email" TEXT,
    "designation" TEXT NOT NULL,
    "department" TEXT NOT NULL,
    "allSocieties" BOOLEAN NOT NULL,
    "societyIds" TEXT[],
    "modules" TEXT[],
    "photoId" TEXT,
    "signatureId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "deleted" JSONB,
    "addedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmcEmployee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcTeamTopic" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "memberIds" TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmcTeamTopic_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcTeamTask" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "societyNumber" INTEGER,
    "topicId" TEXT,
    "assigneeId" TEXT,
    "dueDate" TEXT NOT NULL,
    "priority" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "completedOn" TEXT,
    "files" JSONB NOT NULL,
    "comments" JSONB NOT NULL,
    "history" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deleted" JSONB,

    CONSTRAINT "PmcTeamTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcSharedFile" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "ownerId" TEXT,
    "name" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "content" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PmcSharedFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "societyId" TEXT,
    "title" TEXT NOT NULL,
    "link" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),

    CONSTRAINT "PmcEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PmcMemberFile_premisesId_slot_key" ON "PmcMemberFile"("premisesId", "slot");

-- CreateIndex
CREATE INDEX "PmcTerms_workspaceId_scope_updatedAt_idx" ON "PmcTerms"("workspaceId", "scope", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PmcEmployee_userId_key" ON "PmcEmployee"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "PmcEmployee_workspaceId_mobile_key" ON "PmcEmployee"("workspaceId", "mobile");

-- CreateIndex
CREATE UNIQUE INDEX "PmcEmployee_workspaceId_email_key" ON "PmcEmployee"("workspaceId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "PmcTeamTopic_workspaceId_nameKey_key" ON "PmcTeamTopic"("workspaceId", "nameKey");

-- CreateIndex
CREATE INDEX "PmcTeamTask_workspaceId_societyNumber_idx" ON "PmcTeamTask"("workspaceId", "societyNumber");

-- CreateIndex
CREATE INDEX "PmcSharedFile_workspaceId_ownerId_idx" ON "PmcSharedFile"("workspaceId", "ownerId");

-- CreateIndex
CREATE INDEX "PmcEvent_workspaceId_userId_createdAt_idx" ON "PmcEvent"("workspaceId", "userId", "createdAt");

-- CreateIndex
CREATE INDEX "PmcEvent_workspaceId_societyId_createdAt_idx" ON "PmcEvent"("workspaceId", "societyId", "createdAt");

-- AddForeignKey
ALTER TABLE "PmcMemberFile" ADD CONSTRAINT "PmcMemberFile_premisesId_fkey" FOREIGN KEY ("premisesId") REFERENCES "PmcPremises"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcFeeRecord" ADD CONSTRAINT "PmcFeeRecord_societyNumber_fkey" FOREIGN KEY ("societyNumber") REFERENCES "AtelierSociety"("number") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcTerms" ADD CONSTRAINT "PmcTerms_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "AtelierWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcFirm" ADD CONSTRAINT "PmcFirm_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "AtelierWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcEmployee" ADD CONSTRAINT "PmcEmployee_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "AtelierWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcEmployee" ADD CONSTRAINT "PmcEmployee_userId_fkey" FOREIGN KEY ("userId") REFERENCES "AtelierUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcTeamTopic" ADD CONSTRAINT "PmcTeamTopic_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "AtelierWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcTeamTask" ADD CONSTRAINT "PmcTeamTask_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "AtelierWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcTeamTask" ADD CONSTRAINT "PmcTeamTask_societyNumber_fkey" FOREIGN KEY ("societyNumber") REFERENCES "AtelierSociety"("number") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcTeamTask" ADD CONSTRAINT "PmcTeamTask_topicId_fkey" FOREIGN KEY ("topicId") REFERENCES "PmcTeamTopic"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcTeamTask" ADD CONSTRAINT "PmcTeamTask_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "PmcEmployee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcSharedFile" ADD CONSTRAINT "PmcSharedFile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "AtelierWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcEvent" ADD CONSTRAINT "PmcEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "AtelierWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Fixed branch names are labels. Only actual permissions reserve a catalogue name.
ALTER TABLE "PmcPermissionEntry" ALTER COLUMN "nameKey" DROP NOT NULL;
UPDATE "PmcPermissionEntry" SET "nameKey"=NULL WHERE "headKey" IS NOT NULL;

-- Retain unsigned drafts and files after cancellation. A new round can invite the same developer.
ALTER TABLE "PmcTenderInvitation" ADD COLUMN "cycle" TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "deliveryError" TEXT;
CREATE UNIQUE INDEX "PmcTenderInvitation_tenderId_developerId_cycle_key" ON "PmcTenderInvitation"("tenderId","developerId","cycle");
DROP INDEX "PmcTenderInvitation_tenderId_developerId_key";
