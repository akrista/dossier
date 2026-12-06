import "server-only";

import { KeySource } from "@/generated/prisma/enums";
import { currentUserId, runUnscoped } from "@/lib/auth/user-context";
import { sourceInfo } from "@/lib/job-search/sources";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import type { Scorer } from "@/lib/scoring/scorers";
import { quotaPolicySchema, type QuotaPolicy } from "@/lib/settings";
import { loadGlobalSettings, loadSettings, loadUserSettings } from "@/lib/settings-data";

export type QuotaTarget =
  | { kind: "ai"; provider?: string; baseUrl?: string | null }
  | { kind: "scoring"; scorer: Scorer }
  | { kind: "portal"; portal: string };

export type QuotaCheckResult =
  | { allowed: true }
  | {
      allowed: false;
      reason: "byok-cap" | "user-share-cap" | "global-pool-cap" | "upstream-snapshot";
      resetsAt: Date | null;
      message: string;
    };

export const SCORING_USAGE_TASKS = [
  "score-posting",
  "score-posting-jev",
  "score-posting-decisions",
  "score-posting-openrouter",
] as const;

export function utcDayWindow(now = new Date()): { start: Date; resetsAt: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
  const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0));
  return { start, resetsAt };
}

export function utcMonthWindow(now = new Date()): { start: Date; resetsAt: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
  const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0));
  return { start, resetsAt };
}

