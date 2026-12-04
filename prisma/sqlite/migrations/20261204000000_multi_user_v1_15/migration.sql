-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL COLLATE NOCASE,
    "name" TEXT NOT NULL DEFAULT '',
    "passwordHash" TEXT NOT NULL DEFAULT '',
    "role" TEXT NOT NULL DEFAULT 'USER',
    "allowGlobalKeys" BOOLEAN NOT NULL DEFAULT false,
    "keyPreference" TEXT,
    "disabledAt" DATETIME,
    "lastSignInAt" DATETIME,
    "inviteTokenHash" TEXT,
    "inviteExpiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AgentCandidate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "company" TEXT NOT NULL DEFAULT '',
    "place" TEXT NOT NULL DEFAULT '',
    "remote" BOOLEAN,
    "salary" TEXT NOT NULL DEFAULT '',
    "postedAt" DATETIME,
    "url" TEXT NOT NULL DEFAULT '',
    "via" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "complete" BOOLEAN NOT NULL DEFAULT false,
    "score" INTEGER NOT NULL DEFAULT 0,
    "covered" INTEGER NOT NULL DEFAULT 0,
    "requirements" INTEGER NOT NULL DEFAULT 0,
    "mustMissing" INTEGER NOT NULL DEFAULT 0,
    "skipReason" TEXT,
    "reasons" JSONB,
    "redFlags" JSONB,
    "status" TEXT NOT NULL DEFAULT 'SCORED',
    "error" TEXT,
    "applicationId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgentCandidate_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_AgentCandidate" ("applicationId", "company", "complete", "covered", "createdAt", "dedupeKey", "description", "error", "externalId", "id", "mustMissing", "place", "postedAt", "reasons", "redFlags", "remote", "requirements", "salary", "score", "skipReason", "source", "status", "title", "updatedAt", "url", "via") SELECT "applicationId", "company", "complete", "covered", "createdAt", "dedupeKey", "description", "error", "externalId", "id", "mustMissing", "place", "postedAt", "reasons", "redFlags", "remote", "requirements", "salary", "score", "skipReason", "source", "status", "title", "updatedAt", "url", "via" FROM "AgentCandidate";
DROP TABLE "AgentCandidate";
ALTER TABLE "new_AgentCandidate" RENAME TO "AgentCandidate";
CREATE UNIQUE INDEX "AgentCandidate_applicationId_key" ON "AgentCandidate"("applicationId");
CREATE INDEX "AgentCandidate_userId_status_score_idx" ON "AgentCandidate"("userId", "status", "score");
CREATE INDEX "AgentCandidate_status_score_idx" ON "AgentCandidate"("status", "score");
CREATE INDEX "AgentCandidate_createdAt_idx" ON "AgentCandidate"("createdAt");
CREATE UNIQUE INDEX "AgentCandidate_userId_source_externalId_key" ON "AgentCandidate"("userId", "source", "externalId");
CREATE UNIQUE INDEX "AgentCandidate_userId_dedupeKey_key" ON "AgentCandidate"("userId", "dedupeKey");
CREATE TABLE "new_AgentSearch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "profileId" TEXT,
    "allProfiles" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT NOT NULL,
    "query" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgentSearch_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_AgentSearch" ("allProfiles", "createdAt", "enabled", "id", "name", "profileId", "query", "sort", "updatedAt") SELECT "allProfiles", "createdAt", "enabled", "id", "name", "profileId", "query", "sort", "updatedAt" FROM "AgentSearch";
