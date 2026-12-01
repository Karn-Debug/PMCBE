-- AlterTable
ALTER TABLE "PmcPermissionEntry" ADD COLUMN     "addedByAi" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "aiConfidence" DOUBLE PRECISION,
ADD COLUMN     "externalRef" TEXT,
ADD COLUMN     "flagged" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "iodRefs" TEXT,
ADD COLUMN     "type" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "PmcPermissionEntry_societyNumber_externalRef_key" ON "PmcPermissionEntry"("societyNumber", "externalRef");
