import "server-only";

import { AiProvider, KeyPreference, KeySource } from "@/generated/prisma/enums";
import { AGENT_MAX_SOURCE_REQUESTS_PER_DAY } from "@/lib/agent/limits";
import { sourceRequestsInPastDay } from "@/lib/agent/runs";
import { decryptApiKey } from "@/lib/ai/api-key";
import { getUserContext, runUnscoped } from "@/lib/auth/user-context";
import { env } from "@/lib/env";
import { enabledPortals, loadJobSearchConfig } from "@/lib/job-search/config";
import { sourceInfo } from "@/lib/job-search/sources";
import { prisma } from "@/lib/prisma";
import { loadScoringConfig } from "@/lib/scoring/config";
import { decryptSecret, OPENROUTER_SCORING_KEY } from "@/lib/secrets";
import { quotaPolicySchema, type QuotaPolicy, type SettingsData } from "@/lib/settings";
import { loadGlobalSettings, loadSettings } from "@/lib/settings-data";

import {
  checkQuota,
  countPortalSearches,
  countScoringCalls,
  isOpenRouterBaseUrl,
  resolveEffectiveUserSharePolicy,
  sumAiTokens,
  utcDayWindow,
  utcMonthWindow,
} from "./index";
import { refreshOpenRouterQuotaIfStale, type OpenRouterQuotaReading } from "./openrouter";
import type { GlobalPoolStatus, PortalQuotaItemView, QuotaSnapshotView, UserQuotaOverview } from "./types";

const EMPTY_POLICY: QuotaPolicy = quotaPolicySchema.parse({});

function toSnapshotView(
  snap: { remaining: number | null; limit: number | null; unit: string; resetsAt: Date | null; raw?: unknown } | null | undefined,
): QuotaSnapshotView | null {
  if (!snap) return null;
  const rawObj = snap.raw && typeof snap.raw === "object" && !Array.isArray(snap.raw) ? (snap.raw as Record<string, unknown>) : {};
  return {
    remaining: snap.remaining,
    limit: snap.limit,
    unit: snap.unit,
    resetsAt: snap.resetsAt ? snap.resetsAt.toISOString() : null,
    ...(typeof rawObj.usage === "number" ? { usage: rawObj.usage } : {}),
    ...(typeof rawObj.isFreeTier === "boolean" ? { isFreeTier: rawObj.isFreeTier } : {}),
  };
}

function openRouterReadingToView(reading: OpenRouterQuotaReading | null): QuotaSnapshotView | null {
  if (!reading) return null;
  return {
    remaining: reading.remaining,
    limit: reading.limit,
    unit: "credits",
    resetsAt: reading.resetsAt ? reading.resetsAt.toISOString() : null,
    usage: reading.usage,
    isFreeTier: reading.isFreeTier,
  };
}

function tryDecryptPersonalAiKey(enc: string | null): string | null {
  if (!enc) return null;
  try {
    return decryptApiKey(enc);
  } catch {
    return null;
  }
}

function tryDecryptPersonalScoringOpenRouterKey(enc: string | null): string | null {
  if (!enc) return null;
  try {
    return decryptSecret(OPENROUTER_SCORING_KEY, enc);
  } catch {
    return null;
  }
}

function hasGlobalAiCredential(globalSettings: SettingsData | null): boolean {
  if (!globalSettings) return Boolean(env.DOSSIER_AI_KEY || env.DOSSIER_AI_PROVIDER);
  return Boolean(
    globalSettings.apiKeyEnc ||
      globalSettings.provider === AiProvider.LOCAL ||
      globalSettings.provider === AiProvider.LMSTUDIO ||
      env.DOSSIER_AI_KEY ||
      env.DOSSIER_AI_PROVIDER,
  );
}