DROP TABLE "AgentSearch";
ALTER TABLE "new_AgentSearch" RENAME TO "AgentSearch";
CREATE INDEX "AgentSearch_userId_sort_createdAt_idx" ON "AgentSearch"("userId", "sort", "createdAt");
CREATE INDEX "AgentSearch_sort_createdAt_idx" ON "AgentSearch"("sort", "createdAt");
CREATE TABLE "new_AiUsage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "task" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_AiUsage" ("createdAt", "id", "inputTokens", "model", "outputTokens", "provider", "task") SELECT "createdAt", "id", "inputTokens", "model", "outputTokens", "provider", "task" FROM "AiUsage";
DROP TABLE "AiUsage";
ALTER TABLE "new_AiUsage" RENAME TO "AiUsage";
CREATE INDEX "AiUsage_userId_createdAt_idx" ON "AiUsage"("userId", "createdAt");
CREATE INDEX "AiUsage_createdAt_idx" ON "AiUsage"("createdAt");
CREATE TABLE "new_Application" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "profileId" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'MANUAL',
    "agentScore" INTEGER,
    "resumeFit" JSONB,
    "awaitingReview" BOOLEAN NOT NULL DEFAULT false,
    "title" TEXT NOT NULL DEFAULT '',
    "company" TEXT NOT NULL DEFAULT '',
    "role" TEXT NOT NULL DEFAULT '',
    "location" TEXT NOT NULL DEFAULT '',
    "mode" TEXT NOT NULL DEFAULT '',
    "salary" TEXT NOT NULL DEFAULT '',
    "deadline" DATETIME,
    "postingUrl" TEXT NOT NULL DEFAULT '',
    "postingText" TEXT NOT NULL DEFAULT '',
    "extracted" JSONB,
    "extractedWith" TEXT,
    "match" JSONB,
    "matchedWith" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "boardSort" INTEGER,
    "furthestStage" TEXT,
    "sentAt" DATETIME,
    "sentVia" TEXT,
    "nextInterviewAt" DATETIME,
    "tone" TEXT NOT NULL DEFAULT 'WARM',
    "language" TEXT NOT NULL DEFAULT '',
    "followThemeLayout" BOOLEAN NOT NULL DEFAULT false,
    "showPhoto" BOOLEAN,
    "sections" JSONB,
    "frozen" JSONB,
    "archivedAt" DATETIME,
    "emailThreadId" TEXT,
    "interviewEventId" TEXT,
    "interviewCalendarId" TEXT,
    "messageDraft" JSONB,
    "contactedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Application_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Application" ("agentScore", "archivedAt", "awaitingReview", "boardSort", "company", "contactedAt", "createdAt", "deadline", "emailThreadId", "extracted", "extractedWith", "followThemeLayout", "frozen", "furthestStage", "id", "interviewCalendarId", "interviewEventId", "language", "location", "match", "matchedWith", "messageDraft", "mode", "nextInterviewAt", "origin", "postingText", "postingUrl", "profileId", "resumeFit", "role", "salary", "sections", "sentAt", "sentVia", "showPhoto", "status", "title", "tone", "updatedAt") SELECT "agentScore", "archivedAt", "awaitingReview", "boardSort", "company", "contactedAt", "createdAt", "deadline", "emailThreadId", "extracted", "extractedWith", "followThemeLayout", "frozen", "furthestStage", "id", "interviewCalendarId", "interviewEventId", "language", "location", "match", "matchedWith", "messageDraft", "mode", "nextInterviewAt", "origin", "postingText", "postingUrl", "profileId", "resumeFit", "role", "salary", "sections", "sentAt", "sentVia", "showPhoto", "status", "title", "tone", "updatedAt" FROM "Application";
DROP TABLE "Application";
ALTER TABLE "new_Application" RENAME TO "Application";
CREATE INDEX "Application_userId_status_idx" ON "Application"("userId", "status");
CREATE INDEX "Application_userId_updatedAt_idx" ON "Application"("userId", "updatedAt");
CREATE INDEX "Application_status_idx" ON "Application"("status");
CREATE INDEX "Application_updatedAt_idx" ON "Application"("updatedAt");
CREATE TABLE "new_Certification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "profileId" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "issuer" TEXT NOT NULL DEFAULT '',
    "year" INTEGER,
    "month" INTEGER,
    "expiryYear" INTEGER,
    "expiryMonth" INTEGER,
    "credentialId" TEXT NOT NULL DEFAULT '',
    "link" TEXT NOT NULL DEFAULT '',
    "onResumes" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Certification_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Certification" ("createdAt", "credentialId", "expiryMonth", "expiryYear", "id", "issuer", "link", "month", "name", "onResumes", "profileId", "sort", "updatedAt", "year") SELECT "createdAt", "credentialId", "expiryMonth", "expiryYear", "id", "issuer", "link", "month", "name", "onResumes", "profileId", "sort", "updatedAt", "year" FROM "Certification";
