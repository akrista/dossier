# Spec Delta

## MODIFIED Requirements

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
