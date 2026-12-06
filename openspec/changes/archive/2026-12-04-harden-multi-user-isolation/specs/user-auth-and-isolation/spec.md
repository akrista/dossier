# Spec Delta

## MODIFIED Requirements

### Requirement: Initial administrator bootstrap and migration
The system SHALL automatically provision an initial `ADMIN` user from `DOSSIER_PASSWORD` and `DOSSIER_ADMIN_EMAIL` (defaulting to `"admin"`) when no users exist, assign pre-existing single-tenant data to that administrator, and idempotently reconcile orphaned `userId = ""` tenant rows on startup without overwriting existing per-user keys.

#### Scenario: First startup on an empty or migrating database
- **WHEN** the server starts or runs migrations and the `User` table has no rows
- **THEN** the system creates an active `ADMIN` user with `allowGlobalKeys = true` using `DOSSIER_PASSWORD` and assigns existing unscoped profile, application, theme, setting, and integration rows to that user

#### Scenario: Startup with orphaned root-bucket tenant rows
- **WHEN** the server starts on a multi-user database containing non-global tenant rows with `userId = ""`
- **THEN** the system idempotently deduplicates and reassigns those rows to their matching user (by profile email where unambiguous, else the initial `ADMIN` user) while preserving global settings and built-in themes

### Requirement: Strict per-user data isolation
The system SHALL isolate all user-owned database records, child relational records, PDF print renders, held downloads, `/data` backup and download directories, MCP sessions, exports, imports, and user settings by `userId` so each user can only access or mutate their own data plus built-in themes (`builtIn = true`).

#### Scenario: User queries or mutates data across async boundaries
- **WHEN** an authenticated user loads any `(app)` page (via SSR or client-side navigation), prints or downloads PDFs, runs Server Actions, connects Gmail/Calendar, uses the MCP connector, or exports/imports data
- **THEN** the active user's `userId` context is bound before any query executes, persists across all `await` boundaries, and restricts parent and child records exclusively to that user's `userId` plus shared built-in themes

#### Scenario: Background schedules execute per user
- **WHEN** background schedules or manual syncs run (job runner, finished-job and paste retention sweeper, Gmail inbox sync, daily job agent, portal catalog notifications, archive sweep, startups refresh)
- **THEN** each user's work executes within their own `userId` context and per-user concurrency lock so one user's active scan or sync never blocks or leaks state to another user

### Requirement: User identity display in shell and About
The system SHALL prioritize `User.name` before `ProfileField.name` in both the application sidebar and Dashboard greeting, and SHALL display the user's login identifier and role in `Settings → About` while restricting server-wide database disk size and host backup paths to `ADMIN` users.

#### Scenario: Signed-in user with both account display name and resume profile name views sidebar
- **WHEN** an authenticated user has both `User.name` (e.g., `"Admin"`) and a resume `ProfileField` name (e.g., `"Jorge Thomas"`)
- **THEN** the sidebar displays `User.name` (`"Admin"`) and the Dashboard greeting uses the first name from `User.name`

#### Scenario: User with empty account display name falls back to resume profile name or email
- **WHEN** an authenticated user whose `User.name` is empty loads any signed-in page or `Settings → About`
- **THEN** the sidebar and Dashboard greeting fall back to their resume `ProfileField` name (or `User.email` in the sidebar if empty), and `Settings → About` omits server-wide database disk size for non-admin users

## ADDED Requirements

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
