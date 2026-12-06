# Proposal

## Why

Administrators currently cannot manage the full application from `/admin`: instance-wide controls are scattered across three sections of `/settings` and `.env`-only variables, `/admin` omits backend-supported key/portal/OpenRouter controls, `Settings → Data` exposes an admin-only `jobRetentionHours` control to regular users (failing with `Forbidden`), and operators have zero UI to inspect/cancel background jobs, clear login lockouts, revoke user sessions without resetting passwords, or trigger/download per-user backups.

## What Changes

- **Complete key, scoring, OpenRouter, and multi-portal parity in `/admin`**:
  - Expose global default `keyPreference` (`USER_FIRST` vs `GLOBAL_FIRST`), OpenRouter `data_collection` policies (`openrouterDataCollection`, `openrouterScoringDataCollection`), `aiTimeoutSeconds`, multi-portal enablement toggles, Bundesagentur für Arbeit consent (`acceptedAt`), custom portal keys, and `"Test connection"` actions in `/admin`.
  - Expose full per-user BYOK overrides in `/admin` (`aiProvider`, `model`, `scorer`, `typesafeKey`, `decisionsKey`, `openrouterScoringKey`, custom portal keys) so keys assigned by an admin work immediately without manual user setup.
- **Consolidated instance settings, UI-configurable invite SMTP, and `DataSection` bug fix**:
  - Centralize instance-level configuration inside `/admin` (Google OAuth Client ID/Secret, Nightly Backups toggle + status, `"Keep task data for"` `jobRetentionHours`, Daily Update Checks + `"Check now"`, Usage Telemetry toggle, and DB/storage summary), linking to `/admin` from `/settings` for admins and hiding `jobRetentionHours` from non-admin users in `src/app/(app)/settings/data-section.tsx`.
  - Allow administrators to configure and test instance SMTP settings (`smtpHost`, `smtpPort`, `smtpUser`, `smtpPassEnc`, `smtpFrom`) in `/admin` (falling back to `DOSSIER_SMTP_*` env vars when unset) so invite and password-reset emails can be managed without container restarts.
- **Operational & security management in `/admin` (Jobs, Schedules, Lockouts, Sessions, Backups, User Search)**:
  - **Jobs & Schedules monitor**: View queued, running, and recently failed `Job`s across users with cancel/retry controls, plus per-user health indicators for recurring `AgentSearch`, `GoogleAccount` sync errors, and paused `NotificationChannel`s.
  - **Login lockouts & session revocation**: View active `LoginThrottle` blocks (IPs and global `*`) with one-click unlock, and add `User.sessionVersion` so administrators can **Force sign-out** a user's browser and MCP sessions without changing their password or disabling their account.
  - **Backup management & user search**: Add `"Run backup now"` (instance-wide or single-user), list/download `/data/backups/<userId>/` JSON archives from `/admin`, and add instant search and role/status filtering on the `/admin` users list.

## Capabilities

### New Capabilities
<!-- None -->

### Modified Capabilities
- `admin-management`: Expand `/admin` into a unified instance console covering full global/BYOK key & multi-portal parity, centralized instance settings, UI-managed invite SMTP, background job & schedule monitoring, login-lockout clearing, passwordless session revocation, manual backup trigger/download, and user search/filtering.
- `user-auth-and-isolation`: Enforce `User.sessionVersion` across browser session cookies, print tokens, and MCP OAuth tokens so forced session revocation invalidates active tokens immediately, and hide the global `jobRetentionHours` selector from non-admin users in `Settings → Data`.

## Impact

- **Schema & Auth**: `prisma/schema.prisma` (`User.sessionVersion`), `src/lib/auth/session.ts`, `src/lib/connector/oauth.ts`, `src/lib/auth/invite-email.ts`, `src/lib/auth/login-throttle.ts`, `src/lib/auth/bootstrap.ts`
- **Admin Console**: `src/app/(app)/admin/page.tsx`, `src/app/(app)/admin/data.ts`, `src/app/(app)/admin/actions.ts`, `src/app/(app)/admin/admin-screen.tsx`, `src/app/api/admin/backups/`
- **Settings Cleanup**: `src/app/(app)/settings/data-section.tsx`, `src/app/(app)/settings/google-section.tsx`, `src/app/(app)/settings/about-section.tsx`
