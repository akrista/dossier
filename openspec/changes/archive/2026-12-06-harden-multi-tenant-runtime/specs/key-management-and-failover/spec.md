# Spec Delta

## MODIFIED Requirements

### Requirement: Configurable key preference and automatic failover
When `allowGlobalKeys` is `true`, the system SHALL order user and global credentials by effective `keyPreference` (`USER_FIRST` or `GLOBAL_FIRST`) across AI, scoring (`JEV`, `DECISIONS`, `OPENROUTER`), and job-search calls, falling back when primary is unset and retrying once on auth (`401`/`402`/`403`), quota (`429`), or unavailability (`503`/unreachable) errors.

#### Scenario: `USER_FIRST` uses user BYOK key then fails over to global key
- **WHEN** a user has `allowGlobalKeys = true`, effective preference `USER_FIRST`, a configured BYOK key, and a configured global key, and the user's BYOK key fails with an auth, quota (`429`), or provider error on an AI, scoring, or job-search call
- **THEN** the system retries the AI, scoring, or job-search request using the global key and returns the result if the global key succeeds

#### Scenario: `GLOBAL_FIRST` uses global key then fails over to user BYOK key
- **WHEN** a user has `allowGlobalKeys = true`, effective preference `GLOBAL_FIRST`, a configured global key, and a configured BYOK key, and the global key fails with an auth, quota (`429`), or provider error on an AI, scoring, or job-search call
- **THEN** the system retries the request using the user's BYOK key and returns the result if the user's key succeeds

#### Scenario: `USER_FIRST` with no user BYOK key falls back to global key immediately
- **WHEN** a user has `allowGlobalKeys = true`, effective preference `USER_FIRST`, no BYOK key configured, and a global key is configured
- **THEN** the system executes the request directly with the global key
