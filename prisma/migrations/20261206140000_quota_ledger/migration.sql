-- Dual-key quota ledger, portal usage, and cached upstream quota snapshots.

-- CreateEnum
CREATE TYPE "KeySource" AS ENUM ('USER', 'GLOBAL');

-- AlterTable User
ALTER TABLE "User" ADD COLUMN "globalQuotaOverride" JSONB;

-- AlterTable AiUsage
ALTER TABLE "AiUsage" ADD COLUMN "keySource" "KeySource" NOT NULL DEFAULT 'USER';
CREATE INDEX "AiUsage_userId_keySource_createdAt_idx" ON "AiUsage"("userId", "keySource", "createdAt");
CREATE INDEX "AiUsage_keySource_createdAt_idx" ON "AiUsage"("keySource", "createdAt");

-- CreateTable PortalUsage
CREATE TABLE "PortalUsage" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL DEFAULT '',
    "portal" TEXT NOT NULL,
    "keySource" "KeySource" NOT NULL DEFAULT 'USER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PortalUsage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PortalUsage_userId_portal_keySource_createdAt_idx" ON "PortalUsage"("userId", "portal", "keySource", "createdAt");
CREATE INDEX "PortalUsage_portal_keySource_createdAt_idx" ON "PortalUsage"("portal", "keySource", "createdAt");
CREATE INDEX "PortalUsage_createdAt_idx" ON "PortalUsage"("createdAt");

-- CreateTable QuotaSnapshot
CREATE TABLE "QuotaSnapshot" (
    "userId" TEXT NOT NULL DEFAULT '',
    "scope" TEXT NOT NULL,
    "remaining" DOUBLE PRECISION,
    "limit" DOUBLE PRECISION,
    "unit" TEXT NOT NULL DEFAULT 'requests',
    "resetsAt" TIMESTAMP(3),
    "raw" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuotaSnapshot_pkey" PRIMARY KEY ("userId", "scope")
);
