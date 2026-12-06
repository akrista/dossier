# Design

## Context

See `proposal.md` for motivation and `specs/` for behavioral requirements. Currently `AiUsage` (`prisma/schema.prisma`) stores `(userId, task, provider, model, inputTokens, outputTokens, createdAt)` without distinguishing `USER` vs `GLOBAL` credentials, job-portal searches have no usage ledger beyond the 10-entry rolling `agentRuns` setting, and upstream APIs vary widely: OpenRouter exposes `GET /api/v1/key`, RapidAPI/JSearch emits `x-ratelimit-*` HTTP headers, and OpenAI/Anthropic/Mistral/Jev expose no billing-balance endpoint to inference keys.

## Goals / Non-Goals

**Goals:**
- Attribute every AI, scoring, and job-portal call to `KeySource.USER` or `KeySource.GLOBAL`—accurately handling failover when leg 0 fails or is quota-exhausted and leg 1 answers.
- Enforce three independent quota tiers (`userByokQuota`, `userGlobalShareQuota`, and `globalPoolQuota`) before upstream dispatch while keeping non-admin views strictly privacy-preserving (personal share numbers + binary `Global pool: Available / Exhausted` badge).
- Combine local Dossier ledgers with passive HTTP rate-limit header capture and cached OpenRouter `/api/v1/key` credit lookups.