DROP TABLE "Certification";
ALTER TABLE "new_Certification" RENAME TO "Certification";
CREATE INDEX "Certification_userId_idx" ON "Certification"("userId");
CREATE INDEX "Certification_profileId_idx" ON "Certification"("profileId");
CREATE TABLE "new_ClaudePaste" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "text" TEXT NOT NULL,
    "url" TEXT NOT NULL DEFAULT '',
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_ClaudePaste" ("createdAt", "expiresAt", "id", "text", "url") SELECT "createdAt", "expiresAt", "id", "text", "url" FROM "ClaudePaste";
DROP TABLE "ClaudePaste";
ALTER TABLE "new_ClaudePaste" RENAME TO "ClaudePaste";
CREATE INDEX "ClaudePaste_userId_idx" ON "ClaudePaste"("userId");
CREATE INDEX "ClaudePaste_expiresAt_idx" ON "ClaudePaste"("expiresAt");
CREATE TABLE "new_CustomItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "sectionId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "subtitle" TEXT NOT NULL DEFAULT '',
    "startYear" INTEGER,
    "startMonth" INTEGER,
    "endYear" INTEGER,
    "endMonth" INTEGER,
    "current" BOOLEAN NOT NULL DEFAULT false,
    "details" TEXT NOT NULL DEFAULT '',
    "link" TEXT NOT NULL DEFAULT '',
    "onResumes" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CustomItem_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "CustomSection" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_CustomItem" ("createdAt", "current", "details", "endMonth", "endYear", "id", "link", "onResumes", "sectionId", "sort", "startMonth", "startYear", "subtitle", "title", "updatedAt") SELECT "createdAt", "current", "details", "endMonth", "endYear", "id", "link", "onResumes", "sectionId", "sort", "startMonth", "startYear", "subtitle", "title", "updatedAt" FROM "CustomItem";
DROP TABLE "CustomItem";
ALTER TABLE "new_CustomItem" RENAME TO "CustomItem";
CREATE INDEX "CustomItem_userId_idx" ON "CustomItem"("userId");
CREATE INDEX "CustomItem_sectionId_idx" ON "CustomItem"("sectionId");
CREATE TABLE "new_CustomSection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "profileId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "format" TEXT NOT NULL DEFAULT 'ENTRIES',
    "countsAs" TEXT NOT NULL DEFAULT 'EXTRA_ACTIVITIES',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CustomSection_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_CustomSection" ("countsAs", "createdAt", "format", "id", "profileId", "title", "updatedAt") SELECT "countsAs", "createdAt", "format", "id", "profileId", "title", "updatedAt" FROM "CustomSection";
DROP TABLE "CustomSection";
ALTER TABLE "new_CustomSection" RENAME TO "CustomSection";
CREATE INDEX "CustomSection_userId_idx" ON "CustomSection"("userId");
CREATE INDEX "CustomSection_profileId_idx" ON "CustomSection"("profileId");
CREATE TABLE "new_Education" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "profileId" TEXT NOT NULL,
    "degree" TEXT NOT NULL DEFAULT '',
    "school" TEXT NOT NULL DEFAULT '',
    "startYear" INTEGER,
    "startMonth" INTEGER,
    "endYear" INTEGER,
    "endMonth" INTEGER,
    "current" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT NOT NULL DEFAULT '',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Education_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Education" ("createdAt", "current", "degree", "endMonth", "endYear", "id", "notes", "profileId", "school", "sort", "startMonth", "startYear", "updatedAt") SELECT "createdAt", "current", "degree", "endMonth", "endYear", "id", "notes", "profileId", "school", "sort", "startMonth", "startYear", "updatedAt" FROM "Education";
DROP TABLE "Education";
ALTER TABLE "new_Education" RENAME TO "Education";
CREATE INDEX "Education_userId_idx" ON "Education"("userId");
CREATE INDEX "Education_profileId_idx" ON "Education"("profileId");
CREATE TABLE "new_EmailMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "gmailId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "applicationId" TEXT,
    "direction" TEXT NOT NULL,
    "fromName" TEXT NOT NULL DEFAULT '',
    "fromAddress" TEXT NOT NULL DEFAULT '',
    "toAddress" TEXT NOT NULL DEFAULT '',
    "subject" TEXT NOT NULL DEFAULT '',
    "messageId" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL DEFAULT '',
    "sentAt" DATETIME NOT NULL,
    "kind" TEXT,
    "summary" TEXT NOT NULL DEFAULT '',
    "questions" JSONB,
    "suggestedStatus" TEXT,
    "confirmedAt" DATETIME,
    "classifiedWith" TEXT,
    "replyDraft" TEXT NOT NULL DEFAULT '',
    "replyGaps" JSONB,
    "draftedWith" TEXT,
    "handledAt" DATETIME,
    "dismissedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmailMessage_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_EmailMessage" ("applicationId", "body", "classifiedWith", "confirmedAt", "createdAt", "direction", "dismissedAt", "draftedWith", "fromAddress", "fromName", "gmailId", "handledAt", "id", "kind", "messageId", "questions", "replyDraft", "replyGaps", "sentAt", "subject", "suggestedStatus", "summary", "threadId", "toAddress") SELECT "applicationId", "body", "classifiedWith", "confirmedAt", "createdAt", "direction", "dismissedAt", "draftedWith", "fromAddress", "fromName", "gmailId", "handledAt", "id", "kind", "messageId", "questions", "replyDraft", "replyGaps", "sentAt", "subject", "suggestedStatus", "summary", "threadId", "toAddress" FROM "EmailMessage";
