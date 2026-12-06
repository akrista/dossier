import "server-only";

import { KeySource, type AiProvider, type JobStatus, type KeyPreference, type UserRole } from "@/generated/prisma/enums";
import { apiKeyState } from "@/lib/ai/api-key";
import { keyStateOf, resolveAiConfig } from "@/lib/ai/config";
import type { AiSettingsView, KeyState, OpenRouterDataCollection } from "@/lib/ai/provider-options";
import { resolveInviteSmtp, type InviteSmtpView } from "@/lib/auth/invite-email";
import { runUnscoped } from "@/lib/auth/user-context";
import { lastNightlyBackup } from "@/lib/backup-schedule";
import { backupsRootDir, listAllBackups } from "@/lib/backups";
import { isSqliteUrl } from "@/lib/database";
import { env } from "@/lib/env";
import { CALLBACK_PATH, resolveGoogleClient } from "@/lib/google/oauth";
import { jobSearchView, portalSetup, resolveJobSearchConfig } from "@/lib/job-search/config";
import { JOB_SOURCES, type JSearchHost } from "@/lib/job-search/search";
import type { JobKeyState, PortalView } from "@/lib/job-search/sources";
import { builtInPortal } from "@/lib/portals/built-in";
import { parsePortalConfig } from "@/lib/portals/format";
import type { InstalledPortal, PortalOrigin } from "@/lib/portals/installed";
import { newerVersion } from "@/lib/portals/version";
import { prisma } from "@/lib/prisma";
import {
  countPortalSearches,
  countScoringCalls,
  isOpenRouterBaseUrl,
  sumAiTokens,
  utcDayWindow,
  utcMonthWindow,
} from "@/lib/quotas";
import { refreshOpenRouterQuotaIfStale } from "@/lib/quotas/openrouter";
import type { QuotaSnapshotView } from "@/lib/quotas/types";
import { upgradeGuideUrlFor, type Release } from "@/lib/releases";
import { resolveScoringConfig, scorerKey, scoringView } from "@/lib/scoring/config";
import type { Scorer, ScoringKeyState, ScoringView } from "@/lib/scoring/scorers";
import { decryptSecret, GOOGLE_TOKEN, JOB_SOURCE_KEY, SecretUnreadable } from "@/lib/secrets";
import { parseQuotaPolicy, settingsFromRows, type AiTest, type QuotaPolicy } from "@/lib/settings";
import { availableUpdate } from "@/lib/update-check";
import { USAGE_PING_HOST, usagePingChoice } from "@/lib/usage-ping";
import { appVersion } from "@/lib/version";

export type AdminUserUsageSummary = {
  globalTokensDay: number;
  globalTokensMonth: number;
  userTokensMonth: number;
  globalSearchesDay: number;
  globalSearchesMonth: number;
  userSearchesMonth: number;
};

export type AdminUserCustomPortalSummary = {
  id: string;
  name: string;
  secretFields: Array<{ name: string; label: string; state: JobKeyState }>;
  textFields: Array<{ name: string; label: string; value: string }>;
};

export type AdminUserHealthSummary = {
  agentEnabled: boolean;
  enabledAgentSearches: number;
  pausedChannels: number;
  google: {
    connected: boolean;
    email: string | null;
    lastSyncAt: string | null;
    problem: string | null;
  };
};

export type AdminUserSummary = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  sessionVersion?: number;
  allowGlobalKeys: boolean;
  keyPreference: KeyPreference | null;
  globalQuotaOverride?: QuotaPolicy | null;
  usage?: AdminUserUsageSummary;
  disabled: boolean;
  hasPassword: boolean;
  invitePending: boolean;
  aiProvider: AiProvider | null;
  aiModel?: string;
  aiBaseUrl?: string;
  openrouterDataCollection?: OpenRouterDataCollection | null;
  aiKeyState: KeyState;
  scorer?: Scorer | null;
  openrouterScoringModel?: string;
  openrouterScoringDataCollection?: OpenRouterDataCollection | null;
  scoringKeyStates?: {
    JEV: ScoringKeyState;
    DECISIONS: ScoringKeyState;
    OPENROUTER: ScoringKeyState;
  };
  jsearchKeyState: JobKeyState;
  adzunaAppId: string;
  adzunaKeyState: JobKeyState;
  customPortals?: AdminUserCustomPortalSummary[];
  health?: AdminUserHealthSummary;
  lastSignInAt: string | null;
  applicationCount: number;
  createdAt: string;
};

