import type { KeyPreference } from "@/generated/prisma/enums";
import type { Scorer } from "@/lib/scoring/scorers";
import type { QuotaPolicy } from "@/lib/settings";

export type GlobalPoolStatus = "available" | "exhausted" | "unconfigured";

export type QuotaSnapshotView = {
  remaining: number | null;
  limit: number | null;
  unit: string;
  resetsAt: string | null;
  usage?: number | null;
  isFreeTier?: boolean;
};

export type QuotaBucketView = {
  usedDaily: number;
  usedMonthly: number;
  dailyCap: number | null;
  monthlyCap: number | null;
};

export type PortalQuotaItemView = QuotaBucketView & {
  id: string;
  name: string;
  snapshot: QuotaSnapshotView | null;
  agentUsed24h: number;
  agentLimit24h: number;
};

/**
 * Privacy-preserving quota overview safe to serialize to non-admin browsers.
 * Never includes global server pool usage totals or global pool limit numbers.
 */
export type UserQuotaOverview = {
  allowGlobalKeys: boolean;
  keyPreference: KeyPreference;
  resetsDailyAt: string;
  resetsMonthlyAt: string;
  byokCaps: QuotaPolicy;
  byok: {
    ai: QuotaBucketView & { openrouter: QuotaSnapshotView | null };
    scoring: QuotaBucketView & { scorer: Scorer; openrouter: QuotaSnapshotView | null };
    portals: QuotaBucketView & { items: PortalQuotaItemView[] };
  };
  shared: {
    ai: QuotaBucketView;
    scoring: QuotaBucketView;
    portals: QuotaBucketView;
    globalPool: {
      overall: GlobalPoolStatus;
      ai: GlobalPoolStatus;
      scoring: GlobalPoolStatus;
      portals: GlobalPoolStatus;
    };
  } | null;
};
