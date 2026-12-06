-- Dual-key quota ledger, portal usage, and cached upstream quota snapshots.

-- AlterTable User
ALTER TABLE "User" ADD COLUMN "globalQuotaOverride" JSONB;

-- AlterTable AiUsage
ALTER TABLE "AiUsage" ADD COLUMN "keySource" TEXT NOT NULL DEFAULT 'USER';
CREATE INDEX "AiUsage_userId_keySource_createdAt_idx" ON "AiUsage"("userId", "keySource", "createdAt");
CREATE INDEX "AiUsage_keySource_createdAt_idx" ON "AiUsage"("keySource", "createdAt");

-- CreateTable PortalUsage
CREATE TABLE "PortalUsage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "portal" TEXT NOT NULL,
    "keySource" TEXT NOT NULL DEFAULT 'USER',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PortalUsage_userId_portal_keySource_createdAt_idx" ON "PortalUsage"("userId", "portal", "keySource", "createdAt");
CREATE INDEX "PortalUsage_portal_keySource_createdAt_idx" ON "PortalUsage"("portal", "keySource", "createdAt");
CREATE INDEX "PortalUsage_createdAt_idx" ON "PortalUsage"("createdAt");

-- CreateTable QuotaSnapshot
CREATE TABLE "QuotaSnapshot" (
    "userId" TEXT NOT NULL DEFAULT '',
    "scope" TEXT NOT NULL,
    "remaining" REAL,
    "limit" REAL,
    "unit" TEXT NOT NULL DEFAULT 'requests',
    "resetsAt" DATETIME,
    "raw" JSONB,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("userId", "scope")
);