function hasGlobalScoringCredential(globalSettings: SettingsData | null): boolean {
  if (!globalSettings) return Boolean(env.DOSSIER_TYPESAFE_KEY);
  return Boolean(
    globalSettings.typesafeKeyEnc ||
      globalSettings.decisionsKeyEnc ||
      globalSettings.openrouterScoringKeyEnc ||
      env.DOSSIER_TYPESAFE_KEY ||
      hasGlobalAiCredential(globalSettings),
  );
}

function hasGlobalPortalCredential(globalSettings: SettingsData | null): boolean {
  if (!globalSettings) return Boolean(env.DOSSIER_JSEARCH_KEY || env.DOSSIER_ADZUNA_KEY);
  return Boolean(
    globalSettings.jsearchKeyEnc ||
      globalSettings.adzunaKeyEnc ||
      Object.keys(globalSettings.portalKeysEnc).length > 0 ||
      env.DOSSIER_JSEARCH_KEY ||
      env.DOSSIER_ADZUNA_KEY,
  );
}

async function computeGlobalPoolStatus(
  globalSettings: SettingsData | null,
  activeScorer: UserQuotaOverview["byok"]["scoring"]["scorer"],
  activePortals: readonly string[],
  now: Date,
): Promise<{ overall: GlobalPoolStatus; ai: GlobalPoolStatus; scoring: GlobalPoolStatus; portals: GlobalPoolStatus }> {
  const aiConfigured = hasGlobalAiCredential(globalSettings);
  const scoringConfigured = hasGlobalScoringCredential(globalSettings);
  const portalsConfigured = hasGlobalPortalCredential(globalSettings);

  const aiStatus: GlobalPoolStatus = !aiConfigured
    ? "unconfigured"
    : (
          await checkQuota({
            keySource: KeySource.GLOBAL,
            target: { kind: "ai", provider: globalSettings?.provider ?? undefined, baseUrl: globalSettings?.baseUrl },
            userId: "",
            now,
          })
        ).allowed
      ? "available"
      : "exhausted";

  const scoringStatus: GlobalPoolStatus = !scoringConfigured
    ? "unconfigured"
    : (
          await checkQuota({
            keySource: KeySource.GLOBAL,
            target: { kind: "scoring", scorer: activeScorer },
            userId: "",
            now,
          })
        ).allowed
      ? "available"
      : "exhausted";

  let portalsStatus: GlobalPoolStatus = "unconfigured";
  if (portalsConfigured) {
    const portalsToCheck = activePortals.length > 0 ? activePortals : ["JSEARCH", "ADZUNA"];
    const checks = await Promise.all(
      portalsToCheck.map((portal) =>
        checkQuota({
          keySource: KeySource.GLOBAL,
          target: { kind: "portal", portal },
          userId: "",
          now,
        }),
      ),
    );
    portalsStatus = checks.some((c) => !c.allowed) ? "exhausted" : "available";
  }

  const statuses = [aiStatus, scoringStatus, portalsStatus];
  const overall: GlobalPoolStatus = statuses.every((s) => s === "unconfigured")
    ? "unconfigured"
    : statuses.includes("exhausted")
      ? "exhausted"
      : "available";

  return { overall, ai: aiStatus, scoring: scoringStatus, portals: portalsStatus };
}

function hasQuotaTables(): boolean {
  try {
    const p = prisma as {
      aiUsage?: { aggregate?: unknown; count?: unknown };
      portalUsage?: { count?: unknown };
      quotaSnapshot?: { findMany?: unknown };
    };
    return Boolean(p.aiUsage?.aggregate && p.portalUsage?.count && p.quotaSnapshot?.findMany);
  } catch {
    return false;
  }
}

/**
 * Builds the privacy-preserving quota overview for the currently signed-in user.
 * Exposes personal BYOK caps/usage/snapshots, 24h Agent source slots, personal shared-key
 * usage/allowance, and binary `Global pool: Available / Exhausted` status — strictly omitting
 * server-wide global pool totals and other users' consumption.
 */
