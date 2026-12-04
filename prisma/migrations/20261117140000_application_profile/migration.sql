-- The profile an application was made from, and the one an agent search
-- scores and drafts with (E24-6, #407). What's there already was the first
-- profile's: it says so now. Deleting a profile leaves its applications
-- with none (they keep their own documents).

-- AlterTable
ALTER TABLE "AgentSearch" ADD COLUMN "profileId" TEXT;
ALTER TABLE "Application" ADD COLUMN "profileId" TEXT;

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AgentSearch" ADD CONSTRAINT "AgentSearch_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Added by hand: what's there was made from the owner's first profile.
UPDATE "Application" a SET "profileId" = (SELECT p."id" FROM "Profile" p WHERE p."userId" = a."userId" ORDER BY p."sort", p."createdAt" LIMIT 1);
UPDATE "AgentSearch" s SET "profileId" = (SELECT p."id" FROM "Profile" p WHERE p."userId" = s."userId" ORDER BY p."sort", p."createdAt" LIMIT 1);
