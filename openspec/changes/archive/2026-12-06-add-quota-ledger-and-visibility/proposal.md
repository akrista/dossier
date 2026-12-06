# Proposal

## Why

Users cannot see their remaining AI, scoring, or job-search quotas—whether they bring their own keys (BYOK) or share global instance keys—and administrators have no way to monitor per-user consumption, cap shared-key usage per user or globally, or distinguish requests billed to global keys from requests billed to personal BYOK keys.

## What Changes

- **Dual-key attribution and portal usage ledger**:
  - Extend `AiUsage` with `keySource` (`USER` | `GLOBAL`) so every AI and dedicated scoring request records whether it consumed the user's BYOK key or the instance's global key (including after automatic failover).
  - Add a `PortalUsage` model (`userId`, `portal`, `keySource`, `createdAt`) recording every dispatched job-search portal query, plus cached upstream rate-limit/balance snapshots (`QuotaSnapshot`) per `(userId, scope, provider)` so passive headers and balance checks survive across page loads without extra API calls.
- **Configurable shared-key and BYOK quota policies with failover enforcement**:
  - Allow administrators to configure **per-user shared-key caps** (e.g., daily/monthly AI tokens and portal searches per user on global keys, with per-user overrides) and **global server pool caps** (daily/monthly instance totals across all shared-key users).
  - Allow every user to configure optional **personal BYOK plan caps** (daily/monthly AI tokens, scoring calls, and per-portal search limits) in `Settings`.
  - Enforce quotas before dispatching AI, scoring, or job-search requests: if the primary leg (`USER` or `GLOBAL`) has reached its configured quota and a permitted secondary leg has remaining quota, automatically fail over to the secondary leg; otherwise return a clear quota-exhausted message naming when the window resets.
- **Hybrid live upstream telemetry (OpenRouter + HTTP rate-limit headers)**:
  - Query OpenRouter's key metadata endpoint (`GET /api/v1/key`, cached briefly) when OpenRouter is configured for AI or scoring to surface live `usage`, `limit`, and `limit_remaining` credits.
  - Passively capture upstream HTTP quota/rate-limit headers (such as RapidAPI/JSearch `x-ratelimit-requests-remaining`, `x-ratelimit-requests-limit`, `x-ratelimit-requests-reset`) on live portal and provider calls.
- **Privacy-preserving user quota UI & full admin usage visibility**:
  - Display clear quota meters on `/usage` and in `Settings → AI provider`, `Settings → Scoring`, and `Settings → Job search`:
    - **BYOK leg**: live upstream balance/remaining requests (when available), metered usage vs. optional user-set plan cap, plus the 24h Job Agent source-slot budget.
    - **Shared global leg** (when `allowGlobalKeys = true`): the user's **own** personal shared-key usage vs. per-user cap plus a **Global pool: Available / Exhausted** health badge—never exposing server-wide pool numbers or other users' consumption to non-admins.
  - Add an instance-wide and per-user AI/scoring/portal usage and quota dashboard for administrators in `/admin`.

## Capabilities

### New Capabilities
- `quota-and-usage-management`: Dual-key (`USER` vs `GLOBAL`) AI, scoring, and job-portal usage metering, passive upstream balance/header capture, per-user and global quota enforcement, and privacy-preserving user/admin quota views.

### Modified Capabilities
- `key-management-and-failover`: Integrate pre-flight quota checks into `[primary, secondary]` key selection so an exhausted primary quota fails over to a permitted secondary key before making an upstream call.
- `admin-management`: Allow administrators to view per-user and global `USER` vs `GLOBAL` token/search consumption and configure global pool caps plus default and per-user shared-key allowances.

## Impact

- **Database Schema**: `prisma/schema.prisma` (`KeySource` enum, `AiUsage.keySource`, `PortalUsage`, `QuotaSnapshot`, `User` optional quota override JSON)
- **Quota & Metering Core**: `src/lib/quotas/`, `src/lib/usage.ts`, `src/lib/usage-data.ts`, `src/lib/ai/index.ts`, `src/lib/scoring/index.ts`, `src/lib/job-search/find.ts`, `src/lib/portals/engine.ts`
- **User & Admin Screens**: `src/app/(app)/usage/`, `src/app/(app)/settings/`, `src/app/(app)/admin/`