export async function loadUserQuotaOverview(now = new Date()): Promise<UserQuotaOverview> {
  const ctx = getUserContext();
  const uid = ctx.userId;
  const day = utcDayWindow(now);
  const month = utcMonthWindow(now);

  const [userSettings, globalSettings, scoringConfig, jobConfig] = await Promise.all([
    loadSettings(),
    ctx.allowGlobalKeys ? loadGlobalSettings().catch(() => null) : Promise.resolve(null),
    loadScoringConfig(),
    loadJobSearchConfig(),
  ]);

  const effectivePreference = ctx.keyPreference ?? globalSettings?.keyPreference ?? KeyPreference.USER_FIRST;
  const byokCaps = userSettings.byokQuotas ?? EMPTY_POLICY;
  const activePortals = enabledPortals(jobConfig);
  const listedPortals = [...new Set([...activePortals, ...Object.keys(byokCaps.portals), "JSEARCH", "ADZUNA"])].filter((id) =>
    jobConfig.portals.some((p) => p.id === id && p.offered),
  );

  // Refresh OpenRouter balance if user configured a personal OpenRouter AI or scoring key.
  const personalAiKey = tryDecryptPersonalAiKey(userSettings.apiKeyEnc);
  const effectiveUserAiUrl = userSettings.baseUrl ?? globalSettings?.baseUrl ?? null;
  const personalScoringOrKey = tryDecryptPersonalScoringOpenRouterKey(userSettings.openrouterScoringKeyEnc);

  const [aiOrReading, scoringOrReading] = await Promise.all([
    personalAiKey && isOpenRouterBaseUrl(effectiveUserAiUrl)
      ? refreshOpenRouterQuotaIfStale({ apiKey: personalAiKey, ownerUserId: uid, scope: "ai:OPENROUTER", now })
      : Promise.resolve(null),
    personalScoringOrKey
      ? refreshOpenRouterQuotaIfStale({ apiKey: personalScoringOrKey, ownerUserId: uid, scope: "scoring:OPENROUTER", now })
      : Promise.resolve(null),
  ]);

  const dbReady = hasQuotaTables();
  const [
    byokAiDay,
    byokAiMonth,
    byokScoreDay,
    byokScoreMonth,
    byokPortalDay,
    byokPortalMonth,
    personalSnapshots,
  ] = dbReady
    ? await Promise.all([
        sumAiTokens({ userId: uid, keySource: KeySource.USER, since: day.start }),
        sumAiTokens({ userId: uid, keySource: KeySource.USER, since: month.start }),
        countScoringCalls({ userId: uid, keySource: KeySource.USER, since: day.start }),
        countScoringCalls({ userId: uid, keySource: KeySource.USER, since: month.start }),
        countPortalSearches({ userId: uid, keySource: KeySource.USER, since: day.start }),
        countPortalSearches({ userId: uid, keySource: KeySource.USER, since: month.start }),
        runUnscoped(() => prisma.quotaSnapshot.findMany({ where: { userId: uid } })),
      ])
    : [0, 0, 0, 0, 0, 0, []];

  const snapByScope = new Map(personalSnapshots.map((s) => [s.scope, s]));

  const portalItems: PortalQuotaItemView[] = await Promise.all(
    listedPortals.map(async (id) => {
      const [usedDaily, usedMonthly] = dbReady
        ? await Promise.all([
            countPortalSearches({ userId: uid, portal: id, keySource: KeySource.USER, since: day.start }),
            countPortalSearches({ userId: uid, portal: id, keySource: KeySource.USER, since: month.start }),
          ])
        : [0, 0];
      const cap = byokCaps.portals[id];
      return {
        id,
        name: sourceInfo(id).name,
        usedDaily,
        usedMonthly,
        dailyCap: cap?.dailySearches ?? null,
        monthlyCap: cap?.monthlySearches ?? null,
        snapshot: toSnapshotView(snapByScope.get(`portal:${id}`)),
        agentUsed24h: sourceRequestsInPastDay(userSettings.agentRuns, now, id),
        agentLimit24h: AGENT_MAX_SOURCE_REQUESTS_PER_DAY,
      };
    }),
  );

  let shared: UserQuotaOverview["shared"] = null;
  if (ctx.allowGlobalKeys) {
    const userRecord =
      dbReady && uid && (prisma as { user?: { findUnique?: unknown } }).user?.findUnique
        ? await runUnscoped(() => prisma.user.findUnique({ where: { id: uid }, select: { globalQuotaOverride: true } })).catch(() => null)
        : null;
    const sharePolicy = resolveEffectiveUserSharePolicy(globalSettings?.defaultUserShareQuotas, userRecord?.globalQuotaOverride);
    const [
      sharedAiDay,
      sharedAiMonth,
      sharedScoreDay,
      sharedScoreMonth,
      sharedPortalDay,
      sharedPortalMonth,
      globalPool,
    ] = dbReady
      ? await Promise.all([
          sumAiTokens({ userId: uid, keySource: KeySource.GLOBAL, since: day.start }),
          sumAiTokens({ userId: uid, keySource: KeySource.GLOBAL, since: month.start }),
          countScoringCalls({ userId: uid, keySource: KeySource.GLOBAL, since: day.start }),
          countScoringCalls({ userId: uid, keySource: KeySource.GLOBAL, since: month.start }),
          countPortalSearches({ userId: uid, keySource: KeySource.GLOBAL, since: day.start }),
          countPortalSearches({ userId: uid, keySource: KeySource.GLOBAL, since: month.start }),
          computeGlobalPoolStatus(globalSettings, scoringConfig.scorer, activePortals, now),
        ])
      : [0, 0, 0, 0, 0, 0, { overall: "unconfigured" as const, ai: "unconfigured" as const, scoring: "unconfigured" as const, portals: "unconfigured" as const }];

    shared = {
      ai: {
        usedDaily: sharedAiDay,
        usedMonthly: sharedAiMonth,
        dailyCap: sharePolicy?.aiDailyTokens ?? null,
        monthlyCap: sharePolicy?.aiMonthlyTokens ?? null,
      },
      scoring: {
        usedDaily: sharedScoreDay,
        usedMonthly: sharedScoreMonth,
        dailyCap: sharePolicy?.scoringDailyCalls ?? null,
        monthlyCap: sharePolicy?.scoringMonthlyCalls ?? null,
      },
      portals: {
        usedDaily: sharedPortalDay,
        usedMonthly: sharedPortalMonth,
        dailyCap: sharePolicy?.portalDailySearches ?? null,
        monthlyCap: sharePolicy?.portalMonthlySearches ?? null,
      },
      globalPool,
    };
  }

  return {
    allowGlobalKeys: ctx.allowGlobalKeys,
    keyPreference: effectivePreference,
    resetsDailyAt: day.resetsAt.toISOString(),
    resetsMonthlyAt: month.resetsAt.toISOString(),
    byokCaps,
    byok: {
      ai: {
        usedDaily: byokAiDay,
        usedMonthly: byokAiMonth,
        dailyCap: byokCaps.aiDailyTokens,
        monthlyCap: byokCaps.aiMonthlyTokens,
        openrouter: openRouterReadingToView(aiOrReading) ?? toSnapshotView(snapByScope.get("ai:OPENROUTER")),
      },
      scoring: {
        scorer: scoringConfig.scorer,
        usedDaily: byokScoreDay,
        usedMonthly: byokScoreMonth,
        dailyCap: byokCaps.scoringDailyCalls,
        monthlyCap: byokCaps.scoringMonthlyCalls,
        openrouter: openRouterReadingToView(scoringOrReading) ?? toSnapshotView(snapByScope.get("scoring:OPENROUTER")),
      },
      portals: {
        usedDaily: byokPortalDay,
        usedMonthly: byokPortalMonth,
        dailyCap: byokCaps.portalDailySearches,
        monthlyCap: byokCaps.portalMonthlySearches,
        items: portalItems,
      },
    },
    shared,
  };
}