DROP TABLE "EmailMessage";
ALTER TABLE "new_EmailMessage" RENAME TO "EmailMessage";
CREATE INDEX "EmailMessage_userId_threadId_idx" ON "EmailMessage"("userId", "threadId");
CREATE INDEX "EmailMessage_threadId_idx" ON "EmailMessage"("threadId");
CREATE INDEX "EmailMessage_applicationId_sentAt_idx" ON "EmailMessage"("applicationId", "sentAt");
CREATE INDEX "EmailMessage_sentAt_idx" ON "EmailMessage"("sentAt");
CREATE UNIQUE INDEX "EmailMessage_userId_gmailId_key" ON "EmailMessage"("userId", "gmailId");
CREATE TABLE "new_Experience" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "profileId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT '',
    "company" TEXT NOT NULL DEFAULT '',
    "location" TEXT NOT NULL DEFAULT '',
    "descriptor" TEXT NOT NULL DEFAULT '',
    "volunteering" BOOLEAN NOT NULL DEFAULT false,
    "startYear" INTEGER,
    "startMonth" INTEGER,
    "endYear" INTEGER,
    "endMonth" INTEGER,
    "current" BOOLEAN NOT NULL DEFAULT false,
    "bullets" TEXT NOT NULL DEFAULT '',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Experience_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Experience" ("bullets", "company", "createdAt", "current", "descriptor", "endMonth", "endYear", "id", "location", "profileId", "role", "sort", "startMonth", "startYear", "updatedAt", "volunteering") SELECT "bullets", "company", "createdAt", "current", "descriptor", "endMonth", "endYear", "id", "location", "profileId", "role", "sort", "startMonth", "startYear", "updatedAt", "volunteering" FROM "Experience";
DROP TABLE "Experience";
ALTER TABLE "new_Experience" RENAME TO "Experience";
CREATE INDEX "Experience_userId_idx" ON "Experience"("userId");
CREATE INDEX "Experience_profileId_idx" ON "Experience"("profileId");
CREATE TABLE "new_Fact" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "applicationId" TEXT,
    "text" TEXT NOT NULL DEFAULT '',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Fact_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Fact" ("applicationId", "createdAt", "id", "sort", "text", "updatedAt") SELECT "applicationId", "createdAt", "id", "sort", "text", "updatedAt" FROM "Fact";
DROP TABLE "Fact";
ALTER TABLE "new_Fact" RENAME TO "Fact";
CREATE INDEX "Fact_userId_applicationId_sort_idx" ON "Fact"("userId", "applicationId", "sort");
CREATE INDEX "Fact_applicationId_sort_idx" ON "Fact"("applicationId", "sort");
CREATE TABLE "new_InstalledPortal" (
    "userId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "version" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "originUrl" TEXT,
    "reviewed" BOOLEAN NOT NULL DEFAULT false,
    "installedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("userId", "id")
);
INSERT INTO "new_InstalledPortal" ("config", "id", "installedAt", "origin", "originUrl", "reviewed", "updatedAt", "version") SELECT "config", "id", "installedAt", "origin", "originUrl", "reviewed", "updatedAt", "version" FROM "InstalledPortal";
DROP TABLE "InstalledPortal";
ALTER TABLE "new_InstalledPortal" RENAME TO "InstalledPortal";
CREATE TABLE "new_Job" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "type" TEXT NOT NULL,
    "key" TEXT,
    "applicationId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "step" TEXT,
    "input" JSONB NOT NULL,
    "result" JSONB,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Job_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Job" ("applicationId", "createdAt", "error", "finishedAt", "id", "input", "key", "result", "startedAt", "status", "step", "type", "updatedAt") SELECT "applicationId", "createdAt", "error", "finishedAt", "id", "input", "key", "result", "startedAt", "status", "step", "type", "updatedAt" FROM "Job";