**Non-Goals:**
- Dollar-denominated billing invoices per model (token counts, request counts, and OpenRouter's native credit units remain authoritative without maintaining brittle third-party per-model price tables).

## Decisions

### 1. Schema Additions: `KeySource`, `AiUsage.keySource`, `PortalUsage`, `QuotaSnapshot`, & `User.globalQuotaOverride`
- **Decision**:
  - Add `enum KeySource { USER GLOBAL }` to `prisma/schema.prisma`.
  - Add `keySource KeySource @default(USER)` to `AiUsage` with composite index `@@index([keySource, createdAt])` and `@@index([userId, keySource, createdAt])` so both per-user and instance-wide global-pool sums execute via fast index scans.
  - Add `model PortalUsage` (`id`, `userId`, `portal`, `keySource`, `createdAt`, indexed on `[userId, portal, keySource, createdAt]` and `[portal, keySource, createdAt]`) recorded in `tenant-prisma.ts` (`TENANT_MODELS`).
  - Add `model QuotaSnapshot` (`userId` — `""` for global keys, `scope` e.g. `"ai:OPENROUTER"` or `"portal:JSEARCH"`, `remaining Float?`, `limit Float?`, `unit String`, `resetsAt DateTime?`, `raw Json?`, `updatedAt DateTime`, `@@id([userId, scope])`) to persist passive HTTP header and OpenRouter `/api/v1/key` readings without polling on every page render.
  - Add `globalQuotaOverride Json?` on `User` for per-user overrides of the instance's default `globalShareQuota` setting, and store `byokQuotas` in per-user `Setting` (`settingsSchema`) plus `globalPoolQuotas` / `defaultUserShareQuotas` in global `Setting` (`userId = ""`, added to `GLOBAL_SETTING_KEYS`).
- **Alternatives considered**:
  - *Storing portal search counts in JSON settings*: Settings rows require advisory locks under concurrent writes and cannot aggregate server-wide `GLOBAL` pool usage across users cleanly.

### 2. Pre-Flight Quota Gate Integrated into Failover Chains
- **Decision**:
  - Tag each candidate in `AiConfig` (`src/lib/ai/config.ts`), `ScoringConfig` (`src/lib/scoring/config.ts`), and `JobSearchConfig` (`src/lib/job-search/config.ts`) with `keySource: "USER" | "GLOBAL"`.
  - Before invoking leg `i` in `src/lib/ai/index.ts`, `src/lib/scoring/index.ts`, and `src/lib/job-search/find.ts`, call `checkQuota(userId, leg.keySource, target)`:
    - For `USER`: checks `userSettings.byokQuotas` against `AiUsage`/`PortalUsage` (`keySource = USER`) + cached upstream `0` remaining if non-expired.
    - For `GLOBAL`: checks **both** effective per-user share cap (`user.globalQuotaOverride ?? globalSettings.defaultUserShareQuotas`) against `(userId, keySource = GLOBAL)` **and** `globalSettings.globalPoolQuotas` against unscoped `(keySource = GLOBAL)` across all users + global `QuotaSnapshot`.
  - If leg `0` fails `checkQuota` and leg `1` exists and passes `checkQuota`, skip leg `0` without burning an upstream HTTP call and execute leg `1`, passing `leg.keySource` into `recordUsage` / `recordPortalUsage`.
- **Alternatives considered**:
  - *Checking quotas only in UI / Server Actions*: Background schedules (daily Job Agent, Gmail reply classification, Startups scoring) bypass UI actions and would overrun global pools unless enforced at the provider/portal dispatch layer.

### 3. Passive Header Capture + Cached OpenRouter `/api/v1/key` Probe
- **Decision**:
  - In `src/lib/portals/engine.ts` and `src/lib/job-search/jsearch.ts` / `adzuna.ts`, inspect response headers (`x-ratelimit-requests-remaining`, `x-ratelimit-requests-limit`, `x-ratelimit-requests-reset`, `x-ratelimit-remaining`, `retry-after`) after every response (including `429`s) and upsert `QuotaSnapshot` for `(leg.keySource === "GLOBAL" ? "" : userId, "portal:" + portalId)`.
  - Add `refreshOpenRouterQuotaIfStale(apiKey, ownerUserId, scope)` (5-minute TTL, 5-second timeout, never failing user pages if OpenRouter is unreachable) calling `GET https://openrouter.ai/api/v1/key` and storing `{ remaining: data.limit_remaining, limit: data.limit, usage: data.usage, unit: "credits" }` in `QuotaSnapshot`.

### 4. Privacy-Preserving View Models
- **Decision**:
  - Build a server-only `loadUserQuotaOverview()` returning:
    - `byok`: personal usage, user-configured caps, and personal `QuotaSnapshot`s + Job Agent 24h source-slot availability (` AGENT_MAX_SOURCE_REQUESTS_PER_DAY`).
    - `shared`: when `allowGlobalKeys` is true, `{ personalUsed, personalLimit, resetAt, globalPoolStatus: "available" | "exhausted" | "unconfigured" }`—strictly omitting `globalPoolUsed` and `globalPoolLimit` from the serialized client payload.
  - Render compact quota cards at the top of `/usage` (alongside a `All | Personal key | Shared global key` filter on the task table) and inline quota strips in `Settings → AI provider`, `Settings → Scoring`, and `Settings → Job search`, while `/admin` renders full global pool bars and per-user `GLOBAL` vs `USER` columns.

## Risks / Trade-offs

- **[Risk] Pre-flight token caps cannot know exact output tokens before an LLM call completes** → Gate pre-flight admission on `usedTokens < tokenCap` (allowing the final in-flight request that crosses the threshold to finish cleanly, then blocking subsequent calls until reset), matching standard LLM gateway behavior.
- **[Risk] Table growth on `PortalUsage`** → Prune `PortalUsage` rows older than 366 days in the existing retention timer (`src/lib/jobs/retention.ts`) while keeping current day/month/90d windows exact.

## Migration Plan

1. Add Prisma migration for `KeySource`, `AiUsage.keySource` (defaulting existing rows to `USER`, or `GLOBAL` where user had no BYOK key if desired—default `USER` is safe and non-destructive), `PortalUsage`, `QuotaSnapshot`, and `User.globalQuotaOverride`.
2. Register `portalUsage` and `quotaSnapshot` in `src/lib/tenant-prisma.ts`, `src/lib/auth/bootstrap.ts`, `deleteEverything`, and `deleteUser`.
3. Implement pre-flight quota checks, header/OpenRouter capture, `/usage` & `Settings` quota UI, and `/admin` quota controls + tests.
