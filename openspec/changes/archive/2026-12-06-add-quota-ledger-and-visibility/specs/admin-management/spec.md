# Spec Delta

## ADDED Requirements

### Requirement: Admin management of global pool caps, per-user shared quotas, and usage analytics
The system SHALL allow an `ADMIN` user in `/admin` to view instance-wide and per-user AI, scoring, and job-portal usage split by `USER` (BYOK) vs `GLOBAL` (shared) keys, view live global upstream quota snapshots, and configure global server pool caps plus default and per-user shared-key quota overrides.

#### Scenario: Admin configures global pool caps and default per-user shared-key allowances
- **WHEN** an administrator saves global daily/monthly AI token or portal-search pool caps and default per-user shared-key caps in `/admin`
- **THEN** the system persists those limits in global settings (`userId = ""`), immediately enforces them on `keySource = GLOBAL` requests, and updates the global pool availability status

#### Scenario: Admin sets a custom shared-key quota override for a specific user
- **WHEN** an administrator sets or clears a per-user shared-key token or portal-search cap on a user card in `/admin`
- **THEN** that user's `keySource = GLOBAL` allowance uses the override instead of the instance default while keeping `BYOK` (`keySource = USER`) usage unrestricted by shared caps

#### Scenario: Admin inspects per-user and global usage breakdown
- **WHEN** an administrator opens `/admin`
- **THEN** `/admin` displays total global pool usage vs. global caps (plus live OpenRouter/portal header balances when available) and each user's `GLOBAL` and `USER` token and portal-search counts for the active period
