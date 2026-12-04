# user-auth-and-isolation Specification Delta

## MODIFIED Requirements

### Requirement: Strict per-user data isolation
The system SHALL isolate all user-owned profile, application, document, job-search, agent, startup, Google, Claude connector, background job, and user-setting records by `userId` so each user can only read, modify, export, or import their own data, while keeping built-in themes (`builtIn = true`) readable by all authenticated users. Request-scoped user context established during session verification or Server Action execution SHALL persist across all asynchronous `await` boundaries within the request.

#### Scenario: User queries or mutates data across async boundaries
- **WHEN** an authenticated user views pages, runs Server Actions, connects Gmail/Calendar, uses the Claude MCP connector, or exports/imports data
- **THEN** the active user's `userId` context persists after `getSession()` / `verifySession()` resolves, and only records belonging to that user's `userId` (plus shared built-in themes) are returned or modified

#### Scenario: Background schedules execute per user
- **WHEN** background schedules run (job runner, Gmail inbox sync, daily job agent, startups refresh)
- **THEN** each task executes within the owning user's context using that user's profile, settings, and key resolution rules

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
The system SHALL display the signed-in user's identity in the application sidebar (prioritizing the account display name `User.name` first, then falling back to the resume profile name `ProfileField.name`, `User.email`, and `"New user"`) and in `Settings → About` (showing the user's `email`/username and role).

#### Scenario: Signed-in user with both account display name and resume profile name views sidebar
- **WHEN** an authenticated user has both `User.name` (e.g., `"Admin"`) and a resume `ProfileField` name (e.g., `"Jorge Thomas"`)
- **THEN** the sidebar displays `User.name` (`"Admin"`) rather than the resume profile name

#### Scenario: User with empty account display name falls back to resume profile name or email
- **WHEN** an authenticated user whose `User.name` is empty loads any signed-in page or `Settings → About`
- **THEN** the sidebar falls back to their resume `ProfileField` name, or `User.email` if the resume name is also empty, and `Settings → About` displays their sign-in identifier and role
