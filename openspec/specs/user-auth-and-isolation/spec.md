# user-auth-and-isolation Specification

## Purpose

Provides multi-user authentication (`ADMIN` and `USER` roles), initial administrator bootstrapping, one-time invite acceptance, and strict per-user data isolation across Dossier's database, background jobs, and external integrations.

## Requirements

### Requirement: Multi-user credential authentication
The system SHALL authenticate users on `/login` using a unique case-insensitive identifier (email or username) and password, recording `lastSignInAt` on the `User` record and issuing an encrypted session cookie tied to that user's ID, role, `sessionVersion`, and password hash fingerprint.

#### Scenario: Valid user sign-in
- **WHEN** an active user submits a matching identifier and password on `/login`
- **THEN** the system updates `User.lastSignInAt` to the current timestamp, sets an encrypted session cookie carrying the user's `userId`, `role`, `sessionVersion`, and password fingerprint, resets login throttle counters for the IP, and redirects to the requested page or dashboard

#### Scenario: Disabled or non-existent user sign-in
- **WHEN** a visitor submits credentials for a disabled user, a non-existent identifier, or an incorrect password
- **THEN** the system increments the login throttle counter and returns the generic invalid-credentials error without revealing whether the account exists

#### Scenario: Password change invalidates prior sessions
- **WHEN** a user's password hash changes (by the user or by an administrator), an administrator increments `User.sessionVersion` (`Force sign-out`), or the user account is disabled
- **THEN** any previously issued session cookie, print token, or MCP OAuth token for that user with an older password fingerprint or `sessionVersion` is rejected on subsequent requests and redirects the visitor to `/login`

### Requirement: Initial administrator bootstrap and migration
The system SHALL automatically provision an initial `ADMIN` user from `DOSSIER_PASSWORD` and `DOSSIER_ADMIN_EMAIL` (defaulting to `"admin"`) when no users exist, assign pre-existing single-tenant data to that administrator, and idempotently reconcile orphaned `userId = ""` tenant rows on startup without overwriting existing per-user keys.

#### Scenario: First startup on an empty or migrating database
- **WHEN** the server starts or runs migrations and the `User` table has no rows
- **THEN** the system creates an active `ADMIN` user with `allowGlobalKeys = true` using `DOSSIER_PASSWORD` and assigns existing unscoped profile, application, theme, setting, and integration rows to that user

#### Scenario: Startup with orphaned root-bucket tenant rows
- **WHEN** the server starts on a multi-user database containing non-global tenant rows with `userId = ""`
- **THEN** the system idempotently deduplicates and reassigns those rows to their matching user (by profile email where unambiguous, else the initial `ADMIN` user) while preserving global settings and built-in themes

### Requirement: One-time invite link onboarding
The system SHALL allow an invited user with a valid, unexpired invite token to set their password and sign in without public self-registration, recording `lastSignInAt` on acceptance and storing password-reset tokens separately from administrator invite tokens.

#### Scenario: Accepting a valid invite token
- **WHEN** a visitor opens `/login/invite?token=<token>` with a valid, unexpired invite or reset token and submits a new password
- **THEN** the system saves the user's password hash, clears both invite and reset tokens so neither can be reused, sets `User.lastSignInAt` to the current timestamp, and starts an authenticated session

#### Scenario: Expired or invalid invite token
- **WHEN** a visitor opens or submits an expired or unknown invite or reset token
- **THEN** the system refuses password setup and displays an error instructing them to request a new reset link or ask an administrator for a new invite link

#### Scenario: Password reset request while an administrator invite is pending
- **WHEN** an unauthenticated visitor submits a password-reset request on `/login` for an account that still has an unexpired administrator invite token
- **THEN** the system issues a separate time-limited reset token without invalidating the administrator's pending 7-day invite token

### Requirement: Strict per-user data isolation
The system SHALL isolate all user-owned database records, child relational records, PDF print renders, held downloads, `/data` backup and download directories (created with `0700` directory and `0600` file permissions), MCP sessions, exports, imports, browser draft storage, and user settings by `userId` so each user can only access or mutate their own data plus built-in themes (`builtIn = true`).

#### Scenario: User queries or mutates data across async boundaries
- **WHEN** an authenticated user loads any `(app)` page (via SSR or client-side navigation), prints or downloads PDFs, runs Server Actions, connects Gmail/Calendar, uses the MCP connector, or exports/imports data
- **THEN** the active user's `userId` context is bound before any query executes, persists across all `await` boundaries, and restricts parent and child records exclusively to that user's `userId` plus shared built-in themes

#### Scenario: Background schedules execute per user
- **WHEN** background schedules or manual syncs run (job runner, finished-job and paste retention sweeper, Gmail inbox sync, nightly backups, daily job agent, portal catalog notifications, archive sweep, startups refresh)
- **THEN** each user's work executes within their own `userId` context, fair round-robin job dispatch, per-user Gmail interval gating, and fault-isolated backup loop so one user's load, interval, or failure never starves or skips another user

#### Scenario: Shared browser tab sign-out isolates unsaved application drafts
- **WHEN** User A starts an unsaved application draft on `/new`, signs out in the same browser tab, and User B signs in and opens `/new`
- **THEN** User B starts with an empty `/new` form and cannot see User A's unsaved browser draft

