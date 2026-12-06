# Design

## Context

See `proposal.md` for motivation and `specs/` for behavioral requirements. Upstream Dossier was designed as a single-user self-hosted app where `AppLayout` and `proxy.ts` handled authentication once per layout tree, child tables (`Document`, `Note`, `PostingFind`, etc.) relied on globally unique CUIDs without `userId` columns, and `/data/backups` plus `/data/downloads` were flat single-tenant folders. Layering multi-user tenancy via `AsyncLocalStorage` + `tenant-prisma.ts` left four systemic gaps:
1. Next.js App Router renders layouts and pages concurrently on SSR and skips `AppLayout` entirely on soft client-side navigations, while headless Chromium (`/print/*`) and unauthenticated OAuth discovery (`/api/oauth/*`, `/api/mcp`) have no session cookie—dropping requests into `DEFAULT_CONTEXT` (`userId: ""`).
2. Child tables without `userId` columns bypass `tenant-prisma.ts`, allowing IDOR reads/mutations and unscoped `/api/export` dumps.
3. Imported archives reuse raw exported primary keys (including `"first"`), colliding across users, while `/data/backups` and `/data/downloads` are shared across all accounts.
4. Instance-wide settings (`GLOBAL_SETTING_KEYS` at `userId = ""`) and user settings (`userId = session.userId`) are read/written inconsistently across Settings, Google OAuth, Scoring, Telemetry, Updates, and Backups.

## Goals / Non-Goals

**Goals:**
- Guarantee fail-closed tenant database access in production whenever `userId` is unbound outside `runUnscoped()`.
- Isolate all parent and child Prisma models, PDF print renders, held PDFs, MCP sessions, background sweeps/locks, exports/imports, and `/data` subdirectories per user without introducing custom Prisma tables that conflict with upstream Dossier merges.
- Reconcile existing orphaned `userId = ""` rows in PostgreSQL cleanly during startup/deployment so Carlos's and Admin's data are strictly separated.

**Non-Goals:**
- Moving nightly/import backups or PDF ZIP archives into PostgreSQL `bytea`/`jsonb` tables (keeping them on `/data/*/<userId>/` preserves out-of-band disaster recovery, avoids WAL/TOAST bloat from base64 photos, and avoids upstream schema divergence).
- Multi-replica distributed locking across multiple app containers (Dossier remains a single-container app per `compose.yml`; per-user locks only need to isolate users within the single Node process / Postgres advisory lock namespace).

## Decisions

### 1. Fail-Closed Tenant Boundary & Full Entry-Point Binding
- **Decision**:
  - Update `DEFAULT_CONTEXT` in `src/lib/auth/user-context.ts` so runtime requests default to `{ userId: "", role: UserRole.USER, allowGlobalKeys: false }`.
  - In `src/lib/tenant-prisma.ts`, throw `TenantContextError` whenever a tenant-scoped model, child-scoped model, `Theme`, or `GoogleAccount` is accessed with `!userId && !unscoped` in production/runtime (and when strict mode is enabled in multi-user Vitest suites; legacy single-user upstream `.db.test.ts` suites running under `VITEST` without a `User` row continue to work without rewriting every upstream fixture).
  - Add `await verifySession()` at the top of all 12 `(app)` pages, `generateMetadata` functions, and streamed `<Suspense>` loaders (`DashboardCalendar`), and update `src/lib/session-audit.test.ts` to enforce `verifySession()` / `verifyAdminSession()` on **every** `src/app/(app)/**/page.tsx` file rather than exempting them via `layout.tsx`.
  - Wrap `route()` handlers (`src/lib/route.ts`) in `runWithUserContext()` (matching `action.ts`), and update desktop sign-in routes (`/api/desktop/*sign-in`) to resolve the initial `ADMIN` user via `ensureInitialAdmin()` before calling `startSession({ userId: admin.id, role: admin.role, passwordHash: admin.passwordHash })`.
  - Update `DashboardPage` (`src/app/(app)/page.tsx`) to compute the greeting name from `session.userName?.trim() || (await loadProfileName()).trim()`.
- **Alternatives considered**:
  - *Resolving cookies lazily inside `getUserContext()`*: `cookies()` in Next.js 15/16 is asynchronous, whereas Prisma proxy interception (`scopeModelArgs`) is synchronous; explicit `await verifySession()` at page entry points plus fail-closed `tenant-prisma.ts` is deterministic and catches omissions immediately.

