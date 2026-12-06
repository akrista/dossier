# Spec Delta

## MODIFIED Requirements

### Requirement: Configurable key preference and automatic failover
When `allowGlobalKeys` is `true`, the system SHALL order user and global credentials by `keyPreference` (`USER_FIRST` or `GLOBAL_FIRST`) across AI, scoring, and job-search calls, skip any leg whose configured quota is exhausted, and retry once with the secondary leg on auth (`401`/`402`/`403`), quota (`429`), or unavailability (`503`/unreachable) errors.

#### Scenario: `USER_FIRST` uses user BYOK key then fails over to global key
- **WHEN** a user has `allowGlobalKeys = true`, effective preference `USER_FIRST`, a configured BYOK key, and a configured global key, and the user's BYOK key is out of configured BYOK quota or fails with an auth, quota (`429`), or provider error
- **THEN** the system executes or retries the request using the global key (provided the user's global share cap and global pool have remaining quota) and records the usage under `keySource = GLOBAL`

#### Scenario: `GLOBAL_FIRST` uses global key then fails over to user BYOK key
- **WHEN** a user has `allowGlobalKeys = true`, effective preference `GLOBAL_FIRST`, a configured global key, and a configured BYOK key, and the global key is out of per-user share / global pool quota or fails with an auth, quota (`429`), or provider error
- **THEN** the system executes or retries the request using the user's BYOK key and records the usage under `keySource = USER`

#### Scenario: `USER_FIRST` with no user BYOK key falls back to global key immediately
- **WHEN** a user has `allowGlobalKeys = true`, effective preference `USER_FIRST`, no BYOK key configured, and a global key is configured with available quota
- **THEN** the system executes the request directly with the global key

### Requirement: Key resolution transparency in user settings
The system SHALL display key priority (`USER_FIRST` vs `GLOBAL_FIRST`), personal BYOK quota, personal shared-key allowance, and binary global pool status in `Settings → AI provider`, `Settings → Scoring`, and `Settings → Job search` without marking global keys as `"set"` or leaking global portal fields or server pool totals to non-admins.

#### Scenario: User with `allowGlobalKeys = true` views AI or Job Search settings
- **WHEN** an authenticated user with `allowGlobalKeys = true` visits `Settings → AI provider`, `Settings → Scoring`, or `Settings → Job search`
- **THEN** the page displays their active key priority (`USER_FIRST` or `GLOBAL_FIRST`), personal key state, personal BYOK quota, personal shared-key allowance, and binary global pool status without reporting global fallback keys as `"set"` or exposing global pool totals