#### Scenario: Backup and download archives use owner-only filesystem permissions
- **WHEN** the system writes a backup JSON file under `/data/backups/<userId>/` or a PDF zip under `/data/downloads/<userId>/`
- **THEN** parent directories are created with mode `0700` and archive files are written with mode `0600` so other host users and processes cannot read them

### Requirement: Self-service account management
The system SHALL provide an authenticated `Settings → Account` section (`?section=account`) where any user can view their read-only login identifier (`email`/username), role, and key policy, update their own display name (`User.name`), and change their own password by providing their current password and a new password of at least 8 characters.

#### Scenario: User updates their own display name
- **WHEN** an authenticated user submits a new display name in `Settings → Account`
- **THEN** the system updates `User.name` for that user and immediately reflects the updated display name in the application sidebar

#### Scenario: User changes their own password with valid current password
- **WHEN** an authenticated user submits their matching current password and a valid new password in `Settings → Account`
- **THEN** the system updates `User.passwordHash`, re-issues a fresh session cookie for the active browser with the new password fingerprint so the user remains signed in, and invalidates any previously issued sessions on other browsers/devices

#### Scenario: User attempts to change password with wrong current password
- **WHEN** an authenticated user submits an incorrect current password in `Settings → Account`
- **THEN** the system rejects the password change with a clear error message and leaves `User.passwordHash` unchanged

#### Scenario: Login identifier is read-only for self-service
- **WHEN** a user views `Settings → Account` or invokes self-service account actions
- **THEN** the login identifier (`email`/username) is displayed as read-only and cannot be modified through self-service actions

### Requirement: User identity display in shell and About
The system SHALL prioritize `User.name` before `ProfileField.name` in both the application sidebar and Dashboard greeting, and SHALL display the user's login identifier and role in `Settings → About` while restricting server-wide database disk size and host backup paths to `ADMIN` users.

#### Scenario: Signed-in user with both account display name and resume profile name views sidebar
- **WHEN** an authenticated user has both `User.name` (e.g., `"Admin"`) and a resume `ProfileField` name (e.g., `"Jorge Thomas"`)
- **THEN** the sidebar displays `User.name` (`"Admin"`) and the Dashboard greeting uses the first name from `User.name`

#### Scenario: User with empty account display name falls back to resume profile name or email
- **WHEN** an authenticated user whose `User.name` is empty loads any signed-in page or `Settings → About`
- **THEN** the sidebar and Dashboard greeting fall back to their resume `ProfileField` name (or `User.email` in the sidebar if empty), and `Settings → About` omits server-wide database disk size for non-admin users

### Requirement: Fail-closed tenant boundary and cross-user ID protection
The system SHALL reject any tenant or child-record database operation when `userId` is empty outside an explicit unscoped administrative/global block, SHALL verify parent `userId` ownership before mutating child records or aborting jobs, and SHALL remap imported record IDs so cross-user imports never collide.

#### Scenario: Unbound tenant query fails closed
- **WHEN** code attempts to read or mutate a tenant-owned or child database record with an empty `userId` outside an explicit unscoped administrative/global block
- **THEN** the data layer throws an error instead of falling back to `userId = ""` or `ADMIN` privileges

#### Scenario: Cross-user child record or job ID access is rejected
- **WHEN** User A invokes an action or API route passing an application, document, version, note, interview, gap, skill, search, held PDF ID, or job ID owned by User B
- **THEN** the system denies or ignores the request without reading, modifying, aborting, or deleting User B's data or in-memory job state

#### Scenario: User exports or imports an archive without cross-user leakage or ID collisions
- **WHEN** User B calls `GET /api/export` or `POST /api/import` with an archive whose record IDs (or legacy `"first"` ID) already exist under User A
- **THEN** `/api/export` returns only User B's own records (including only User B's search finds and agent candidate links), and `/api/import` backs up to `/data/backups/<userB>/` and remaps imported IDs without colliding with User A

#### Scenario: MCP OAuth discovery and per-user tool execution
- **WHEN** an MCP client discovers OAuth metadata, registers a client, completes `/oauth/authorize` as an authenticated user with the connector enabled, and calls `/api/mcp`
- **THEN** OAuth discovery succeeds when at least one active user has enabled the connector, custom redirects are validated against the authorizing user, tokens carry `uid`, and `/api/mcp` runs strictly in that user's context

### Requirement: Outbound SSRF protection on user notification channels
The system SHALL prevent non-admin users (`role = USER`) from configuring, testing, or delivering `WEBHOOK`, `NTFY`, or `EMAIL` (SMTP) notification channels targeting loopback, link-local, cloud-metadata, or RFC1918 private-network addresses, while continuing to allow local/private targets for `ADMIN` users.

#### Scenario: Standard user configures or tests a private-network notification target
- **WHEN** an authenticated user with `role = USER` attempts to save, test, or trigger a webhook, ntfy server, or SMTP host resolving to a loopback, private, link-local, or metadata IP
- **THEN** the system rejects the target with a clear error message before opening any outbound connection to the internal host

#### Scenario: Administrator configures a self-hosted private-network notification target
- **WHEN** an authenticated user with `role = ADMIN` saves or tests a webhook, ntfy server, or SMTP host on a private LAN or Docker network
- **THEN** the system permits and delivers notifications to that target
