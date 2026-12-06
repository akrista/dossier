# Tasks

## 1. Session Revocation, Lockout Controls, & `DataSection` Fix

- [x] 1.1 Add `sessionVersion Int @default(0)` to `User` in `prisma/schema.prisma` (+ Prisma migration) and validate `sv === user.sessionVersion` (defaulting missing legacy `sv` to `0`) across `src/lib/auth/session.ts`, `src/lib/pdf/print-token.ts`, `src/lib/pdf/print-access.ts`, and `src/lib/connector/oauth.ts`; verify forced sign-out invalidates browser, print, and MCP tokens in `src/lib/auth/session-cookie.test.ts` and `src/lib/connector/oauth.db.test.ts`.
- [x] 1.2 Hide the `Keep task data for` (`jobRetentionHours`) `DataRow` from non-admin users in `src/app/(app)/settings/data-section.tsx` (`{isAdmin && ...}`) and cancel queued/running user jobs when disabling a user in `updateUserAccess` (`src/app/(app)/admin/actions.ts`); verify in `src/app/(app)/settings/` and `src/app/(app)/admin/actions.db.test.ts`.

## 2. Encrypted Invite SMTP & Centralized Instance Settings

- [x] 2.1 Add `SMTP_KEY` secret context (`src/lib/secrets.ts`) and global SMTP setting keys (`smtpHost`, `smtpPort`, `smtpUser`, `smtpPassEnc`, `smtpFrom`) in `src/lib/settings.ts` and `GLOBAL_SETTING_KEYS` (`src/lib/auth/bootstrap.ts`), update `src/lib/auth/invite-email.ts` to prefer saved global SMTP settings before `env.DOSSIER_SMTP_*`, and add `saveAdminInstanceSettings` + `testInviteSmtp` in `src/app/(app)/admin/actions.ts`; verify with unit and DB tests in `src/lib/auth/invite-email.test.ts` and `src/app/(app)/admin/actions.db.test.ts`.

## 3. Full `/admin` Key/Portal Parity & Batched User Health Loader

- [x] 3.1 Refactor `loadAdminDashboardData()` in `src/app/(app)/admin/data.ts` to batch-load user settings, scoring key states, custom portal states, `GoogleAccount` sync health, `AgentSearch` counts, and paused `NotificationChannel` counts without N+1 queries; verify in `src/app/(app)/admin/actions.db.test.ts`.
- [x] 3.2 Upgrade `saveGlobalKeySettings`, `setUserApiKeys`, and `/admin` (`admin-screen.tsx`) to a tabbed layout (`Users`, `Keys & Portals`, `Instance Settings`, `Operations & Security`) with user search/filtering, global `keyPreference`, `aiTimeoutSeconds`, OpenRouter `data_collection` policies, multi-portal toggles + Bundesagentur consent + custom portal keys, `"Test connection"` actions, and full per-user `aiProvider`/model/scoring/portal BYOK controls; verify in `src/app/(app)/admin/admin-screen.test.tsx`.

## 4. Admin Operations: Jobs Monitor, Lockout Unlock, & Backup Downloads

- [x] 4.1 Implement `adminCancelJob`, `adminRetryJob`, `clearLoginThrottle`, `revokeUserSessions`, and `runBackupNow` in `src/app/(app)/admin/actions.ts`, plus streamed `ADMIN`-only backup downloads at `src/app/api/admin/backups/[userId]/[file]/route.ts` with strict `safeDirId` and filename validation, and wire all controls into `/admin?tab=ops`; verify with route and DB tests in `src/app/(app)/admin/actions.db.test.ts` and `src/app/api/admin/backups/route.test.ts`.

## 5. End-to-End Verification

- [x] 5.1 Run `yarn typecheck` and `yarn test` across the entire repository to verify all unit, component, and database suites pass.

## Workflow follow-up

- Archive `unify-admin-console-and-ops` with `/opsx-archive` once implementation and tests are verified.
