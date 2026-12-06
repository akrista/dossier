# Spec Delta

## MODIFIED Requirements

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
The system SHALL isolate all user-owned database records, child relational records, PDF print renders, held downloads, `/data` backup and download directories, MCP sessions, exports, imports, browser draft storage, and user settings by `userId` so each user can only access or mutate their own data plus built-in themes (`builtIn = true`).

#### Scenario: User queries or mutates data across async boundaries
- **WHEN** an authenticated user loads any `(app)` page (via SSR or client-side navigation), prints or downloads PDFs, runs Server Actions, connects Gmail/Calendar, uses the MCP connector, or exports/imports data
- **THEN** the active user's `userId` context is bound before any query executes, persists across all `await` boundaries, and restricts parent and child records exclusively to that user's `userId` plus shared built-in themes

#### Scenario: Background schedules execute per user
- **WHEN** background schedules or manual syncs run (job runner, finished-job and paste retention sweeper, Gmail inbox sync, nightly backups, daily job agent, portal catalog notifications, archive sweep, startups refresh)
- **THEN** each user's work executes within their own `userId` context, fair round-robin job dispatch, per-user Gmail interval gating, and fault-isolated backup loop so one user's load, interval, or failure never starves or skips another user

#### Scenario: Shared browser tab sign-out isolates unsaved application drafts
- **WHEN** User A starts an unsaved application draft on `/new`, signs out in the same browser tab, and User B signs in and opens `/new`
- **THEN** User B starts with an empty `/new` form and cannot see User A's unsaved browser draft

## ADDED Requirements

### Requirement: Outbound SSRF protection on user notification channels
The system SHALL prevent non-admin users (`role = USER`) from configuring, testing, or delivering `WEBHOOK`, `NTFY`, or `EMAIL` (SMTP) notification channels targeting loopback, link-local, cloud-metadata, or RFC1918 private-network addresses, while continuing to allow local/private targets for `ADMIN` users.

#### Scenario: Standard user configures or tests a private-network notification target
- **WHEN** an authenticated user with `role = USER` attempts to save, test, or trigger a webhook, ntfy server, or SMTP host resolving to a loopback, private, link-local, or metadata IP
- **THEN** the system rejects the target with a clear error message before opening any outbound connection to the internal host

#### Scenario: Administrator configures a self-hosted private-network notification target
- **WHEN** an authenticated user with `role = ADMIN` saves or tests a webhook, ntfy server, or SMTP host on a private LAN or Docker network
- **THEN** the system permits and delivers notifications to that target
