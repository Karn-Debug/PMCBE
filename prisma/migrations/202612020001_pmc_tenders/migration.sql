-- CreateEnum
CREATE TYPE "PmcTenderStage" AS ENUM ('DRAFT', 'APPROVED', 'FLOATED', 'AWARDED');

-- CreateEnum
CREATE TYPE "PmcDelivery" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "PmcDeveloper" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "gstin" TEXT,
    "profile" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmcDeveloper_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcTender" (
    "id" TEXT NOT NULL,
    "societyNumber" INTEGER NOT NULL,
    "stage" "PmcTenderStage" NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "variants" JSONB NOT NULL DEFAULT '[]',
    "conversation" JSONB NOT NULL DEFAULT '[]',
    "selected" INTEGER,
    "closesAt" TIMESTAMP(3),
    "comparison" JSONB,
    "winnerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmcTender_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcTenderInvitation" (
    "id" TEXT NOT NULL,
    "tenderId" TEXT NOT NULL,
    "developerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "delivery" "PmcDelivery" NOT NULL DEFAULT 'PENDING',
    "tokenHash" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "answers" JSONB NOT NULL DEFAULT '{}',
    "signer" TEXT,
    "designation" TEXT,
    "signedAt" TIMESTAMP(3),

    CONSTRAINT "PmcTenderInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcBidFile" (
    "id" TEXT NOT NULL,
    "invitationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PmcBidFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PmcDeveloper_workspaceId_email_key" ON "PmcDeveloper"("workspaceId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "PmcDeveloper_workspaceId_gstin_key" ON "PmcDeveloper"("workspaceId", "gstin");

-- CreateIndex
CREATE UNIQUE INDEX "PmcTender_societyNumber_key" ON "PmcTender"("societyNumber");

-- CreateIndex
CREATE UNIQUE INDEX "PmcTender_winnerId_key" ON "PmcTender"("winnerId");

-- CreateIndex
CREATE UNIQUE INDEX "PmcTenderInvitation_tokenHash_key" ON "PmcTenderInvitation"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "PmcTenderInvitation_tenderId_developerId_key" ON "PmcTenderInvitation"("tenderId", "developerId");

-- CreateIndex
CREATE INDEX "PmcBidFile_invitationId_idx" ON "PmcBidFile"("invitationId");

-- AddForeignKey
ALTER TABLE "PmcDeveloper" ADD CONSTRAINT "PmcDeveloper_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "AtelierWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcTender" ADD CONSTRAINT "PmcTender_societyNumber_fkey" FOREIGN KEY ("societyNumber") REFERENCES "AtelierSociety"("number") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcTender" ADD CONSTRAINT "PmcTender_winnerId_fkey" FOREIGN KEY ("winnerId") REFERENCES "PmcTenderInvitation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcTenderInvitation" ADD CONSTRAINT "PmcTenderInvitation_tenderId_fkey" FOREIGN KEY ("tenderId") REFERENCES "PmcTender"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcTenderInvitation" ADD CONSTRAINT "PmcTenderInvitation_developerId_fkey" FOREIGN KEY ("developerId") REFERENCES "PmcDeveloper"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PmcBidFile" ADD CONSTRAINT "PmcBidFile_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "PmcTenderInvitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
