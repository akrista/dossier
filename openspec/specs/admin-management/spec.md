# admin-management Specification

## Purpose

Provides administrators (`role = ADMIN`) with an interface and server actions to manage user accounts, invitations, per-user key permissions and overrides, global API keys, key failover preferences, and instance-level settings.

## Requirements

### Requirement: Role-based access control for administration
The system SHALL restrict `/admin` routes, user/key management actions, and instance-level settings (nightly backups, `jobRetentionHours`, update checks, announcements, telemetry, invite SMTP, and Google OAuth client credentials) to `ADMIN` users in global scope (`userId = ""`), hiding admin-only controls from non-admins.

#### Scenario: Non-admin user accesses admin route or action
- **WHEN** an authenticated user with `role = USER` navigates to `/admin`, invokes an admin-only Server Action, or opens `/settings` or `/welcome`
- **THEN** `/admin` and admin actions are denied with `403`/unauthorized, global Google client-secret forms and `Keep task data for` (`jobRetentionHours`) are hidden, and host backup paths, server backup timestamps, and database disk sizes are omitted from non-admin responses

#### Scenario: Admin configures instance settings and nightly backups run
- **WHEN** an `ADMIN` user configures nightly backups, `jobRetentionHours`, invite SMTP, update checks, usage telemetry, or Google OAuth client credentials in `/admin` and the nightly backup schedule runs
- **THEN** those settings are stored in and read from `userId = ""` (falling back to `DOSSIER_*` env vars when unset), invite emails use the saved SMTP settings immediately, and nightly backups write isolated JSON files under `/data/backups/<userId>/` per active user

