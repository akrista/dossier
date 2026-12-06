# Spec Delta

## MODIFIED Requirements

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