DROP TABLE "Job";
ALTER TABLE "new_Job" RENAME TO "Job";
CREATE INDEX "Job_userId_key_createdAt_idx" ON "Job"("userId", "key", "createdAt");
CREATE INDEX "Job_key_createdAt_idx" ON "Job"("key", "createdAt");
CREATE INDEX "Job_status_idx" ON "Job"("status");
CREATE INDEX "Job_applicationId_idx" ON "Job"("applicationId");
CREATE TABLE "new_Language" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL COLLATE NOCASE,
    "level" TEXT NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_Language" ("createdAt", "id", "level", "name", "sort") SELECT "createdAt", "id", "level", "name", "sort" FROM "Language";
DROP TABLE "Language";
ALTER TABLE "new_Language" RENAME TO "Language";
CREATE UNIQUE INDEX "Language_userId_name_key" ON "Language"("userId", "name");
CREATE TABLE "new_NotificationChannel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "secretEnc" TEXT,
    "events" JSONB NOT NULL DEFAULT '{}',
    "onlyNew" BOOLEAN NOT NULL DEFAULT true,
    "failuresInARow" INTEGER NOT NULL DEFAULT 0,
    "pausedAt" DATETIME,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_NotificationChannel" ("config", "createdAt", "events", "failuresInARow", "id", "name", "onlyNew", "pausedAt", "secretEnc", "sort", "type", "updatedAt") SELECT "config", "createdAt", "events", "failuresInARow", "id", "name", "onlyNew", "pausedAt", "secretEnc", "sort", "type", "updatedAt" FROM "NotificationChannel";
DROP TABLE "NotificationChannel";
ALTER TABLE "new_NotificationChannel" RENAME TO "NotificationChannel";
CREATE INDEX "NotificationChannel_userId_sort_createdAt_idx" ON "NotificationChannel"("userId", "sort", "createdAt");
CREATE INDEX "NotificationChannel_sort_createdAt_idx" ON "NotificationChannel"("sort", "createdAt");
CREATE TABLE "new_NotificationDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "channelId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "message" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "error" TEXT,
    "sentAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "NotificationDelivery_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "NotificationChannel" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_NotificationDelivery" ("attempts", "channelId", "createdAt", "error", "event", "id", "message", "nextAt", "sentAt", "status", "updatedAt") SELECT "attempts", "channelId", "createdAt", "error", "event", "id", "message", "nextAt", "sentAt", "status", "updatedAt" FROM "NotificationDelivery";
DROP TABLE "NotificationDelivery";
ALTER TABLE "new_NotificationDelivery" RENAME TO "NotificationDelivery";
CREATE INDEX "NotificationDelivery_userId_createdAt_idx" ON "NotificationDelivery"("userId", "createdAt");
CREATE INDEX "NotificationDelivery_status_nextAt_idx" ON "NotificationDelivery"("status", "nextAt");
CREATE INDEX "NotificationDelivery_createdAt_idx" ON "NotificationDelivery"("createdAt");
CREATE TABLE "new_Posting" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "company" TEXT NOT NULL DEFAULT '',
    "place" TEXT NOT NULL DEFAULT '',
    "remote" BOOLEAN,
    "salary" TEXT NOT NULL DEFAULT '',
    "postedAt" DATETIME,
    "url" TEXT NOT NULL DEFAULT '',
    "via" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "complete" BOOLEAN NOT NULL DEFAULT false,
    "savedAt" DATETIME,
    "dismissedAt" DATETIME,
    "applicationId" TEXT,
    "lastFoundAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seenAt" DATETIME,
    "mergedIntoId" TEXT,
    "matchCompany" TEXT NOT NULL DEFAULT '',
    "archivedAt" DATETIME,
    "movedBackAt" DATETIME,
    "removedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Posting_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Posting_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES "Posting" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Posting" ("applicationId", "archivedAt", "company", "complete", "createdAt", "description", "dismissedAt", "externalId", "id", "lastFoundAt", "matchCompany", "mergedIntoId", "movedBackAt", "place", "postedAt", "remote", "removedAt", "salary", "savedAt", "seenAt", "source", "title", "updatedAt", "url", "via") SELECT "applicationId", "archivedAt", "company", "complete", "createdAt", "description", "dismissedAt", "externalId", "id", "lastFoundAt", "matchCompany", "mergedIntoId", "movedBackAt", "place", "postedAt", "remote", "removedAt", "salary", "savedAt", "seenAt", "source", "title", "updatedAt", "url", "via" FROM "Posting";
