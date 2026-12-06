# Design

## Context

See `proposal.md` for motivation and `specs/` for behavioral requirements. After `harden-multi-user-isolation` established fail-closed database and `/data` isolation, a follow-up runtime audit identified remaining single-tenant behaviors in outbound notifications, in-process job queuing, scheduled background loops, password-reset token storage, client-side `sessionStorage` drafts, and dedicated scoring key failover.

## Goals / Non-Goals

**Goals:**
- Close outbound SSRF vectors on non-admin notification channels (`WEBHOOK`, `NTFY`, `EMAIL` SMTP) including DNS-rebinding defenses at delivery time.
- Ensure fair multi-user job scheduling and accurate hosted vs. local concurrency resolution even when no global AI provider is set.
- Isolate per-user Gmail sync cadence, nightly backup fault handling, password-reset tokens, `/new` browser drafts, and scoring failover with minimal schema surface.

**Non-Goals:**
- Moving the job queue to Redis/BullMQ (Dossier remains a single-container Node process; fair round-robin in-memory scheduling over the Postgres `Job` table suffices).
- Adding token/search quota ledgers or Admin UI consolidation (covered by `add-quota-ledger-and-visibility` and `unify-admin-console-and-ops`).

## Decisions

### 1. Save-Time + Delivery-Time SSRF Guard for Non-Admin Notification Channels
- **Decision**:
  - Add a shared non-admin network target validator (reusing `isPrivateHost`, `isPublicAddress`, and `guardedLookup` from `src/lib/posting-fetch.ts` and `src/lib/private-host.ts`) invoked both when saving/testing channels in `src/lib/notifications/store.ts` / `src/app/(app)/settings/notifications-actions.ts` and immediately before opening HTTP (`undici` dispatcher with `guardedLookup`) or Nodemailer SMTP (`dns.lookup` via `guardedLookup`) connections in `src/lib/notifications/send.ts` whenever the channel owner's `role !== UserRole.ADMIN`.
  - Pass `callerRole` (from `getUserContext().role` or the owning `User.role` in `attemptDelivery`) into `sendMessage`.
- **Alternatives considered**:
  - *Validating URLs only on save*: Vulnerable to DNS rebinding where a hostname resolves to a public IP on save and `127.0.0.1` / `169.254.169.254` during background delivery.

### 2. Per-User Round-Robin Job Queue & Scoped Concurrency Resolution
- **Decision**:
  - Store `{ id, userId, beside }` entries in `RunnerState.queue` (`src/lib/jobs/runner.ts`) and select the next runnable job via round-robin across distinct `userId`s that do not have the highest active running count, preventing a burst of 15 agent-draft jobs from User A from blocking User B's interactive resume tailoring.
  - Replace the broken unscoped `loadAiConfig()` call inside `concurrency()` with a deterministic check: inspect the next queued job's owning user AI config (via `runWithUserId`) or `loadGlobalSettings()`, using `HOSTED_CONCURRENCY = 3` whenever any runnable job targets a hosted provider and `LOCAL_CONCURRENCY = 1` only for `LOCAL`/`LMSTUDIO` jobs.
- **Alternatives considered**:
  - *Separate independent queues with `HOSTED_CONCURRENCY = 3` per user*: 20 simultaneous users could launch 60 concurrent LLM + Headless Chromium PDF jobs and OOM the container. Keeping a global cap (e.g. `HOSTED_CONCURRENCY = 4` across the container, max `2` per user when contended) bounds memory while guaranteeing fairness.

### 3. Per-User Gmail Sync Cadence & Fault-Isolated Nightly Backups
- **Decision**:
  - In `src/lib/google/sync.ts`: fix `shortestConfiguredGmailInterval()` to initialize `let min = 120;` (matching `settingsSchema` max `120` instead of `60`), and in `checkCurrentAccount()` skip syncing when `connection.lastSyncAt` is within `settings.gmailInterval * 60_000 - 30_000` ms of `now` (30s jitter tolerance so timer ticks don't skip every other cycle).
  - In `src/lib/backup-schedule.ts`: wrap each user's `writeBackup` + `pruneBackups` iteration inside `try / catch`, collecting per-user errors so all healthy users still get nightly backups and `backupProblem` summarizes any failed user(s).

### 4. Dedicated Password-Reset Columns, Scoped Draft Storage, & Scoring Failover Chain
- **Decision**:
  - Add nullable `resetTokenHash String? @unique` and `resetExpiresAt DateTime?` to `User` in `prisma/schema.prisma` (+ migration). Update `requestPasswordReset` (`src/app/login/actions.ts`) to write `resetTokenHash`/`resetExpiresAt` only after `sendInviteEmail` succeeds (or roll back on send failure), and update `/login/invite` (`acceptInvite`) to match either `inviteTokenHash` or `resetTokenHash` and clear both upon password setup.
  - Pass `userId` from `NewPage` (`src/app/(app)/new/page.tsx`) into `NewApplication` so `draft-store.ts` keys `sessionStorage` under `dossier:new-application:${userId || "default"}`, and clear `sessionStorage` keys matching `dossier:new-application*` in the client sign-out handler before submitting `signOut()`.
  - Add `loadScoringConfigChain(): Promise<ScoringConfig[]>` in `src/lib/scoring/config.ts` returning `[primary, secondary]` when `allowGlobalKeys = true` and both user and global keys exist for the active scorer (`JEV`, `DECISIONS`, `OPENROUTER`), and wrap scorer execution in `src/lib/scoring/index.ts` with a single retry on `auth` / `rate-limited` / `unavailable` errors (matching `src/lib/ai/index.ts`).

## Risks / Trade-offs

- **[Risk] Adding `resetTokenHash` / `resetExpiresAt` requires a Prisma migration** → Both columns are nullable with no data backfill required, keeping `prisma migrate deploy` instant and zero-downtime.
- **[Risk] Nodemailer custom `dnsLookup` compatibility** → Pass a custom `lookup` option on the Nodemailer SMTP transport options for non-admin channels (or pre-resolve and verify all A/AAAA records via `guardedLookup` and reject private IPs before connecting).

## Migration Plan

1. Add Prisma migration for `User.resetTokenHash` and `User.resetExpiresAt` and regenerate Prisma client.
2. Implement SSRF guards, fair job queue, schedule fixes, draft scoping, and scoring failover with unit + DB tests.
3. Run `yarn typecheck` and `yarn test` before proceeding to `add-quota-ledger-and-visibility`.
