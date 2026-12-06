# Tasks

## 1. Non-Admin Notification Channel SSRF Protection

- [x] 1.1 Add shared non-admin outbound target validation (`isPrivateHost`, `isPublicAddress`, `guardedLookup`) in `src/lib/notifications/channels.ts`, `src/lib/notifications/store.ts`, `src/app/(app)/settings/notifications-actions.ts`, and `src/lib/notifications/send.ts` so `USER` accounts cannot save, test, or deliver `WEBHOOK`, `NTFY`, or `EMAIL` (SMTP) notifications to loopback, link-local, metadata, or RFC1918 addresses while `ADMIN` accounts retain local-network support; verify with unit tests in `src/lib/notifications/send.test.ts` and `src/app/(app)/settings/notifications-actions.db.test.ts`.

## 2. Fair Multi-User Job Queue & Independent Background Schedules

- [x] 2.1 Refactor `RunnerState.queue` and `pump()` in `src/lib/jobs/runner.ts` to track `{ id, userId, beside }`, dispatch runnable jobs round-robin across users so one tenant cannot starve others, and resolve concurrency from the runnable job's owning user AI config / `loadGlobalSettings()` rather than an unscoped `Setting` scan; verify with multi-user fairness and BYOK concurrency tests in `src/lib/jobs/runner.db.test.ts`.
- [x] 2.2 Fix `shortestConfiguredGmailInterval()` (`min = 120`) and gate `checkCurrentAccount()` in `src/lib/google/sync.ts` against each user's own `lastSyncAt` + `gmailInterval`, and isolate per-user errors inside `runNightlyBackup()` in `src/lib/backup-schedule.ts` so one user's failure never skips remaining active users; verify with tests in `src/lib/google/google.db.test.ts` and `src/lib/backup-schedule.db.test.ts`.

## 3. Password-Reset Token Separation, Scoped Draft Storage, & Scoring Failover

- [x] 3.1 Add nullable `resetTokenHash` (`@unique`) and `resetExpiresAt` columns to `User` in `prisma/schema.prisma` (+ Prisma migration), update `requestPasswordReset` and `acceptInvite` in `src/app/login/actions.ts` so self-service password resets never overwrite pending 7-day admin invite tokens and only persist after `sendInviteEmail` succeeds, and verify in `src/app/login/actions.test.ts`.
- [x] 3.2 Scope `/new` `sessionStorage` keys by `userId` (`dossier:new-application:<userId>`) in `src/app/(app)/new/draft-store.ts`, `src/app/(app)/new/page.tsx`, and `src/app/(app)/new/new-application.tsx`, and clear draft storage on sign-out in `src/app/(app)/sidebar.tsx`; verify in `src/app/(app)/new/new-application.test.tsx`.
- [x] 3.3 Implement `loadScoringConfigChain()` in `src/lib/scoring/config.ts` and single-retry automatic failover on auth/rate-limited/unavailable errors across `JEV`, `DECISIONS`, and `OPENROUTER` in `src/lib/scoring/index.ts`; verify in `src/lib/scoring/config.test.ts` and `src/lib/scoring/index.test.ts`.

## 4. Verification

- [x] 4.1 Run `yarn typecheck` and `yarn test` across unit and database suites, ensuring all new multi-tenant runtime isolation and failover tests pass.

## Workflow follow-up

- Archive `harden-multi-tenant-runtime` with `/opsx-archive` once implementation and tests are verified.