DROP TABLE "Posting";
ALTER TABLE "new_Posting" RENAME TO "Posting";
CREATE UNIQUE INDEX "Posting_applicationId_key" ON "Posting"("applicationId");
CREATE INDEX "Posting_userId_savedAt_idx" ON "Posting"("userId", "savedAt");
CREATE INDEX "Posting_userId_dismissedAt_idx" ON "Posting"("userId", "dismissedAt");
CREATE INDEX "Posting_savedAt_idx" ON "Posting"("savedAt");
CREATE INDEX "Posting_dismissedAt_idx" ON "Posting"("dismissedAt");
CREATE INDEX "Posting_lastFoundAt_idx" ON "Posting"("lastFoundAt");
CREATE INDEX "Posting_mergedIntoId_idx" ON "Posting"("mergedIntoId");
CREATE INDEX "Posting_matchCompany_idx" ON "Posting"("matchCompany");
CREATE INDEX "Posting_archivedAt_idx" ON "Posting"("archivedAt");
CREATE UNIQUE INDEX "Posting_userId_source_externalId_key" ON "Posting"("userId", "source", "externalId");
CREATE TABLE "new_PostingScore" (
    "userId" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "reasons" JSONB NOT NULL,
    "redFlags" JSONB NOT NULL,
    "scoredWith" TEXT NOT NULL,
    "breakdown" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("userId", "source", "externalId", "profileId"),
    CONSTRAINT "PostingScore_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_PostingScore" ("breakdown", "createdAt", "externalId", "profileId", "reasons", "redFlags", "score", "scoredWith", "source", "updatedAt") SELECT "breakdown", "createdAt", "externalId", "profileId", "reasons", "redFlags", "score", "scoredWith", "source", "updatedAt" FROM "PostingScore";
DROP TABLE "PostingScore";
ALTER TABLE "new_PostingScore" RENAME TO "PostingScore";
CREATE INDEX "PostingScore_profileId_score_idx" ON "PostingScore"("profileId", "score");
CREATE TABLE "new_PostingSearch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "source" TEXT,
    "query" JSONB NOT NULL,
    "postings" JSONB NOT NULL DEFAULT '[]',
    "portals" JSONB NOT NULL DEFAULT '[]',
    "found" INTEGER NOT NULL DEFAULT 0,
    "next" TEXT,
    "agentSearchId" TEXT,
    "agentSearchName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PostingSearch_agentSearchId_fkey" FOREIGN KEY ("agentSearchId") REFERENCES "AgentSearch" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_PostingSearch" ("agentSearchId", "agentSearchName", "createdAt", "found", "id", "next", "portals", "postings", "query", "source", "updatedAt") SELECT "agentSearchId", "agentSearchName", "createdAt", "found", "id", "next", "portals", "postings", "query", "source", "updatedAt" FROM "PostingSearch";
DROP TABLE "PostingSearch";
ALTER TABLE "new_PostingSearch" RENAME TO "PostingSearch";
CREATE INDEX "PostingSearch_userId_createdAt_idx" ON "PostingSearch"("userId", "createdAt");
CREATE INDEX "PostingSearch_createdAt_idx" ON "PostingSearch"("createdAt");
CREATE INDEX "PostingSearch_agentSearchId_idx" ON "PostingSearch"("agentSearchId");
CREATE TABLE "new_Profile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL DEFAULT '',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "headline" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "levelFrom" TEXT,
    "levelTo" TEXT,
    "workplace" JSONB NOT NULL DEFAULT '{"modes":["ONSITE","HYBRID","REMOTE"],"radiusKm":50,"otherPlaces":[],"remoteOpenTo":"country","remoteCountries":[],"relocate":false,"relocatePlaces":[]}',
    "workplaceSeenAt" DATETIME,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Profile" ("createdAt", "headline", "id", "levelFrom", "levelTo", "name", "settings", "sort", "summary", "updatedAt", "workplace", "workplaceSeenAt") SELECT "createdAt", "headline", "id", "levelFrom", "levelTo", "name", "settings", "sort", "summary", "updatedAt", "workplace", "workplaceSeenAt" FROM "Profile";
DROP TABLE "Profile";
ALTER TABLE "new_Profile" RENAME TO "Profile";
CREATE INDEX "Profile_userId_sort_createdAt_idx" ON "Profile"("userId", "sort", "createdAt");
CREATE TABLE "new_ProfileField" (
    "userId" TEXT NOT NULL DEFAULT '',
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("userId", "key")
);
INSERT INTO "new_ProfileField" ("key", "updatedAt", "value") SELECT "key", "updatedAt", "value" FROM "ProfileField";
DROP TABLE "ProfileField";
ALTER TABLE "new_ProfileField" RENAME TO "ProfileField";
CREATE TABLE "new_Project" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "profileId" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "link" TEXT NOT NULL DEFAULT '',
    "startYear" INTEGER,
    "startMonth" INTEGER,
    "endYear" INTEGER,
    "endMonth" INTEGER,
    "current" BOOLEAN NOT NULL DEFAULT false,
    "bullets" TEXT NOT NULL DEFAULT '',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Project_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Project" ("bullets", "createdAt", "current", "endMonth", "endYear", "id", "link", "name", "profileId", "sort", "startMonth", "startYear", "updatedAt") SELECT "bullets", "createdAt", "current", "endMonth", "endYear", "id", "link", "name", "profileId", "sort", "startMonth", "startYear", "updatedAt" FROM "Project";
DROP TABLE "Project";
ALTER TABLE "new_Project" RENAME TO "Project";
CREATE INDEX "Project_userId_idx" ON "Project"("userId");
CREATE INDEX "Project_profileId_idx" ON "Project"("profileId");
CREATE TABLE "new_Publication" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "profileId" TEXT NOT NULL,
    "citation" TEXT NOT NULL DEFAULT '',
    "link" TEXT NOT NULL DEFAULT '',
    "onResumes" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Publication_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Publication" ("citation", "createdAt", "id", "link", "onResumes", "profileId", "sort", "updatedAt") SELECT "citation", "createdAt", "id", "link", "onResumes", "profileId", "sort", "updatedAt" FROM "Publication";
DROP TABLE "Publication";
ALTER TABLE "new_Publication" RENAME TO "Publication";
CREATE INDEX "Publication_userId_idx" ON "Publication"("userId");
CREATE INDEX "Publication_profileId_idx" ON "Publication"("profileId");
CREATE TABLE "new_Reference" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "profileId" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "relation" TEXT NOT NULL DEFAULT '',
    "company" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Reference_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Reference" ("company", "createdAt", "email", "id", "name", "phone", "profileId", "relation", "sort", "updatedAt") SELECT "company", "createdAt", "email", "id", "name", "phone", "profileId", "relation", "sort", "updatedAt" FROM "Reference";
DROP TABLE "Reference";
ALTER TABLE "new_Reference" RENAME TO "Reference";
CREATE INDEX "Reference_userId_idx" ON "Reference"("userId");
CREATE INDEX "Reference_profileId_idx" ON "Reference"("profileId");
CREATE TABLE "new_Setting" (
    "userId" TEXT NOT NULL DEFAULT '',
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("userId", "key")
);
INSERT INTO "new_Setting" ("key", "updatedAt", "value") SELECT "key", "updatedAt", "value" FROM "Setting";
DROP TABLE "Setting";
ALTER TABLE "new_Setting" RENAME TO "Setting";
CREATE TABLE "new_Skill" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "profileId" TEXT NOT NULL,
    "name" TEXT NOT NULL COLLATE NOCASE,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "group" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Skill_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Skill" ("createdAt", "group", "id", "name", "profileId", "sort") SELECT "createdAt", "group", "id", "name", "profileId", "sort" FROM "Skill";
DROP TABLE "Skill";
ALTER TABLE "new_Skill" RENAME TO "Skill";
CREATE INDEX "Skill_userId_idx" ON "Skill"("userId");
CREATE UNIQUE INDEX "Skill_profileId_name_key" ON "Skill"("profileId", "name");
CREATE TABLE "new_Startup" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "website" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "details" TEXT NOT NULL DEFAULT '',
    "location" TEXT NOT NULL DEFAULT '',
    "remote" BOOLEAN,
    "stage" TEXT NOT NULL DEFAULT '',
    "roles" JSONB NOT NULL,
    "emails" JSONB NOT NULL,
    "links" JSONB NOT NULL,
    "postedAt" DATETIME,
    "score" INTEGER NOT NULL DEFAULT 0,
    "reasons" JSONB NOT NULL,
    "profileId" TEXT,
    "scoredWith" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "noApplicationsFrom" TEXT NOT NULL DEFAULT '',
    "emailsCheckedAt" DATETIME,
    "peopleCheckedAt" DATETIME,
    "notes" TEXT NOT NULL DEFAULT '',
    "seenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "applicationId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Startup_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Startup_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Startup" ("applicationId", "company", "createdAt", "details", "emails", "emailsCheckedAt", "externalId", "id", "links", "location", "noApplicationsFrom", "notes", "peopleCheckedAt", "postedAt", "profileId", "reasons", "remote", "roles", "score", "scoredWith", "seenAt", "source", "stage", "status", "summary", "updatedAt", "website") SELECT "applicationId", "company", "createdAt", "details", "emails", "emailsCheckedAt", "externalId", "id", "links", "location", "noApplicationsFrom", "notes", "peopleCheckedAt", "postedAt", "profileId", "reasons", "remote", "roles", "score", "scoredWith", "seenAt", "source", "stage", "status", "summary", "updatedAt", "website" FROM "Startup";
DROP TABLE "Startup";
ALTER TABLE "new_Startup" RENAME TO "Startup";
CREATE UNIQUE INDEX "Startup_applicationId_key" ON "Startup"("applicationId");
CREATE INDEX "Startup_userId_status_score_idx" ON "Startup"("userId", "status", "score");
CREATE INDEX "Startup_status_score_idx" ON "Startup"("status", "score");
CREATE UNIQUE INDEX "Startup_userId_source_externalId_key" ON "Startup"("userId", "source", "externalId");
CREATE TABLE "new_StartupBlock" (
    "userId" TEXT NOT NULL DEFAULT '',
    "hash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("userId", "hash")
);
INSERT INTO "new_StartupBlock" ("createdAt", "hash") SELECT "createdAt", "hash" FROM "StartupBlock";
DROP TABLE "StartupBlock";
ALTER TABLE "new_StartupBlock" RENAME TO "StartupBlock";
CREATE TABLE "new_Theme" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT '',
    "builtIn" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT NOT NULL,
    "headFont" TEXT NOT NULL,
    "bodyFont" TEXT NOT NULL,
    "accent" TEXT NOT NULL,
    "layout" TEXT NOT NULL DEFAULT 'SINGLE',
    "align" TEXT NOT NULL DEFAULT 'LEFT',
    "headingStyle" TEXT NOT NULL DEFAULT 'PLAIN',
    "density" TEXT NOT NULL DEFAULT 'REGULAR',
    "headerStyle" TEXT NOT NULL DEFAULT 'PLAIN',
    "sidebarStyle" TEXT NOT NULL DEFAULT 'PLAIN',
    "dateStyle" TEXT NOT NULL DEFAULT 'INLINE',
    "photoShape" TEXT NOT NULL DEFAULT 'CIRCLE',
    "photoPosition" TEXT NOT NULL DEFAULT 'HEADER_END',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Theme" ("accent", "align", "bodyFont", "builtIn", "createdAt", "dateStyle", "density", "headFont", "headerStyle", "headingStyle", "id", "layout", "name", "photoPosition", "photoShape", "sidebarStyle", "updatedAt") SELECT "accent", "align", "bodyFont", "builtIn", "createdAt", "dateStyle", "density", "headFont", "headerStyle", "headingStyle", "id", "layout", "name", "photoPosition", "photoShape", "sidebarStyle", "updatedAt" FROM "Theme";
DROP TABLE "Theme";
ALTER TABLE "new_Theme" RENAME TO "Theme";
CREATE INDEX "Theme_userId_idx" ON "Theme"("userId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_inviteTokenHash_key" ON "User"("inviteTokenHash");


-- Built-in themes cannot be deleted.
CREATE TRIGGER "Theme_prevent_builtin_delete"
BEFORE DELETE ON "Theme"
WHEN OLD."builtIn"
BEGIN
  SELECT RAISE(ABORT, 'A built-in theme can''t be deleted.');
END;