### Requirement: Admin user lifecycle management
The system SHALL allow an `ADMIN` user to search, filter, list, create, update, reset credentials/invites for, force sign-out (`sessionVersion`), enable/disable, and delete users (removing only the target user's records, active jobs, caches, and `/data/*/<userId>/` folders), protect the last active `ADMIN`, and scope `Delete everything` to the caller's own data.

#### Scenario: Admin creates a user with an invite link or initial password
- **WHEN** an administrator creates a user with an email/username, role, key policy (`User key only (BYOK required)`, `User key first (fallback to global)`, or `Global key first (fallback to user)`), and either a direct password or invite option
- **THEN** the system creates the `User` record with the corresponding `allowGlobalKeys` and `keyPreference` values and returns the one-time invite URL (if requested) for the administrator to share

#### Scenario: Admin updates a user's login identifier or display name
- **WHEN** an administrator updates a user's `email`/username to a unique identifier or updates their `name` in `/admin`
- **THEN** the system saves the normalized identifier and display name on the `User` record, or rejects the update if another user already uses that identifier

#### Scenario: Admin directly resets a user's password or revokes a pending invite
- **WHEN** an administrator sets a new password for a user or revokes an unaccepted invite link in `/admin`
- **THEN** the system updates the user's `passwordHash` (if a password was provided) and clears `inviteTokenHash` and `inviteExpiresAt` so any prior invite link can no longer be used

#### Scenario: Admin views per-user activity and application counts
- **WHEN** an administrator views or filters the users list in `/admin` by search query, role, or status
- **THEN** each matching user entry displays their `lastSignInAt` status (or `"Never"`), creation date, non-draft application count, BYOK key states (AI, scoring, and portals), Job Agent status, Google sync health, and paused notification channel count

#### Scenario: Admin forces sign-out or disables a user
- **WHEN** an administrator clicks `Force sign-out` on a user in `/admin` or disables the user
- **THEN** `Force sign-out` increments `User.sessionVersion` to invalidate all active browser, print, and MCP tokens without changing their password, and disabling a user aborts any queued or running background jobs owned by that user

#### Scenario: Admin deletes a user or runs Delete everything
- **WHEN** an administrator deletes User B in `/admin` or runs `Delete everything` on their own account in `Settings`
- **THEN** deleting User B aborts User B's jobs and removes User B's records, caches, and `/data/*/<userB>/` directories without touching other users, and `Delete everything` removes only the invoking user's own data and `/data/*/<callerId>/` files

#### Scenario: Protecting the last active administrator
- **WHEN** an administrator attempts to delete, disable, or demote the only remaining active `ADMIN` user
- **THEN** the system rejects the action with a clear error message

### Requirement: Admin management of global keys, priority policy, and per-user key overrides
The system SHALL allow an `ADMIN` user in `/admin` to configure, test, or clear global AI, scoring, OpenRouter `data_collection`, and multi-portal job-search settings (including default `keyPreference`, BA consent, and custom portal keys), set per-user 3-option key policies, and manage any user's full BYOK keys without revealing plaintext secrets.

#### Scenario: Admin selects a user's key policy
- **WHEN** an administrator updates the global default `keyPreference` or selects `User key only (BYOK required)`, `User key first (fallback to global)`, or `Global key first (fallback to user)` on a user card in `/admin`
- **THEN** the system saves the global default or atomically updates `allowGlobalKeys` and `keyPreference` (`false`/`null`, `true`/`USER_FIRST`, or `true`/`GLOBAL_FIRST` respectively)

#### Scenario: Admin clears a stored global key
- **WHEN** an administrator sets, tests, or clears global AI, scoring, OpenRouter policy, or multi-portal job-search settings/keys in `/admin`
- **THEN** the stored global configuration in `userId = ""` is updated or removed without turning off other enabled portals, and `Test connection` validates connectivity against the saved global configuration

#### Scenario: Admin sets or clears a specific user's BYOK key
- **WHEN** an administrator assigns or clears an AI provider/model/key, scoring key, or job-search portal key for a target user in `/admin`
- **THEN** the target user's encrypted key and provider setting are updated or removed so the key works immediately without displaying the secret value

### Requirement: Admin management of global pool caps, per-user shared quotas, and usage analytics
The system SHALL allow an `ADMIN` user in `/admin` to view instance-wide and per-user AI, scoring, and job-portal usage split by `USER` (BYOK) vs `GLOBAL` (shared) keys, view live global upstream quota snapshots, and configure global server pool caps plus default and per-user shared-key quota overrides.

#### Scenario: Admin configures global pool caps and default per-user shared-key allowances
- **WHEN** an administrator saves global daily/monthly AI token or portal-search pool caps and default per-user shared-key caps in `/admin`
- **THEN** the system persists those limits in global settings (`userId = ""`), immediately enforces them on `keySource = GLOBAL` requests, and updates the global pool availability status

#### Scenario: Admin sets a custom shared-key quota override for a specific user
- **WHEN** an administrator sets or clears a per-user shared-key token or portal-search cap on a user card in `/admin`
- **THEN** that user's `keySource = GLOBAL` allowance uses the override instead of the instance default while keeping `BYOK` (`keySource = USER`) usage unrestricted by shared caps

#### Scenario: Admin inspects per-user and global usage breakdown
- **WHEN** an administrator opens `/admin`
- **THEN** `/admin` displays total global pool usage vs. global caps (plus live OpenRouter/portal header balances when available) and each user's `GLOBAL` and `USER` token and portal-search counts for the active period

### Requirement: Admin operational controls for jobs, login lockouts, and backups
The system SHALL provide `/admin` panels and server actions allowing an `ADMIN` user to inspect, cancel, or retry background `Job`s across all users, view and clear active `LoginThrottle` blocks (per-IP and global `*`), trigger immediate per-user or instance-wide backups, and download existing backup archives from `/data/backups/<userId>/`.

#### Scenario: Admin inspects and cancels or retries a user's background job
- **WHEN** an administrator views active or recently failed jobs in `/admin` and clicks `Cancel` on a queued/running job or `Retry` on a failed job
- **THEN** the job runner aborts or re-enqueues that job under the owning user's context and updates `/admin`

#### Scenario: Admin clears an active IP or global login lockout
- **WHEN** `/login` rate-limiting has blocked a client IP or the global `"*"` counter and an administrator clicks `Unlock` in `/admin`
- **THEN** the corresponding `LoginThrottle` record is cleared so affected browsers can sign in immediately without restarting the server

#### Scenario: Admin triggers a manual backup or downloads a user's backup archive
- **WHEN** an administrator triggers `Run backup now` or requests a backup file for a user in `/admin`
- **THEN** `Run backup now` writes fresh per-user JSON backups under `/data/backups/<userId>/`, and downloading streams the requested archive only to authenticated `ADMIN` callers after path-traversal validation
