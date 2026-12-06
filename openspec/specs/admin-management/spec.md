# admin-management Specification

## Purpose

Provides administrators (`role = ADMIN`) with an interface and server actions to manage user accounts, invitations, per-user key permissions and overrides, global API keys, key failover preferences, and instance-level settings.

## Requirements

### Requirement: Role-based access control for administration
The system SHALL restrict `/admin` routes, user/key management actions, and instance-level settings (nightly backups, update checks, announcements, telemetry, and Google OAuth client credentials) to `ADMIN` users, reading and writing instance settings in global scope (`userId = ""`) and writing backups under `/data/backups/<userId>/`.

#### Scenario: Non-admin user accesses admin route or action
- **WHEN** an authenticated user with `role = USER` navigates to `/admin`, invokes an admin-only Server Action, or opens `/settings` or `/welcome`
- **THEN** `/admin` and admin actions are denied with `403`/unauthorized, global Google client-secret forms are hidden, and host backup paths, server backup timestamps, and database disk sizes are omitted from non-admin responses

#### Scenario: Admin configures instance settings and nightly backups run
- **WHEN** an `ADMIN` user configures nightly backups, update checks, usage telemetry, or Google OAuth client credentials and the nightly backup schedule runs
- **THEN** those settings are stored in and read from `userId = ""`, non-admin page loads never suppress daily telemetry or update checks, and nightly backups write and prune isolated JSON files under `/data/backups/<userId>/` per active user

### Requirement: Admin user lifecycle management
The system SHALL allow an `ADMIN` user to list, create, update, reset credentials/invites for, and delete users (removing only the target user's records, active jobs, caches, and `/data/*/<userId>/` folders), protect the last active `ADMIN`, and scope `Delete everything` strictly to the caller's own records and `/data/*/<userId>/` folders.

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
- **WHEN** an administrator views the users list in `/admin`
- **THEN** each user entry displays their `lastSignInAt` status (or `"Never"`), creation date, and count of non-draft applications alongside their role and BYOK key status

#### Scenario: Admin deletes a user or runs Delete everything
- **WHEN** an administrator deletes User B in `/admin` or runs `Delete everything` on their own account in `Settings`
- **THEN** deleting User B aborts User B's jobs and removes User B's records, caches, and `/data/*/<userB>/` directories without touching other users, and `Delete everything` removes only the invoking user's own data and `/data/*/<callerId>/` files

#### Scenario: Protecting the last active administrator
- **WHEN** an administrator attempts to delete, disable, or demote the only remaining active `ADMIN` user
- **THEN** the system rejects the action with a clear error message

### Requirement: Admin management of global keys, priority policy, and per-user key overrides
The system SHALL allow an `ADMIN` user to configure or clear global AI, scoring (`JEV`, `DECISIONS`, `OPENROUTER`), and job-search keys, select a unified 3-option per-user key policy (`BYOK_ONLY`, `USER_FIRST`, `GLOBAL_FIRST`), and set or clear any user's BYOK keys without revealing stored plaintext secrets.

#### Scenario: Admin selects a user's key policy
- **WHEN** an administrator selects `User key only (BYOK required)`, `User key first (fallback to global)`, or `Global key first (fallback to user)` on a user card in `/admin`
- **THEN** the system atomically updates `allowGlobalKeys` and `keyPreference` (`false`/`null`, `true`/`USER_FIRST`, or `true`/`GLOBAL_FIRST` respectively), and users with `allowGlobalKeys = true` and `keyPreference = null` default to `USER_FIRST`

#### Scenario: Admin clears a stored global key
- **WHEN** an administrator sets or clears a global AI, scoring, JSearch, or Adzuna key in `/admin`
- **THEN** the stored encrypted global key in `userId = ""` is updated or removed and the Admin UI updates its key state accordingly

#### Scenario: Admin sets or clears a specific user's BYOK key
- **WHEN** an administrator assigns or clears an AI or job-search key for a target user in the Admin panel
- **THEN** the target user's encrypted key setting is updated or removed, and the Admin UI reflects whether the user has a key configured without displaying the secret value
