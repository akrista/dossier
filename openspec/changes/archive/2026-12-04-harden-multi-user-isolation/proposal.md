# Proposal

## Why

Multi-user isolation currently fails open to a shared `DEFAULT_CONTEXT` (`userId: ""`, `role: ADMIN`, `allowGlobalKeys: true`) across 12 of 14 `(app)` pages during client-side navigation and parallel SSR, PDF print routes, MCP/OAuth endpoints, and background timers—exposing a shared ghost bucket across accounts and breaking PDF rendering, MCP connections, job retention, and nightly backups. In addition, 10 child Prisma models without a `userId` column bypass `tenant-prisma.ts` (enabling cross-tenant IDOR reads/writes and `/api/export` leaks), `/data/backups` and `/data/downloads` share flat directories across users, and global vs. per-user settings are split between `userId = ""` and `session.userId`.

## What Changes

- **Fail-closed tenant scoping and complete entry-point binding**:
  - Change `DEFAULT_CONTEXT` to unprivileged (`role: USER`, `allowGlobalKeys: false`) and make `tenant-prisma.ts` fail closed whenever `userId === ""` outside an explicit `runUnscoped()` call.
  - Call `verifySession()` across all `(app)` pages, `generateMetadata` functions, and `<Suspense>` data loaders (enforced by `session-audit.test.ts`), wrap `route()` handlers in `runWithUserContext()`, resolve initial admin for desktop sign-in routes, and prefer `session.userName` before `loadProfileName()` in the Dashboard greeting.
  - Stamp `uid` into `x-dossier-print-token` (`signPrintToken` / `verifyPrintAccess`) and scope in-memory held PDFs (`downloads.ts`) by `userId`.
- **Child-table tenant isolation, safe imports/exports, and job ownership**:
  - Extend `tenant-prisma.ts` to scope `GoogleAccount` (all ops), `Theme` (including `upsert` and empty-user guard), `updateManyAndReturn`, and all child models (`Document`, `DocumentVersion`, `StatusEvent`, `ChatMessage`, `Offer`, `Interview`, `KnownGap`, `Note`, `ExperienceSkill`, `ProjectSkill`, `PostingFind`, `AgentCandidateSearch`) via parent relation filters and explicit ownership checks on mutations.
  - Filter `PostingFind` and `AgentCandidateSearch` in `buildExport` (`/api/export`) to the active user's records, and remap imported record IDs in `importExport` (`/api/import`) to fresh IDs so cross-user imports never collide on primary keys.
  - Verify job `userId` ownership in `cancelJob` before mutating in-memory queues or aborting running jobs, and iterate active users in `sweepFinishedJobs` (`retention.ts`).
- **Per-user `/data` storage and multi-user nightly backups**:
  - Isolate backups and temporary PDF archives under `/data/backups/<userId>/` and `/data/downloads/<userId>/` so `before-import` snapshots, `deleteEverything`, and `deleteUser` only affect the target user's files, while `runNightlyBackup` writes isolated per-user backups for every active user.
- **Unified instance settings (`userId = ""`), MCP multi-user OAuth, SSRF guards, and DB orphan cleanup**:
  - Consistently read and write instance-level settings (`googleClientId`, `googleClientSecretEnc`, `nightlyBackup`, `backupProblem`, `updateCheck`, `latestVersion*`, `usagePing*`, `announcementFeed`) via `loadGlobalSettings()` / `saveGlobalSettings()`, support global scoring keys in `/admin`, and redact global plaintext portal fields (`adzunaAppId`, etc.) and server disk metrics from non-admin views.
  - Enable MCP OAuth discovery/registration when any active user has `connectorEnabledAt` set, validate custom redirects per user at `/oauth/authorize`, require `uid` on MCP access/refresh tokens, and wrap `/api/mcp` execution in `runWithUserContext()`.
  - Enforce SSRF / private-network address guards (`guardedLookup` / `isPrivateHost`) on AI `baseUrl` for non-admin users, replace global agent/inbox locks with per-user locks, and add an idempotent startup migration/remediation step that reassigns or cleans up orphaned `userId = ""` tenant rows.

## Capabilities

### New Capabilities
<!-- None -->

### Modified Capabilities
- `user-auth-and-isolation`: Enforce fail-closed `userId` scoping across all `(app)` pages, route handlers, PDF print tokens, held downloads, child relational models, exports/imports, per-user `/data` directories, MCP tokens, per-user background sweeps/locks, Dashboard greeting identity, and orphaned `userId = ""` data remediation.
- `key-management-and-failover`: Prevent non-admin AI `baseUrl` SSRF/local-host probing and hide global plaintext job-search portal fields and `"set"` states from non-admin users.
- `admin-management`: Unify instance-level settings (`googleClient*`, backups, updates, telemetry, announcements) on `userId = ""`, run nightly backups per active user into `/data/backups/<userId>/`, isolate `/data` deletion in `deleteEverything` vs `deleteUser`, and add global scoring key management in `/admin`.

## Impact

- **Auth, Session & Tenant Prisma**: `src/lib/auth/user-context.ts`, `src/lib/auth/session.ts`, `src/lib/auth/bootstrap.ts`, `src/lib/tenant-prisma.ts`, `src/lib/action.ts`, `src/lib/route.ts`, `src/lib/session-audit.test.ts`
- **App Pages, Print & MCP**: `src/app/(app)/**/page.tsx`, `src/app/(app)/dashboard-calendar.tsx`, `src/lib/pdf/print-token.ts`, `src/lib/pdf/print-access.ts`, `src/lib/pdf/downloads.ts`, `src/lib/connector/oauth.ts`, `src/app/api/mcp/route.ts`, `src/app/api/oauth/**/route.ts`, `src/app/api/desktop/**/route.ts`
- **Child Actions, Export/Import & Storage**: `src/app/(app)/applications/[id]/actions.ts`, `src/app/(app)/profile/actions.ts`, `src/lib/data-export.ts`, `src/lib/data-import.ts`, `src/lib/backups.ts`, `src/lib/backup-schedule.ts`, `src/lib/jobs/zip-pdfs.ts`, `src/lib/jobs/runner.ts`, `src/lib/jobs/retention.ts`
- **Settings, Keys, Locks & Deployment**: `src/lib/settings-data.ts`, `src/lib/google/oauth.ts`, `src/lib/google/actions.ts`, `src/lib/job-search/config.ts`, `src/lib/scoring/config.ts`, `src/lib/ai/config.ts`, `src/app/(app)/admin/**`, `src/app/(app)/settings/**`, `src/lib/agent/scan-lock.ts`, `src/lib/google/sync.ts`
