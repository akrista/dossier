# Spec Delta

## MODIFIED Requirements

### Requirement: Per-user global key authorization (`allowGlobalKeys`)
The system SHALL enforce `allowGlobalKeys` across AI, scoring, and job-search credentials, block environment/global fallbacks when `allowGlobalKeys` is `false`, and prevent non-admin users from probing local AI servers or connecting AI providers to loopback, link-local, metadata, or private-network addresses.

#### Scenario: User with `allowGlobalKeys = false` has no BYOK key
- **WHEN** a user with `allowGlobalKeys = false` has not configured their own key and triggers an AI task, paid scoring call, or paid job-search query
- **THEN** the system blocks the call and prompts the user to configure their own API key in Settings

#### Scenario: User with `allowGlobalKeys = false` has a BYOK key
- **WHEN** a user with `allowGlobalKeys = false` has configured their own key and triggers an AI task, scoring call, or job-search query
- **THEN** the system executes the request using only the user's own key and does not fall back to global keys if the request fails

#### Scenario: Non-admin user configures or probes a private or local AI address
- **WHEN** a user with `role = USER` attempts to probe local AI servers (`LOCAL` / `LMSTUDIO`) or save/test/invoke an AI `baseUrl` resolving to loopback, link-local, metadata, or private-network IPs
- **THEN** the system rejects the request before opening any network connection to the internal host

### Requirement: Key resolution transparency in user settings
The system SHALL display a clear notice in `Settings → AI provider`, `Settings → Scoring`, and `Settings → Job search` showing whether BYOK is required or global fallback is active (`USER_FIRST` vs `GLOBAL_FIRST`), without marking global keys as user-removable `"set"` keys or leaking global plaintext portal fields to non-admins.

#### Scenario: User with `allowGlobalKeys = true` views AI or Job Search settings
- **WHEN** an authenticated user with `allowGlobalKeys = true` visits `Settings → AI provider`, `Settings → Scoring`, or `Settings → Job search`
- **THEN** the page displays their active key priority (`USER_FIRST` or `GLOBAL_FIRST`) and personal key state without reporting global fallback keys as `"set"` or serializing global plaintext portal field values to non-admin users