export type AdminJobSearchSummary = {
  source: (typeof JOB_SOURCES)[number] | "OFF";
  jsearch: { host: JSearchHost; keyState: JobKeyState };
  adzuna: { appId: string; keyState: JobKeyState };
  arbeitsagentur: { offered: boolean; acceptedAt: string | null };
  freehire: { host: string };
  portals?: PortalView[];
};

export type AdminGlobalPoolTelemetry = {
  aiTokensDay: number;
  aiTokensMonth: number;
  scoringCallsDay: number;
  scoringCallsMonth: number;
  portalSearchesDay: number;
  portalSearchesMonth: number;
  snapshots: Array<QuotaSnapshotView & { scope: string }>;
};

export type AdminGlobalSettingsSummary = {
  keyPreference: KeyPreference;
  ai: Pick<AiSettingsView, "provider" | "baseUrl" | "model" | "keyState"> & {
    timeoutSeconds?: number | null;
    openrouterDataCollection?: OpenRouterDataCollection;
    lastTest?: AiTest | null;
  };
  jobSearch: AdminJobSearchSummary;
  scoring?: ScoringView;
  globalPoolQuotas?: QuotaPolicy | null;
  defaultUserShareQuotas?: QuotaPolicy | null;
  poolUsage?: AdminGlobalPoolTelemetry;
};

export type AdminInstanceSettingsSummary = {
  smtp: InviteSmtpView;
  googleClient: {
    id: string;
    idState: "set" | "env" | "none" | "unreadable";
    secretState: "set" | "env" | "none" | "unreadable";
    redirectPath: string;
  };
  backups: {
    nightlyOn: boolean;
    retentionDays: number;
    dir: string;
    lastNightlyAt: string | null;
    problem: string | null;
  };
  jobRetentionHours: number;
  updates: {
    daily: boolean;
    available: Release | null;
    disabled: boolean;
    upgradeGuideUrl: string;
  };
  usagePing: {
    host: string;
    choice: "on" | "off" | null;
    source: "env" | "app" | null;
    id: string | null;
    production: boolean;
  };
  about: {
    version: string;
    databaseEngine: "SQLite" | "PostgreSQL";
    databaseSize: string | null;
    totalUsers: number;
    totalApplications: number;
  };
};

