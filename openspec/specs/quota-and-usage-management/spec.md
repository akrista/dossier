# quota-and-usage-management Specification

## Purpose

Tracks AI, scoring, and job-portal usage by credential source (`USER` BYOK vs `GLOBAL` shared keys), captures live upstream balance/rate-limit telemetry where supported, enforces configurable per-user and global quotas with automatic failover, and presents clear, privacy-preserving quota availability to users and administrators.

## Requirements

### Requirement: Dual-key attribution for AI, scoring, and job-portal usage
The system SHALL record every answered AI request, dedicated scoring call, and dispatched job-portal search with its `userId`, provider/portal identifier, and `keySource` (`USER` when executed with the user's BYOK key, or `GLOBAL` when executed with an administrator-managed global or environment key, including after automatic failover).

#### Scenario: User request succeeds on personal BYOK key
- **WHEN** an authenticated user runs an AI task, scoring call, or job-portal search that succeeds using their own configured BYOK key
- **THEN** the system records the token or search usage under that `userId` with `keySource = USER`

#### Scenario: `USER_FIRST` request fails over to global key
- **WHEN** an authenticated user with `allowGlobalKeys = true` and `USER_FIRST` runs a request whose personal BYOK key fails (or is out of personal quota) and succeeds on the global key
- **THEN** the system records the answered usage under that `userId` with `keySource = GLOBAL`

### Requirement: Hybrid BYOK quota tracking and upstream telemetry
The system SHALL combine passive upstream quota telemetry—querying OpenRouter's key credit endpoint (`/api/v1/key`) when OpenRouter is active and recording HTTP rate-limit headers (`x-ratelimit-*`) from job-search portals and providers—with optional user-configured personal plan caps (daily or monthly AI tokens and portal searches) so BYOK users can view remaining quotas even for providers that do not expose billing balances via API.

#### Scenario: OpenRouter or RapidAPI/JSearch key reports live remaining quota
- **WHEN** a user configures an OpenRouter key or runs a portal search returning `x-ratelimit-requests-remaining` / `x-ratelimit-requests-limit` headers
- **THEN** the system caches the upstream quota snapshot for that key scope and displays the live remaining credits or requests alongside its reset window

#### Scenario: Provider without a balance API uses user-configured BYOK plan cap
- **WHEN** a user configures a personal plan cap (e.g., monthly tokens for OpenAI/Anthropic or daily/monthly searches for Adzuna/JSearch) in `Settings`
- **THEN** the system computes remaining BYOK quota by subtracting `keySource = USER` usage within the current UTC day/month window from the user's configured cap

### Requirement: Shared global key quotas and privacy-preserving user visibility
The system SHALL allow administrators to configure default and per-user shared-key allowances (`keySource = GLOBAL` daily/monthly tokens and portal searches) plus instance-wide global pool caps, SHALL enforce both limits before using a global key, and SHALL show non-admin users only their own personal shared-key allowance plus a binary `Global pool: Available / Exhausted` status badge without revealing server-wide pool totals or other users' usage.

#### Scenario: User with global key access views `/usage` or `Settings`
- **WHEN** a non-admin user with `allowGlobalKeys = true` opens `/usage`, `Settings → AI provider`, `Settings → Scoring`, or `Settings → Job search`
- **THEN** the page displays their personal shared-key usage against their per-user allowance (if set), a `Global pool: Available` or `Global pool: Exhausted` badge, and their personal BYOK quota/Agent 24h source-slot status—without exposing global pool limits or other users' consumption

#### Scenario: Exhausted primary quota fails over to secondary key or blocks cleanly
- **WHEN** a user triggers an AI, scoring, or job-search call and their primary leg (`USER` or `GLOBAL`) has reached its configured quota cap
- **THEN** the system automatically uses the secondary leg if permitted and within quota, or blocks the request before calling the upstream API with a clear message naming which quota was reached and when it resets