### 2. Relational Child-Model Scoping in `tenant-prisma.ts` + Explicit Parent Ownership Checks
- **Decision**:
  - Add a `CHILD_MODEL_RELATIONS` map in `src/lib/tenant-prisma.ts` that automatically injects parent `userId` relation filters on `findMany`, `findFirst`, `findFirstOrThrow`, `count`, `aggregate`, `updateMany`, `updateManyAndReturn`, and `deleteMany` when `!unscoped`:
    - `document`, `statusEvent`, `chatMessage`, `offer`, `interview`, `knownGap`, `note` → `{ application: { userId } }`
    - `documentVersion` → `{ document: { application: { userId } } }`
    - `experienceSkill` → `{ experience: { userId }, skill: { userId } }`
    - `projectSkill` → `{ project: { userId }, skill: { userId } }`
    - `postingFind` → `{ posting: { userId }, search: { userId } }`
    - `agentCandidateSearch` → `{ candidate: { userId } }`
  - For single-record operations where Prisma's `findUnique`/`update`/`delete`/`upsert` only accept unique fields in `where`, rewrite `findUnique`/`findUniqueOrThrow` on child models to `findFirst`/`findFirstOrThrow` with the injected parent relation filter, and guard mutations in `src/app/(app)/applications/[id]/actions.ts`, `src/lib/document-units.ts`, `src/lib/status-changes.ts`, `src/app/(app)/profile/actions.ts`, and `src/lib/connector/tools.ts` with explicit scoped parent ownership checks (`prisma.application.findUniqueOrThrow({ where: { id } })`, owned `experience`/`project`/`skill` checks, and `prisma.postingSearch.findUnique` check).
  - Fix `Theme` scoping in `tenant-prisma.ts` to handle `upsert` and never return unscoped themes when `userId` is empty, fix `GoogleAccount` scoping to force `id = userId` across all read/write ops (not only when `where.id === "google"`), and add `updateManyAndReturn` to `MUTATE_MANY_OPS`.
- **Alternatives considered**:
  - *Adding a `userId` column to all 12 child tables*: Requires invasive schema and SQLite-generator migrations across 12 tables and creates heavy merge conflicts on every upstream Dossier release. Relational scoping in `tenant-prisma.ts` + parent checks achieves identical isolation with zero schema changes.

### 3. User-Bound PDF Print Tokens & Held-PDF Cache
- **Decision**:
  - Extend `signPrintToken(path, { userId })` (`src/lib/pdf/print-token.ts`) to embed `uid: userId || currentUserId()` in the signed JWT, and update `verifyPrintToken` to return `{ valid: true, userId }` (requiring a non-empty `uid` when users exist).
  - Update `verifyPrintAccess(path)` (`src/lib/pdf/print-access.ts`) to look up the user via `runUnscoped(() => prisma.user.findUnique({ where: { id: uid } }))`, verify `!user.disabledAt`, and call `enterUserContext(...)` so `/print/base` and `/print/[doc]/[id]` render strictly inside that user's context.
  - Scope `holdPdf` / `heldPdf` (`src/lib/pdf/downloads.ts`) by `userId` (`currentUserId()`), rejecting cross-user `GET /api/pdf/[id]` lookups with `404` and capping held PDFs per user rather than in a single global eviction pool.

### 4. Per-User `/data` Subdirectories, Multi-User Nightly Backups, & ID-Remapping Import
- **Decision**:
  - Scope `backupsDir(userId = currentUserId())` → `path.join(env.DOSSIER_DATA_DIR, "backups", safeDirId(userId))` and `downloadsDir(userId = currentUserId())` → `path.join(env.DOSSIER_DATA_DIR, "downloads", safeDirId(userId))` (rejecting empty `userId` in production).
  - Update `runNightlyBackup()` (`src/lib/backup-schedule.ts`) to read `nightlyBackup` from `loadGlobalSettings()`, iterate all active users via `runWithUserId(user.id, ...)`, write/prune each user's backups in their own `/data/backups/<userId>/` folder, and record `backupProblem` via `saveGlobalSettings()`.
  - Update `deleteEverything` (`src/app/(app)/settings/actions.ts`) to delete **only** the invoking user's `/data/backups/<userId>/` and `/data/downloads/<userId>/` (even when invoked by an `ADMIN`!), and update `deleteUser` (`src/app/(app)/admin/actions.ts`) to cancel the target user's queued/running jobs, evict per-user portal caches, and remove `/data/backups/<targetId>/` and `/data/downloads/<targetId>/`.
  - Filter `postingFind` and `agentCandidateSearch` in `buildExport` (`src/lib/data-export.ts`) to the user's exported `postings`/`postingSearches`/`agentCandidates`.
  - In `importExport` (`src/lib/data-import.ts`), generate fresh CUIDs/UUIDs via deterministic per-import ID maps (`profileIdMap`, `skillIdMap`, `experienceIdMap`, `projectIdMap`, `customSectionIdMap`, `themeIdMap`, `applicationIdMap`, `documentIdMap`, `postingIdMap`, `postingSearchIdMap`, `agentSearchIdMap`, `agentCandidateIdMap`, `startupIdMap`, `emailIdMap`, `channelIdMap`)—preserving built-in theme slugs and filtering `entry.skillIds` to valid mapped skills—so two users importing the same JSON archive or pre-v13 `"first"` profile never collide.

