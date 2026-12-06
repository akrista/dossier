# Tasks

## 1. Schema & Tenant Scoping for Dual-Key Quotas

- [x] 1.1 Add `KeySource` (`USER` | `GLOBAL`), `AiUsage.keySource`, `PortalUsage`, `QuotaSnapshot`, and `User.globalQuotaOverride` to `prisma/schema.prisma` (+ Prisma migration), register `portalUsage` and `quotaSnapshot` across `src/lib/tenant-prisma.ts`, `src/lib/auth/bootstrap.ts`, `src/app/(app)/settings/actions.ts` (`deleteEverything`), `src/app/(app)/admin/actions.ts` (`deleteUser`), and `src/lib/jobs/retention.ts`, and verify tenant isolation in `src/lib/tenant-prisma.db.test.ts`.
- [x] 1.2 Add Zod schemas and setting keys for `byokQuotas` (per-user) and `globalPoolQuotas` + `defaultUserShareQuotas` (`GLOBAL_SETTING_KEYS` in `userId = ""`) in `src/lib/settings.ts` and `src/lib/auth/bootstrap.ts`; verify parsing and defaults in `src/lib/settings.test.ts`.

## 2. Pre-Flight Quota Enforcement, Key Attribution, & Upstream Telemetry

- [x] 2.1 Tag `AiConfig` (`src/lib/ai/config.ts`), `ScoringConfig` (`src/lib/scoring/config.ts`), and `JobSearchConfig` (`src/lib/job-search/config.ts`) candidates with `keySource`, implement `checkQuota` / `recordPortalUsage` in `src/lib/quotas/`, and wire pre-flight quota checks + `keySource` usage recording into `src/lib/ai/index.ts`, `src/lib/scoring/index.ts`, and `src/lib/job-search/find.ts` so exhausted primary legs fail over cleanly to permitted secondary legs; verify with failover quota tests in `src/lib/quotas/quotas.db.test.ts`.
- [x] 2.2 Capture HTTP rate-limit headers (`x-ratelimit-*`, `retry-after`) into `QuotaSnapshot` in `src/lib/portals/engine.ts` and built-in portal adapters, and implement cached `GET https://openrouter.ai/api/v1/key` balance refresh (5-minute TTL) in `src/lib/quotas/openrouter.ts`; verify with mocked HTTP unit tests in `src/lib/quotas/telemetry.test.ts`.

## 3. Privacy-Preserving User Quota UI & Admin Quota Console

- [x] 3.1 Implement `loadUserQuotaOverview()` (exposing personal BYOK usage/caps/snapshots, 24h Agent source slots, personal shared-key allowance, and binary `Global pool: Available / Exhausted` status while omitting global pool totals) and render quota summary cards + key-source filter on `/usage` (`src/app/(app)/usage/`) and inline quota strips + BYOK cap inputs in `Settings → AI provider`, `Settings → Scoring`, and `Settings → Job search`; verify with component and DB tests in `src/app/(app)/usage/usage-screen.test.tsx` and `src/app/(app)/settings/`.
- [x] 3.2 Extend `/admin` (`src/app/(app)/admin/data.ts`, `actions.ts`, and `admin-screen.tsx`) with global pool cap inputs, default and per-user shared-key quota overrides, live global `QuotaSnapshot` indicators, and per-user `GLOBAL` vs `USER` token and portal-search usage columns; verify in `src/app/(app)/admin/admin-screen.test.tsx` and `src/app/(app)/admin/actions.db.test.ts`.

## 4. Integration Verification

- [x] 4.1 Run `yarn typecheck` and `yarn test` across all unit and database test suites, confirming zero leakage of global pool totals in serialized non-admin payloads.

## Workflow follow-up

- Archive `add-quota-ledger-and-visibility` with `/opsx-archive` once implementation and tests are verified.