export function formatQuotaReset(resetsAt: Date | null): string {
  if (!resetsAt) return "when the billing window resets";
  return `${resetsAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function isOpenRouterBaseUrl(baseUrl: string | null | undefined): boolean {
  return Boolean(baseUrl && baseUrl.toLowerCase().includes("openrouter.ai"));
}

export function snapshotScopeForTarget(target: QuotaTarget): string | null {
  if (target.kind === "portal") return `portal:${target.portal}`;
  if (target.kind === "ai" && (target.provider === "OPENROUTER" || isOpenRouterBaseUrl(target.baseUrl))) {
    return "ai:OPENROUTER";
  }
  if (target.kind === "scoring" && target.scorer === "OPENROUTER") {
    return "scoring:OPENROUTER";
  }
  return null;
}

function hasQuotaTables(): boolean {
  try {
    const p = prisma as {
      aiUsage?: { aggregate?: unknown; count?: unknown };
      portalUsage?: { count?: unknown; create?: unknown };
      quotaSnapshot?: { findUnique?: unknown };
    };
    return Boolean(p.aiUsage?.aggregate && p.portalUsage?.count && p.quotaSnapshot?.findUnique);
  } catch {
    return false;
  }
}

/**
 * Records a dispatched job-search portal query in `PortalUsage`.
 * Never throws so telemetry issues cannot break user searches.
 */
export async function recordPortalUsage({
  portal,
  keySource = KeySource.USER,
  userId,
}: {
  portal: string;
  keySource?: KeySource;
  userId?: string;
}): Promise<void> {
  if (!hasQuotaTables()) return;
  try {
    const effectiveUserId = userId ?? currentUserId();
    await runUnscoped(() =>
      prisma.portalUsage.create({
        data: {
          userId: effectiveUserId,
          portal,
          keySource,
        },
      }),
    );
  } catch (error) {
    logServerError("PortalUsage", error);
  }
}

export async function sumAiTokens({
  userId,
  keySource,
  since,
}: {
  userId?: string;
  keySource: KeySource;
  since: Date;
}): Promise<number> {
  const agg = await runUnscoped(() =>
    prisma.aiUsage.aggregate({
      where: {
        ...(userId !== undefined ? { userId } : {}),
        keySource,
        createdAt: { gte: since },
      },
      _sum: { inputTokens: true, outputTokens: true },
    }),
  );
  return (agg._sum.inputTokens ?? 0) + (agg._sum.outputTokens ?? 0);
}

export async function countScoringCalls({
  userId,
  keySource,
  since,
}: {
  userId?: string;
  keySource: KeySource;
  since: Date;
}): Promise<number> {
  return runUnscoped(() =>
    prisma.aiUsage.count({
      where: {
        ...(userId !== undefined ? { userId } : {}),
        keySource,
        task: { in: [...SCORING_USAGE_TASKS] },
        createdAt: { gte: since },
      },
    }),
  );
}

export async function countPortalSearches({
  userId,
  portal,
  keySource,
  since,
}: {
  userId?: string;
  portal?: string;
  keySource: KeySource;
  since: Date;
}): Promise<number> {
  return runUnscoped(() =>
    prisma.portalUsage.count({
      where: {
        ...(userId !== undefined ? { userId } : {}),
        ...(portal ? { portal } : {}),
        keySource,
        createdAt: { gte: since },
      },
    }),
  );
}

export function resolveEffectiveUserSharePolicy(
  defaultShare: QuotaPolicy | null | undefined,
  userOverrideRaw: unknown,
): QuotaPolicy | null {
  if (userOverrideRaw && typeof userOverrideRaw === "object" && !Array.isArray(userOverrideRaw)) {
    const parsed = quotaPolicySchema.safeParse(userOverrideRaw);
    if (parsed.success) return parsed.data;
  }
  return defaultShare ?? null;
}

async function checkPolicyLimits({
  policy,
  target,
  userId,
  keySource,
  reason,
  now,
}: {
  policy: QuotaPolicy | null | undefined;
  target: QuotaTarget;
  userId?: string;
  keySource: KeySource;
  reason: "byok-cap" | "user-share-cap" | "global-pool-cap";
  now: Date;
}): Promise<QuotaCheckResult> {
  if (!policy) return { allowed: true };
  const day = utcDayWindow(now);
  const month = utcMonthWindow(now);

  const buildDenied = (label: string, used: number, cap: number, resetsAt: Date): QuotaCheckResult => {
    if (reason === "global-pool-cap") {
      return {
        allowed: false,
        reason,
        resetsAt,
        message: `The shared global pool is currently exhausted (resets ${formatQuotaReset(resetsAt)}). Add your own key in Settings or try again after reset.`,
      };
    }
    const prefix = reason === "byok-cap" ? "Your personal" : "Your shared-key";
    return {
      allowed: false,
      reason,
      resetsAt,
      message: `${prefix} ${label} quota (${used.toLocaleString("en-US")} / ${cap.toLocaleString("en-US")}) is exhausted until ${formatQuotaReset(resetsAt)}.`,
    };
  };

  if (target.kind === "ai" || target.kind === "scoring") {
    if (target.kind === "scoring") {
      if (policy.scoringDailyCalls !== null) {
        const used = await countScoringCalls({ userId, keySource, since: day.start });
        if (used >= policy.scoringDailyCalls) {
          return buildDenied("daily scoring", used, policy.scoringDailyCalls, day.resetsAt);
        }
      }
      if (policy.scoringMonthlyCalls !== null) {
        const used = await countScoringCalls({ userId, keySource, since: month.start });
        if (used >= policy.scoringMonthlyCalls) {
          return buildDenied("monthly scoring", used, policy.scoringMonthlyCalls, month.resetsAt);
        }
      }
    }

    if (policy.aiDailyTokens !== null) {
      const used = await sumAiTokens({ userId, keySource, since: day.start });
      if (used >= policy.aiDailyTokens) {
        return buildDenied("daily AI token", used, policy.aiDailyTokens, day.resetsAt);
      }
    }
    if (policy.aiMonthlyTokens !== null) {
      const used = await sumAiTokens({ userId, keySource, since: month.start });
      if (used >= policy.aiMonthlyTokens) {
        return buildDenied("monthly AI token", used, policy.aiMonthlyTokens, month.resetsAt);
      }
    }
    return { allowed: true };
  }

  // target.kind === "portal"
  const portalName = sourceInfo(target.portal).name;
  const portalSpecific = policy.portals[target.portal];
  if (portalSpecific?.dailySearches !== null && portalSpecific?.dailySearches !== undefined) {
    const used = await countPortalSearches({ userId, portal: target.portal, keySource, since: day.start });
    if (used >= portalSpecific.dailySearches) {
      return buildDenied(`daily ${portalName} search`, used, portalSpecific.dailySearches, day.resetsAt);
    }
  }
  if (portalSpecific?.monthlySearches !== null && portalSpecific?.monthlySearches !== undefined) {
    const used = await countPortalSearches({ userId, portal: target.portal, keySource, since: month.start });
    if (used >= portalSpecific.monthlySearches) {
      return buildDenied(`monthly ${portalName} search`, used, portalSpecific.monthlySearches, month.resetsAt);
    }
  }
  if (policy.portalDailySearches !== null) {
    const used = await countPortalSearches({ userId, keySource, since: day.start });
    if (used >= policy.portalDailySearches) {
      return buildDenied("daily portal search", used, policy.portalDailySearches, day.resetsAt);
    }
  }
  if (policy.portalMonthlySearches !== null) {
    const used = await countPortalSearches({ userId, keySource, since: month.start });
    if (used >= policy.portalMonthlySearches) {
      return buildDenied("monthly portal search", used, policy.portalMonthlySearches, month.resetsAt);
    }
  }
  return { allowed: true };
}

async function checkUpstreamSnapshot({
  ownerUserId,
  target,
  isGlobal,
  now,
}: {
  ownerUserId: string;
  target: QuotaTarget;
  isGlobal: boolean;
  now: Date;
}): Promise<QuotaCheckResult> {
  const scope = snapshotScopeForTarget(target);
  if (!scope) return { allowed: true };
  const snap = await runUnscoped(() =>
    prisma.quotaSnapshot.findUnique({
      where: { userId_scope: { userId: ownerUserId, scope } },
    }),
  );
  if (!snap || snap.remaining === null || snap.remaining > 0) {
    return { allowed: true };
  }
  const activeReset = snap.resetsAt && snap.resetsAt > now ? snap.resetsAt : null;
  // Rate-limit headers expire once resetsAt passes; credit balances with a positive limit stay exhausted until topped up.
  const isCreditLimit = snap.unit === "credits" && snap.limit !== null;
  if (!activeReset && !isCreditLimit) {
    return { allowed: true };
  }
  if (isGlobal) {
    return {
      allowed: false,
      reason: "upstream-snapshot",
      resetsAt: activeReset,
      message: activeReset
        ? `The shared global pool is currently exhausted (resets ${formatQuotaReset(activeReset)}).`
        : "The shared global pool is currently exhausted.",
    };
  }
  const label = target.kind === "portal" ? sourceInfo(target.portal).name : "OpenRouter";
  return {
    allowed: false,
    reason: "upstream-snapshot",
    resetsAt: activeReset,
    message: activeReset
      ? `Your personal ${label} key has 0 remaining quota until ${formatQuotaReset(activeReset)}.`
      : `Your personal ${label} key has 0 credits remaining.`,
  };
}

/**
 * Pre-flight quota gate checked before invoking an AI, scoring, or job-search leg.
 * Never exposes global server pool numbers in messages returned to non-admin callers.
 */
export async function checkQuota({
  keySource,
  target,
  userId,
  now = new Date(),
}: {
  keySource: KeySource;
  target: QuotaTarget;
  userId?: string;
  now?: Date;
}): Promise<QuotaCheckResult> {
  if (!hasQuotaTables()) return { allowed: true };
  const uid = userId ?? currentUserId();

  if (keySource === KeySource.USER) {
    const snapCheck = await checkUpstreamSnapshot({ ownerUserId: uid, target, isGlobal: false, now });
    if (!snapCheck.allowed) return snapCheck;

    const userSettings = uid ? await loadUserSettings(uid).catch(() => null) : await loadSettings().catch(() => null);
    return checkPolicyLimits({
      policy: userSettings?.byokQuotas,
      target,
      userId: uid,
      keySource: KeySource.USER,
      reason: "byok-cap",
      now,
    });
  }

  // KeySource.GLOBAL: enforce global upstream snapshot, per-user share allowance, and global pool cap.
  const globalSnapCheck = await checkUpstreamSnapshot({ ownerUserId: "", target, isGlobal: true, now });
  if (!globalSnapCheck.allowed) return globalSnapCheck;

  const [globalSettings, userRecord] = await Promise.all([
    loadGlobalSettings().catch(() => null),
    uid && (prisma as { user?: { findUnique?: unknown } }).user?.findUnique
      ? runUnscoped(() => prisma.user.findUnique({ where: { id: uid }, select: { globalQuotaOverride: true } })).catch(() => null)
      : Promise.resolve(null),
  ]);

  if (uid) {
    const sharePolicy = resolveEffectiveUserSharePolicy(globalSettings?.defaultUserShareQuotas, userRecord?.globalQuotaOverride);
    const shareCheck = await checkPolicyLimits({
      policy: sharePolicy,
      target,
      userId: uid,
      keySource: KeySource.GLOBAL,
      reason: "user-share-cap",
      now,
    });
    if (!shareCheck.allowed) return shareCheck;
  }

  return checkPolicyLimits({
    policy: globalSettings?.globalPoolQuotas,
    target,
    userId: undefined,
    keySource: KeySource.GLOBAL,
    reason: "global-pool-cap",
    now,
  });
}
