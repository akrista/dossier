# key-management-and-failover Specification

## Purpose

Governs how AI provider keys and job-search API keys are stored per user (BYOK) and globally (Admin), how per-user global key permission (`allowGlobalKeys`) and priority (`USER_FIRST` vs `GLOBAL_FIRST`) are evaluated, and how requests automatically fail over between user and global keys.

## Requirements

### Requirement: Per-user BYOK key storage
The system SHALL allow every authenticated user to configure, test, and remove their own encrypted AI provider key (`apiKeyEnc`) and job-search keys (`jsearchKeyEnc`, `adzunaKeyEnc`, `adzunaAppId`) in Settings without exposing or altering any other user's keys or the global keys.

#### Scenario: User saves their own API key
- **WHEN** a user saves an AI provider key or job-search key in Settings
- **THEN** the system encrypts the key with `DOSSIER_SECRET` and stores it in that user's own settings scope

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
