-- Multi-user tenant isolation for Dossier 1.12–1.15 tables.

-- AlterTable AiUsage
ALTER TABLE "AiUsage" ADD COLUMN "userId" TEXT NOT NULL DEFAULT '';
CREATE INDEX "AiUsage_userId_createdAt_idx" ON "AiUsage"("userId", "createdAt");

-- AlterTable Certification
ALTER TABLE "Certification" ADD COLUMN "userId" TEXT NOT NULL DEFAULT '';
UPDATE "Certification" c SET "userId" = COALESCE((SELECT p."userId" FROM "Profile" p WHERE p."id" = c."profileId"), '');
CREATE INDEX "Certification_userId_idx" ON "Certification"("userId");

-- AlterTable CustomSection
ALTER TABLE "CustomSection" ADD COLUMN "userId" TEXT NOT NULL DEFAULT '';
UPDATE "CustomSection" cs SET "userId" = COALESCE((SELECT p."userId" FROM "Profile" p WHERE p."id" = cs."profileId"), '');
CREATE INDEX "CustomSection_userId_idx" ON "CustomSection"("userId");

-- AlterTable CustomItem
ALTER TABLE "CustomItem" ADD COLUMN "userId" TEXT NOT NULL DEFAULT '';
UPDATE "CustomItem" ci SET "userId" = COALESCE((SELECT cs."userId" FROM "CustomSection" cs WHERE cs."id" = ci."sectionId"), '');
CREATE INDEX "CustomItem_userId_idx" ON "CustomItem"("userId");

-- AlterTable InstalledPortal
ALTER TABLE "InstalledPortal" DROP CONSTRAINT "InstalledPortal_pkey",
ADD COLUMN "userId" TEXT NOT NULL DEFAULT '',
ADD CONSTRAINT "InstalledPortal_pkey" PRIMARY KEY ("userId", "id");

-- AlterTable NotificationChannel
ALTER TABLE "NotificationChannel" ADD COLUMN "userId" TEXT NOT NULL DEFAULT '';
CREATE INDEX "NotificationChannel_userId_sort_createdAt_idx" ON "NotificationChannel"("userId", "sort", "createdAt");

-- AlterTable NotificationDelivery
ALTER TABLE "NotificationDelivery" ADD COLUMN "userId" TEXT NOT NULL DEFAULT '';
UPDATE "NotificationDelivery" nd SET "userId" = COALESCE((SELECT nc."userId" FROM "NotificationChannel" nc WHERE nc."id" = nd."channelId"), '');
CREATE INDEX "NotificationDelivery_userId_createdAt_idx" ON "NotificationDelivery"("userId", "createdAt");
