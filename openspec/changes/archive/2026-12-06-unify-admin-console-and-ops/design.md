# Design

## Context

See `proposal.md` for motivation and `specs/` for behavioral requirements. Today `/admin` (`src/app/(app)/admin/admin-screen.tsx`) is a single long page handling basic user CRUD and a subset of keys, while `saveGlobalKeySettings` / `setUserApiKeys` already accept fields the UI omits, global settings live across three tabs of `/settings` (with `jobRetentionHours` accidentally rendered to non-admins in `data-section.tsx`), invite SMTP is `.env`-only (`src/lib/auth/invite-email.ts`), and background jobs (`Job`), login lockouts (`LoginThrottle`), sessions (`session.ts`), and `/data/backups/<userId>/` have no admin UI.

## Goals / Non-Goals

**Goals:**
- Turn `/admin` into a cohesive, tabbed multi-section Administration console (`Users`, `Keys & Portals`, `Instance Settings`, `Operations & Security`) so administrators can manage every app-level concern in one place.
- Achieve 100% parity between `/admin` key/portal controls and `/settings` (multi-portal switches, BA consent, custom portals, scoring keys, OpenRouter `data_collection`, `aiTimeoutSeconds`, and connection tests).
- Give administrators operational control over `Job`s, `LoginThrottle` lockouts, passwordless session revocation (`User.sessionVersion`), UI-configured SMTP, and `/data/backups/<userId>/` archives.

**Non-Goals:**
- User impersonation ("Log in as user") — intentionally excluded so administrators never browse private resumes/emails silently; operational health badges and backup exports cover support needs cleanly.

## Decisions

### 1. Tabbed `/admin` Layout & Batched User Summary Loading
- **Decision**:
  - Split `AdminScreen` (`?tab=users | keys | instance | ops`, defaulting to `users`) so the console stays fast and scannable instead of stacking 15 cards on one page.
  - Eliminate the N+1 `loadUserSettings(user.id)` loop in `loadAdminDashboardData()` (`src/app/(app)/admin/data.ts`) by batch-fetching `Setting`, `GoogleAccount`, `AgentSearch` counts, and paused `NotificationChannel` counts via `runUnscoped()` `findMany` / `groupBy` queries in `Promise.all`, plus client-side search (name/email) and role/status filter pills.

### 2. Full Global & Per-User Key, Scoring, OpenRouter, and Multi-Portal Parity
- **Decision**:
  - Replace the legacy single `globalJobSource` select in `/admin` (`Keys & Portals` tab) with multi-portal toggles over `BUILT_IN_PORTALS` + global custom portals, supporting `acceptedAt` consent for `ARBEITSAGENTUR`, global `keyPreference`, `aiTimeoutSeconds`, `openrouterDataCollection`, `openrouterScoringDataCollection`, and `"Test connection"` server actions running against `loadGlobalSettings()`.
  - Expand the per-user `"Manage BYOK keys"` drawer in `/admin` to expose `aiProvider` + `model` (defaulting `provider` sensibly when an admin sets a key for a user whose `provider` was `null`), `scorer` + `JEV`/`DECISIONS`/`OPENROUTER` keys, and per-portal keys.

### 3. Centralized Instance Settings, Encrypted Invite SMTP, & `DataSection` Fix
- **Decision**:
  - Add `smtpHost`, `smtpPort`, `smtpUser`, `smtpPassEnc` (encrypted under a dedicated `SMTP_KEY` secret context in `src/lib/secrets.ts`), and `smtpFrom` to `settingsSchema` (`src/lib/settings.ts`) and `GLOBAL_SETTING_KEYS` (`src/lib/auth/bootstrap.ts`). Update `sendInviteEmail` and `isSmtpConfigured` (`src/lib/auth/invite-email.ts`) to resolve global saved SMTP settings first, falling back to `env.DOSSIER_SMTP_*`, plus a `testInviteSmtp` `adminAction`.
  - Surface Google OAuth Client ID/Secret, Invite SMTP, Nightly Backups, `jobRetentionHours`, Update Checks, Telemetry, and DB size in `/admin?tab=instance` (while keeping convenience links from `/settings` for admins), and wrap the `"Keep task data for"` `DataRow` in `src/app/(app)/settings/data-section.tsx` inside `{isAdmin && ...}`.

### 4. `User.sessionVersion`, Lockout Clearing, Job Admin Actions, & Backup Downloads
- **Decision**:
  - Add `sessionVersion Int @default(0)` to `User` in `prisma/schema.prisma` (+ migration). Embed `sv: user.sessionVersion` in browser sessions (`src/lib/auth/session.ts`), print tokens (`src/lib/pdf/print-token.ts`), and MCP OAuth `stamp()` (`src/lib/connector/oauth.ts`), rejecting tokens when `claims.sv !== user.sessionVersion`. Add `revokeUserSessions` `adminAction` incrementing `sessionVersion`, and update `updateUserAccess` when `disabled: true` to also cancel queued/running jobs for that user.
  - Add `/admin?tab=ops` panels and `adminAction`s for:
    - **Background Jobs**: list active (`QUEUED`/`RUNNING`) and recent `FAILED` jobs across users (`runUnscoped`), with `adminCancelJob` and `adminRetryJob` executing inside `runWithUserId(job.userId, ...)`.
    - **Login Lockouts**: list active `LoginThrottle` rows (`blockedUntil > now` or `failures > 0`) with one-click `clearLoginThrottle({ key })` (supporting individual `ip:...`, `browser:...`, or `"*"`).
    - **Backups**: `runBackupNow({ userId? })` calling `runNightlyBackup()` or single-user `writeBackup("manual", now, userId)`, plus `listAdminBackups()` and an `ADMIN`-guarded download route `GET /api/admin/backups/[userId]/[file]` validating `safeDirId(userId)` and `^[a-z0-9._-]+\\.json$` filenames so path traversal is impossible.

## Risks / Trade-offs

- **[Risk] Pre-existing browser sessions before migration lack `sv` claim** → Treat missing `sv` in decoded session/MCP tokens as `0`, matching `sessionVersion = 0` default on existing `User` rows so zero active users are logged out on deploy until an admin explicitly clicks `Force sign-out`.
- **[Risk] Backup download memory spikes on large archives** → Stream files from disk via `createReadStream` / `Readable.toWeb` in `/api/admin/backups/[userId]/[file]` rather than buffering whole JSON files in memory.

## Migration Plan

1. Add Prisma migration for `User.sessionVersion` (`Int @default(0)`).
2. Implement batched `/admin` data loader, tabbed `/admin` console, encrypted global SMTP, `DataSection` fix, `sessionVersion` checks, and Ops actions/routes with unit + DB tests.
3. Run `yarn typecheck` and `yarn test` across the full suite.
