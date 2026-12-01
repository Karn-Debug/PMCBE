-- CreateEnum
CREATE TYPE "PmcPermissionFileKind" AS ENUM ('certificate', 'demand_note', 'receipt_note', 'notesheet', 'drawings');

-- CreateEnum
CREATE TYPE "PmcPermissionStatus" AS ENUM ('pending', 'applied', 'in_progress', 'approved', 'expired', 'rejected', 'document_missing', 'not_applied', 'paid');

-- AlterTable
ALTER TABLE "AtelierSociety" ADD COLUMN     "permissionExpiryDays" INTEGER NOT NULL DEFAULT 30;

-- CreateTable
CREATE TABLE "PmcPermissionMaster" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ref" TEXT,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "type" TEXT,
    "schemes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "stage" TEXT,
    "compliance" TEXT,
    "aiText" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmcPermissionMaster_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcPermissionEntry" (
    "id" TEXT NOT NULL,
    "societyNumber" INTEGER NOT NULL,
    "masterId" TEXT,
    "headKey" TEXT,
    "parentId" TEXT,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "stage" TEXT,
    "status" "PmcPermissionStatus" NOT NULL DEFAULT 'pending',
    "teamId" TEXT,
    "consultantId" TEXT,
    "expDate" DATE,
    "compliance" TEXT,
    "aiText" TEXT,
    "remark" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmcPermissionEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcPermissionFile" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "kind" "PmcPermissionFileKind" NOT NULL,
    "filename" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "mime" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "remark" TEXT,
    "expDate" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmcPermissionFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcCitizenSnapshot" (
    "societyNumber" INTEGER NOT NULL,
    "proposal" TEXT NOT NULL,
    "response" JSONB NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "fetchedBy" TEXT NOT NULL,

    CONSTRAINT "PmcCitizenSnapshot_pkey" PRIMARY KEY ("societyNumber")
);

-- CreateIndex
CREATE UNIQUE INDEX "PmcPermissionMaster_workspaceId_ref_key" ON "PmcPermissionMaster"("workspaceId", "ref");

-- CreateIndex
CREATE UNIQUE INDEX "PmcPermissionMaster_workspaceId_nameKey_key" ON "PmcPermissionMaster"("workspaceId", "nameKey");

-- CreateIndex
CREATE INDEX "PmcPermissionEntry_parentId_idx" ON "PmcPermissionEntry"("parentId");

-- CreateIndex
CREATE UNIQUE INDEX "PmcPermissionEntry_societyNumber_headKey_key" ON "PmcPermissionEntry"("societyNumber", "headKey");

-- CreateIndex
CREATE UNIQUE INDEX "PmcPermissionEntry_societyNumber_nameKey_key" ON "PmcPermissionEntry"("societyNumber", "nameKey");

-- CreateIndex
CREATE UNIQUE INDEX "PmcPermissionEntry_societyNumber_masterId_key" ON "PmcPermissionEntry"("societyNumber", "masterId");

-- CreateIndex
CREATE INDEX "PmcPermissionFile_entryId_idx" ON "PmcPermissionFile"("entryId");

-- AddForeignKey
ALTER TABLE "PmcPermissionMaster" ADD CONSTRAINT "PmcPermissionMaster_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "AtelierWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcPermissionEntry" ADD CONSTRAINT "PmcPermissionEntry_societyNumber_fkey" FOREIGN KEY ("societyNumber") REFERENCES "AtelierSociety"("number") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcPermissionEntry" ADD CONSTRAINT "PmcPermissionEntry_masterId_fkey" FOREIGN KEY ("masterId") REFERENCES "PmcPermissionMaster"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcPermissionEntry" ADD CONSTRAINT "PmcPermissionEntry_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "PmcPermissionEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcPermissionFile" ADD CONSTRAINT "PmcPermissionFile_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "PmcPermissionEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcCitizenSnapshot" ADD CONSTRAINT "PmcCitizenSnapshot_societyNumber_fkey" FOREIGN KEY ("societyNumber") REFERENCES "AtelierSociety"("number") ON DELETE CASCADE ON UPDATE CASCADE;
