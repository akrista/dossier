# Proposal

## Why

While database and file-level tenant isolation are now fail-closed, several runtime subsystems still carry single-user assumptions: non-admin notification channels (`WEBHOOK`, `NTFY`, `EMAIL` SMTP) allow private-network SSRF, the in-process job runner shares a single FIFO queue whose unscoped concurrency probe scans arbitrary user settings and drops pure-BYOK servers to concurrency `1`, Gmail background sync polls every user at the shortest interval configured by any user, one failing user backup aborts nightly backups for remaining users, unauthenticated password-reset requests overwrite pending 7-day admin invite tokens, `/new` `sessionStorage` drafts lack `userId` scoping, and non-AI scoring keys lack runtime failover.

## What Changes

- **Outbound SSRF protection on non-admin notification channels**:
  - Enforce private-network, loopback, link-local, and cloud-metadata guards (`isPrivateHost`, `isPublicAddress`, `guardedLookup`) when non-admin users (`role = USER`) configure, test, or deliver `WEBHOOK`, `NTFY`, or `EMAIL` (SMTP) notification channels, while preserving local-network targets for `ADMIN` users.
- **Fair multi-user job scheduling and deterministic concurrency**:
  - Replace the single FIFO queue pump in `src/lib/jobs/runner.ts` with round-robin per-user job dispatch and fix unscoped concurrency resolution to inspect global AI settings (`loadGlobalSettings()`) plus each queued user's effective provider so hosted BYOK users get hosted concurrency (`3`) and no single user starves other tenants.
- **Independent per-user background schedules and fault isolation**:
  - Gate scheduled Gmail/Calendar checks in `src/lib/google/sync.ts` per user against that user's own `lastSyncAt` and `gmailInterval` (honoring up to `120` minutes).
  - Isolate per-user failures inside `runNightlyBackup()` (`src/lib/backup-schedule.ts`) so one user's backup error logs and records `backupProblem` without skipping remaining active users.
- **Separated password-reset tokens, `userId`-scoped client drafts, and scoring key failover**:
  - Add dedicated `resetTokenHash` and `resetExpiresAt` fields on `User` so unauthenticated `/login` password-reset requests never clobber an unaccepted 7-day administrator invitation (`inviteTokenHash`).
  - Scope `/new` `sessionStorage` draft keys by `userId` (`dossier:new-application:<userId>`) and clear legacy/active tab draft state on sign-out.
  - Extend `src/lib/scoring/config.ts` and `src/lib/scoring/index.ts` with an ordered `[primary, secondary]` credential chain (`loadScoringConfigChain`) that automatically retries once with the secondary key on `401`/`402`/`403`/`429`/`503`/unreachable errors when `allowGlobalKeys = true`.

## Capabilities

### New Capabilities
<!-- None -->

### Modified Capabilities
- `user-auth-and-isolation`: Enforce non-admin SSRF guards on notification channels, fair per-user job dispatch, per-user Gmail sync interval gating, fault-isolated nightly backups, separate password-reset vs. invite tokens, and `userId`-scoped `/new` browser drafts.
- `key-management-and-failover`: Extend runtime `[primary, secondary]` automatic failover on auth/quota/unavailable errors to dedicated scoring providers (`JEV`, `DECISIONS`, `OPENROUTER`).

## Impact

- **Notifications & SSRF**: `src/lib/notifications/channels.ts`, `src/lib/notifications/send.ts`, `src/app/(app)/settings/notifications-actions.ts`
- **Jobs & Schedules**: `src/lib/jobs/runner.ts`, `src/lib/google/sync.ts`, `src/lib/backup-schedule.ts`
- **Auth, Schema & Client Drafts**: `prisma/schema.prisma`, `src/app/login/actions.ts`, `src/app/(app)/new/draft-store.ts`, `src/app/(app)/new/new-application.tsx`, `src/app/(app)/sidebar.tsx`
- **Scoring Failover**: `src/lib/scoring/config.ts`, `src/lib/scoring/index.ts`, `src/lib/scoring/typesafe.ts`, `src/lib/scoring/decisions.ts`, `src/lib/scoring/models.ts`