export type AdminJobItem = {
  id: string;
  userId: string;
  userEmail: string;
  type: string;
  status: JobStatus;
  step: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type AdminLockoutItem = {
  key: string;
  failures: number;
  windowStart: string;
  blockedUntil: string | null;
  active: boolean;
  updatedAt: string;
};

export type AdminBackupFileItem = {
  dirSegment: string;
  userLabel: string;
  file: string;
  modifiedAt: string;
  sizeBytes: number;
};

export type AdminOperationsSummary = {
  jobs: AdminJobItem[];
  lockouts: AdminLockoutItem[];
  backups: AdminBackupFileItem[];
};

export type AdminDashboardData = {
  users: AdminUserSummary[];
  globalSettings: AdminGlobalSettingsSummary;
  instanceSettings: AdminInstanceSettingsSummary;
  operations: AdminOperationsSummary;
};

function jobKeyStateOf(stored: string | null | undefined): JobKeyState {
  if (!stored) return "none";
  try {
    decryptSecret(JOB_SOURCE_KEY, stored);
    return "set";
  } catch (error) {
    if (error instanceof SecretUnreadable) return "unreadable";
    throw error;
  }
}

function googleTokenProblem(refreshTokenEnc: string): string | null {
  if (refreshTokenEnc === "") return "Google refused saved access; reconnect required.";
  try {
    decryptSecret(GOOGLE_TOKEN, refreshTokenEnc);
    return null;
  } catch {
    return "Saved Google token cannot be read (DOSSIER_SECRET changed).";
  }
}

function parseInstalledPortalRows(
  rows: readonly { id: string; config: unknown; origin: string; originUrl: string | null; reviewed: boolean; installedAt: Date }[],
): InstalledPortal[] {
  return rows.flatMap((row) => {
    const parsed = parsePortalConfig(row.config);
    if (!parsed.ok || parsed.config.id !== row.id) return [];
    const bundled = builtInPortal(parsed.config.id);
    if (bundled && (row.origin !== "catalog" || !newerVersion(parsed.config.version, bundled.version))) return [];
    return [
      {
        config: parsed.config,
        origin: row.origin as PortalOrigin,
        originUrl: row.originUrl,
        reviewed: row.reviewed,
        installedAt: row.installedAt,
        builtIn: Boolean(bundled),
      },
    ];
  });
}

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

/**
 * Batch-loads all users along with their non-secret BYOK key states, health indicators,
 * per-user GLOBAL vs USER consumption, global key/portal/quota configuration, instance
 * settings, and operations state (`Job`, `LoginThrottle`, backup files) without N+1 queries.
 */
export async function loadAdminDashboardData(): Promise<AdminDashboardData> {
  const now = new Date();
  const day = utcDayWindow(now);
  const month = utcMonthWindow(now);
  const sqlite = env.DATABASE_URL ? isSqliteUrl(env.DATABASE_URL) : true;

  const [
    users,
    allSettingRows,
    allInstalledPortalRows,
    appCounts,
    googleAccounts,
    enabledAgentSearchCounts,
    pausedChannelCounts,
    aiMonthByUser,
    aiDayGlobalByUser,
    portalMonthByUser,
    portalDayGlobalByUser,
    globalSnapshots,
    recentJobs,
    throttles,
    databaseSizeRows,
  ] = await runUnscoped(() =>
    Promise.all([
      prisma.user.findMany({
        orderBy: [{ role: "asc" }, { createdAt: "asc" }],
      }),
      prisma.setting.findMany({
        select: { userId: true, key: true, value: true },
        orderBy: { key: "asc" },
      }),
      prisma.installedPortal.findMany({
        orderBy: { installedAt: "asc" },
      }),
      prisma.application.groupBy({
        by: ["userId"],
        where: { awaitingReview: false },
        _count: { _all: true },
      }),
      prisma.googleAccount.findMany().catch(() => []),
      prisma.agentSearch
        .groupBy({
          by: ["userId"],
          where: { enabled: true },
          _count: { _all: true },
        })
        .catch(() => []),
      prisma.notificationChannel
        .groupBy({
          by: ["userId"],
          where: { pausedAt: { not: null } },
          _count: { _all: true },
        })
        .catch(() => []),
      prisma.aiUsage.groupBy({
        by: ["userId", "keySource"],
        where: { createdAt: { gte: month.start } },
        _sum: { inputTokens: true, outputTokens: true },
      }),
      prisma.aiUsage.groupBy({
        by: ["userId"],
        where: { keySource: KeySource.GLOBAL, createdAt: { gte: day.start } },
        _sum: { inputTokens: true, outputTokens: true },
      }),
      prisma.portalUsage.groupBy({
        by: ["userId", "keySource"],
        where: { createdAt: { gte: month.start } },
        _count: { _all: true },
      }),
      prisma.portalUsage.groupBy({
        by: ["userId"],
        where: { keySource: KeySource.GLOBAL, createdAt: { gte: day.start } },
        _count: { _all: true },
      }),
      prisma.quotaSnapshot.findMany({
        where: { userId: "" },
        orderBy: { scope: "asc" },
      }),
      prisma.job
        .findMany({
          orderBy: { createdAt: "desc" },
          take: 50,
          select: {
            id: true,
            userId: true,
            type: true,
            status: true,
            step: true,
            error: true,
            createdAt: true,
            startedAt: true,
            finishedAt: true,
          },
        })
        .catch(() => []),
      prisma.loginThrottle
        .findMany({
          orderBy: { updatedAt: "desc" },
        })
        .catch(() => []),
      (sqlite
        ? prisma.$queryRaw<{ size: bigint }[]>`SELECT page_count * page_size AS size FROM pragma_page_count(), pragma_page_size()`
        : prisma.$queryRaw<{ size: bigint }[]>`SELECT pg_database_size(current_database()) AS size`
      ).catch(() => null),
    ]),
  );

  // Group settings and installed portals by userId in memory (zero per-user queries).
  const settingRowsByUser = new Map<string, { key: string; value: string }[]>();
  for (const row of allSettingRows) {
    let bucket = settingRowsByUser.get(row.userId);
    if (!bucket) {
      bucket = [];
      settingRowsByUser.set(row.userId, bucket);
    }
    bucket.push({ key: row.key, value: row.value });
  }

  const installedRowsByUser = new Map<string, typeof allInstalledPortalRows>();
  for (const row of allInstalledPortalRows) {
    let bucket = installedRowsByUser.get(row.userId);
    if (!bucket) {
      bucket = [];
      installedRowsByUser.set(row.userId, bucket);
    }
    bucket.push(row);
  }

  const countByUserId = new Map<string, number>();
  let totalApplications = 0;
  for (const row of appCounts) {
    countByUserId.set(row.userId, row._count._all);
    totalApplications += row._count._all;
  }

  const googleByUserId = new Map(googleAccounts.map((acct) => [acct.id, acct]));
  const enabledAgentByUserId = new Map(enabledAgentSearchCounts.map((row) => [row.userId, row._count._all]));
  const pausedChannelsByUserId = new Map(pausedChannelCounts.map((row) => [row.userId, row._count._all]));

  const usageByUserId = new Map<string, AdminUserUsageSummary>();
  const ensureUsage = (uid: string): AdminUserUsageSummary => {
    let entry = usageByUserId.get(uid);
    if (!entry) {
      entry = {
        globalTokensDay: 0,
        globalTokensMonth: 0,
        userTokensMonth: 0,
        globalSearchesDay: 0,
        globalSearchesMonth: 0,
        userSearchesMonth: 0,
      };
      usageByUserId.set(uid, entry);
    }
    return entry;
  };

  for (const row of aiMonthByUser) {
    const tokens = (row._sum.inputTokens ?? 0) + (row._sum.outputTokens ?? 0);
    const entry = ensureUsage(row.userId);
    if (row.keySource === KeySource.GLOBAL) entry.globalTokensMonth += tokens;
    else entry.userTokensMonth += tokens;
  }
  for (const row of aiDayGlobalByUser) {
    const tokens = (row._sum.inputTokens ?? 0) + (row._sum.outputTokens ?? 0);
    ensureUsage(row.userId).globalTokensDay += tokens;
  }
  for (const row of portalMonthByUser) {
    const entry = ensureUsage(row.userId);
    if (row.keySource === KeySource.GLOBAL) entry.globalSearchesMonth += row._count._all;
    else entry.userSearchesMonth += row._count._all;
  }
  for (const row of portalDayGlobalByUser) {
    ensureUsage(row.userId).globalSearchesDay += row._count._all;
  }

  const userEmailById = new Map<string, string>();
  const summaries: AdminUserSummary[] = [];

  for (const user of users) {
    userEmailById.set(user.id, user.email);
    const settings = settingsFromRows(settingRowsByUser.get(user.id) ?? []);
    const userScoring = resolveScoringConfig(settings, {});
    const userInstalled = parseInstalledPortalRows(installedRowsByUser.get(user.id) ?? []);

    const customPortals: AdminUserCustomPortalSummary[] = userInstalled
      .filter((p) => !p.builtIn)
      .map(({ config }) => {
        const savedFields = settings.portals?.[config.id]?.fields ?? {};
        const savedSecrets = settings.portalKeysEnc[config.id] ?? {};
        return {
          id: config.id,
          name: config.name,
          secretFields: config.fields
            .filter((f) => f.type === "secret")
            .map((f) => ({ name: f.name, label: f.label, state: jobKeyStateOf(savedSecrets[f.name]) })),
          textFields: config.fields
            .filter((f) => f.type === "text" || f.type === "choice" || f.type === "list")
            .map((f) => ({ name: f.name, label: f.label, value: savedFields[f.name] ?? "" })),
        };
      });

    const googleAcct = googleByUserId.get(user.id);
    const googleProblem = googleAcct ? (googleTokenProblem(googleAcct.refreshTokenEnc) ?? googleAcct.syncProblem) : null;

    summaries.push({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      sessionVersion: user.sessionVersion ?? 0,
      allowGlobalKeys: user.allowGlobalKeys,
      keyPreference: user.keyPreference,
      globalQuotaOverride: parseQuotaPolicy(user.globalQuotaOverride),
      usage: ensureUsage(user.id),
      disabled: user.disabledAt !== null,
      hasPassword: Boolean(user.passwordHash),
      invitePending: Boolean(user.inviteTokenHash && user.inviteExpiresAt && user.inviteExpiresAt > now),
      aiProvider: settings.provider,
      aiModel: settings.model ?? "",
      aiBaseUrl: settings.baseUrl ?? "",
      openrouterDataCollection: settings.openrouterDataCollection,
      aiKeyState: settings.apiKeyEnc ? apiKeyState(settings.apiKeyEnc) : "none",
      scorer: settings.scorer,
      openrouterScoringModel: settings.openrouterScoringModel ?? "",
      openrouterScoringDataCollection: settings.openrouterScoringDataCollection,
      scoringKeyStates: {
        JEV: userScoring.keys.JEV?.keyState ?? "none",
        DECISIONS: userScoring.keys.DECISIONS?.keyState ?? "none",
        OPENROUTER: userScoring.keys.OPENROUTER?.keyState ?? "none",
      },
      jsearchKeyState: jobKeyStateOf(settings.portalKeysEnc.JSEARCH?.key ?? settings.jsearchKeyEnc),
      adzunaAppId: settings.portals?.ADZUNA?.fields.appId ?? settings.adzunaAppId ?? "",
      adzunaKeyState: jobKeyStateOf(settings.portalKeysEnc.ADZUNA?.key ?? settings.adzunaKeyEnc),
      customPortals,
      health: {
        agentEnabled: settings.agentEnabled,
        enabledAgentSearches: enabledAgentByUserId.get(user.id) ?? 0,
        pausedChannels: pausedChannelsByUserId.get(user.id) ?? 0,
        google: {
          connected: Boolean(googleAcct),
          email: googleAcct?.email ?? null,
          lastSyncAt: googleAcct?.lastSyncAt ? googleAcct.lastSyncAt.toISOString() : null,
          problem: googleProblem,
        },
      },
      lastSignInAt: user.lastSignInAt ? user.lastSignInAt.toISOString() : null,
      applicationCount: countByUserId.get(user.id) ?? 0,
      createdAt: user.createdAt.toISOString(),
    });
  }

  const globalSaved = settingsFromRows(settingRowsByUser.get("") ?? []);
  const globalInstalled = parseInstalledPortalRows(installedRowsByUser.get("") ?? []);
  const resolvedGlobalAi = resolveAiConfig(globalSaved, env);
  const resolvedGlobalJobs = resolveJobSearchConfig(globalSaved, env, undefined, globalInstalled);
  const resolvedGlobalScoring = resolveScoringConfig(globalSaved, env);
  const googleClient = resolveGoogleClient(globalSaved, env);
  const inviteSmtp = resolveInviteSmtp(globalSaved, env);

  // Refresh global OpenRouter snapshots if global OpenRouter keys are configured.
  const globalScoringOrKey = scorerKey(resolvedGlobalScoring, "OPENROUTER").key;
  await Promise.all([
    resolvedGlobalAi.apiKey && isOpenRouterBaseUrl(resolvedGlobalAi.baseUrl)
      ? refreshOpenRouterQuotaIfStale({ apiKey: resolvedGlobalAi.apiKey, ownerUserId: "", scope: "ai:OPENROUTER", now })
      : Promise.resolve(null),
    globalScoringOrKey
      ? refreshOpenRouterQuotaIfStale({ apiKey: globalScoringOrKey, ownerUserId: "", scope: "scoring:OPENROUTER", now })
      : Promise.resolve(null),
  ]);

  const [
    aiTokensDay,
    aiTokensMonth,
    scoringCallsDay,
    scoringCallsMonth,
    portalSearchesDay,
    portalSearchesMonth,
    refreshedSnapshots,
    lastNightlyAt,
    allBackups,
  ] = await Promise.all([
    sumAiTokens({ keySource: KeySource.GLOBAL, since: day.start }),
    sumAiTokens({ keySource: KeySource.GLOBAL, since: month.start }),
    countScoringCalls({ keySource: KeySource.GLOBAL, since: day.start }),
    countScoringCalls({ keySource: KeySource.GLOBAL, since: month.start }),
    countPortalSearches({ keySource: KeySource.GLOBAL, since: day.start }),
    countPortalSearches({ keySource: KeySource.GLOBAL, since: month.start }),
    globalScoringOrKey || (resolvedGlobalAi.apiKey && isOpenRouterBaseUrl(resolvedGlobalAi.baseUrl))
      ? runUnscoped(() => prisma.quotaSnapshot.findMany({ where: { userId: "" }, orderBy: { scope: "asc" } }))
      : Promise.resolve(globalSnapshots),
    lastNightlyBackup().catch(() => null),
    listAllBackups().catch(() => []),
  ]);

  const jsearchPortal = portalSetup(resolvedGlobalJobs, "JSEARCH")!;
  const adzunaPortal = portalSetup(resolvedGlobalJobs, "ADZUNA")!;
  const baPortal = portalSetup(resolvedGlobalJobs, "ARBEITSAGENTUR")!;
  const activeSource =
    resolvedGlobalJobs.portals.find((portal): portal is typeof portal & { id: (typeof JOB_SOURCES)[number] } =>
      portal.on && (JOB_SOURCES as readonly string[]).includes(portal.id),
    )?.id ?? "OFF";
  const globalJobView = jobSearchView(resolvedGlobalJobs);

  const userSegmentToEmail = new Map<string, string>();
  for (const user of users) {
    userSegmentToEmail.set(user.id.replace(/[^a-zA-Z0-9_-]/g, "_"), user.email);
  }

  const pingChoice = usagePingChoice(globalSaved);

  return {
    users: summaries,
    globalSettings: {
      keyPreference: globalSaved.keyPreference,
      ai: {
        provider: resolvedGlobalAi.provider,
        baseUrl: resolvedGlobalAi.baseUrl,
        model: resolvedGlobalAi.model ?? "",
        keyState: keyStateOf(globalSaved, resolvedGlobalAi),
        timeoutSeconds: globalSaved.aiTimeoutSeconds,
        openrouterDataCollection: resolvedGlobalAi.openrouterDataCollection ?? "deny",
        lastTest: globalSaved.aiTest,
      },
      jobSearch: {
        source: activeSource,
        jsearch: {
          host: (jsearchPortal.fields.host as JSearchHost | undefined) ?? "openwebninja",
          keyState: jsearchPortal.keys.key?.state ?? "none",
        },
        adzuna: {
          appId: adzunaPortal.fields.appId ?? "",
          keyState: adzunaPortal.keys.key?.state ?? "none",
        },
        arbeitsagentur: {
          offered: baPortal.offered,
          acceptedAt: baPortal.acceptedAt,
        },
        freehire: { host: new URL(resolvedGlobalJobs.freehire.url).host },
        portals: globalJobView.portals,
      },
      scoring: scoringView(resolvedGlobalScoring),
      globalPoolQuotas: globalSaved.globalPoolQuotas,
      defaultUserShareQuotas: globalSaved.defaultUserShareQuotas,
      poolUsage: {
        aiTokensDay,
        aiTokensMonth,
        scoringCallsDay,
        scoringCallsMonth,
        portalSearchesDay,
        portalSearchesMonth,
        snapshots: refreshedSnapshots.map((s) => {
          const rawObj = s.raw && typeof s.raw === "object" && !Array.isArray(s.raw) ? (s.raw as Record<string, unknown>) : {};
          return {
            scope: s.scope,
            remaining: s.remaining,
            limit: s.limit,
            unit: s.unit,
            resetsAt: s.resetsAt ? s.resetsAt.toISOString() : null,
            ...(typeof rawObj.usage === "number" ? { usage: rawObj.usage } : {}),
            ...(typeof rawObj.isFreeTier === "boolean" ? { isFreeTier: rawObj.isFreeTier } : {}),
          };
        }),
      },
    },
    instanceSettings: {
      smtp: inviteSmtp.view,
      googleClient: {
        id: googleClient.id,
        idState: googleClient.idState,
        secretState: googleClient.secretState,
        redirectPath: CALLBACK_PATH,
      },
      backups: {
        nightlyOn: globalSaved.nightlyBackup,
        retentionDays: env.DOSSIER_BACKUP_RETENTION_DAYS ?? 14,
        dir: backupsRootDir(),
        lastNightlyAt: lastNightlyAt ? lastNightlyAt.toISOString() : null,
        problem: globalSaved.backupProblem,
      },
      jobRetentionHours: globalSaved.jobRetentionHours,
      updates: {
        daily: globalSaved.updateCheck,
        available: availableUpdate(globalSaved),
        disabled: env.DOSSIER_RELEASES_REPO === "off",
        upgradeGuideUrl: upgradeGuideUrlFor(env.DOSSIER_RELEASES_REPO),
      },
      usagePing: {
        host: USAGE_PING_HOST,
        choice: pingChoice.choice,
        source: pingChoice.source,
        id: globalSaved.usagePingId,
        production: process.env.NODE_ENV === "production",
      },
      about: {
        version: appVersion,
        databaseEngine: sqlite ? "SQLite" : "PostgreSQL",
        databaseSize: databaseSizeRows?.[0] ? formatBytes(Number(databaseSizeRows[0].size)) : null,
        totalUsers: users.length,
        totalApplications,
      },
    },
    operations: {
      jobs: recentJobs.map((job) => ({
        id: job.id,
        userId: job.userId,
        userEmail: userEmailById.get(job.userId) ?? (job.userId || "system"),
        type: job.type,
        status: job.status,
        step: job.step,
        error: job.error,
        createdAt: job.createdAt.toISOString(),
        startedAt: job.startedAt ? job.startedAt.toISOString() : null,
        finishedAt: job.finishedAt ? job.finishedAt.toISOString() : null,
      })),
      lockouts: throttles.map((t) => ({
        key: t.key,
        failures: t.failures,
        windowStart: t.windowStart.toISOString(),
        blockedUntil: t.blockedUntil ? t.blockedUntil.toISOString() : null,
        active: Boolean(t.blockedUntil && t.blockedUntil > now),
        updatedAt: t.updatedAt.toISOString(),
      })),
      backups: allBackups.map((b) => ({
        dirSegment: b.dirSegment,
        userLabel: b.dirSegment === "_root" ? "Instance root" : (userSegmentToEmail.get(b.dirSegment) ?? b.dirSegment),
        file: b.name,
        modifiedAt: b.modified.toISOString(),
        sizeBytes: b.sizeBytes,
      })),
    },
  };
}