### 5. Unified Instance Settings (`userId = ""`), Global Scoring Keys, MCP OAuth, SSRF Guards, & Per-User Locks
- **Decision**:
  - Route all `GLOBAL_SETTING_KEYS` (`googleClientId`, `googleClientSecretEnc`, `nightlyBackup`, `backupProblem`, `jobRetentionHours`, `updateCheck`, `latestVersion*`, `updateDismissed`, `announcementFeed`, `announcementsDismissed`, `usagePing*`) through dedicated global helpers (`loadGlobalSettings()` / `saveGlobalSettings()`). Guard `notePageLoad` and `checkForUpdatesDaily` in `AppLayout` so non-admin page loads never mutate global `usagePingDay` / `updateCheckDay`, and fan out `notifyPortalChanges` across all active users who installed the affected portal.
  - Add global scoring key fields (`scorer`, `typesafeKeyEnc`, `decisionsKeyEnc`, `openrouterScoringKeyEnc`, `openrouterScoringModel`) to `saveGlobalKeySettings` and `/admin`, and update `jobSearchView` / `scoringView` for non-admin users so global fallback keys show `"env"`/`"none"` (never `"set"` with a broken Remove button) and global plaintext portal fields (`adzunaAppId`, etc.) are never serialized to non-admin clients.
  - For MCP (`/api/mcp`, `/api/oauth/*`): add `anyUserConnectorEnabled()` (unscoped check across active users' `Setting` rows for `key = "connectorEnabledAt"`) so OAuth discovery, DCR registration (accepting syntactic `redirectProblem(uri) === null` at registration time, then strictly enforcing `allowedRedirect(uri, userAddedRedirects)` once authenticated at `/oauth/authorize`), and `401` challenges work in multi-user mode; require `uid` on all issued/verified MCP codes and tokens; and wrap `handler.fetch` in `/api/mcp/route.ts` inside `runWithUserContext()`.
  - Enforce SSRF protection on AI `baseUrl`: block `LOCAL` / `LMSTUDIO` and `findLocalAi` for non-admin users, and pass `guardedLookup` / reject `isPrivateHost` on custom `OPENAI`/compatible `baseUrl` connections when `role !== UserRole.ADMIN`.
  - Replace global `AGENT_SCAN_LOCK_ID` and `globalForSync.inboxRunning` with per-user locks (`Map<string, boolean>` in process + user-hashed Postgres advisory lock key for agent scans), check job ownership in `cancelJob` before touching in-memory queue/abort state, and iterate active users in `sweepFinishedJobs` using global `jobRetentionHours`.

### 6. Idempotent Orphaned `userId = ""` Data Remediation
- **Decision**:
  - Add `reconcileOrphanedRootData()` called from `instrumentation.ts` after `ensureInitialAdmin()`:
    - Inspects whether any non-global tenant rows exist at `userId = ""`.
    - Matches `ProfileField(userId = "", key = "email")` (case-insensitive) against active `User.email` (e.g., `carlosandersonnaranjo@gmail.com` → `cmvwmrva4000101nki4r6vdfd`), falling back to the earliest active `ADMIN` user if no email matches.
    - Moves non-conflicting `userId = ""` rows (`Application`, `Posting`, `PostingSearch`, `PostingScore`, `ProfileField`, `Experience`, `Education`, `Skill`, `Language`, etc.) to that target user's `userId` (and first `Profile.id` where `profileId` is required), skipping/deduplicating rows whose unique composite key (`(userId, key)`, `(profileId, name)`, `(userId, name)`) or identical role/degree entry already exists on the target user, and deleting remaining duplicate `userId = ""` tenant rows (while keeping `GLOBAL_SETTING_KEYS` in `Setting` and `builtIn = true` rows in `Theme`).

## Risks / Trade-offs

- **[Risk] Deduplicating Carlos's split `Experience` / `Education` / `Skill` rows during `userId = ""` reconciliation** → Before moving `Experience`, `Education`, `Skill`, `Language`, and `ProfileField` rows from `userId = ""` to `cmvwmrva4000101nki4r6vdfd`, check existing rows on the target user/profile (`(company, role, startYear)` for `Experience`, `(school, degree)` for `Education`, case-insensitive `name` for `Skill`/`Language`, `key` for `ProfileField`): keep the target user's existing row when already present, fill in missing keys (e.g. `linkedin`, `summary`), and reassign all 7 `Application` rows cleanly without creating duplicates.
- **[Risk] Fail-closed `tenant-prisma.ts` breaking legacy single-tenant Vitest `.db.test.ts` suites** → Gate empty-`userId` tolerance solely behind `process.env.VITEST === "true"` when `strictTenantMode` is off, while enabling `withStrictTenantMode()` in dedicated multi-user isolation DB tests so fail-closed enforcement is continuously tested in CI.

## Migration Plan

1. Implement code changes and run full unit + DB test suites (`yarn test`, `yarn typecheck`).
2. Build and recreate the production Docker image/container (`docker compose up -d --build` on `compose.yml`), which runs `prisma migrate deploy` and triggers `reconcileOrphanedRootData()` on startup.
3. Verify in Postgres that zero non-global tenant rows remain at `userId = ""`, `cmvvtdqnm000001lx1gww0hv5` (`Jorge Thomas`) sees only Admin data, and `cmvwmrva4000101nki4r6vdfd` (`Carlos Anderson`) retains his profile and 7 applications.
