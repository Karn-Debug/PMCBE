BEGIN;
SET LOCAL lock_timeout = '4s';
-- CreateTable
CREATE TABLE "PmcAccessRequest" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "size" TEXT NOT NULL DEFAULT '',
    "gstin" TEXT NOT NULL DEFAULT '',
    "pan" TEXT NOT NULL DEFAULT '',
    "registrationNo" TEXT NOT NULL DEFAULT '',
    "reason" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmcAccessRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PmcLoginInvite" (
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "PmcLoginInvite_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "PmcAccessRequest_email_key" ON "PmcAccessRequest"("email");

-- CreateIndex
CREATE INDEX "PmcAccessRequest_rejectedAt_createdAt_idx" ON "PmcAccessRequest"("rejectedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PmcLoginInvite_tokenHash_key" ON "PmcLoginInvite"("tokenHash");

-- AddForeignKey
ALTER TABLE "PmcLoginInvite" ADD CONSTRAINT "PmcLoginInvite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "PmcUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
