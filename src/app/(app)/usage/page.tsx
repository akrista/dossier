import type { Metadata } from "next";

import { verifySession } from "@/lib/auth/session";
import { periodFromParam } from "@/lib/dashboard";
import { loadUserQuotaOverview } from "@/lib/quotas/overview";
import { userTimeZone } from "@/lib/time-zone";
import { loadUsage, type UsageKeyFilter } from "@/lib/usage-data";

import { UsageScreen } from "./usage-screen";

export const metadata: Metadata = { title: "Usage" };

function keyFilterFromParam(raw: string | string[] | undefined): UsageKeyFilter {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (val === "user" || val === "USER") return "USER";
  if (val === "global" || val === "GLOBAL") return "GLOBAL";
  return "all";
}

/** Tokens used per AI task (#290). `?period=` picks the time filter, the last 30 days unless it says otherwise. */
export default async function UsagePage({ searchParams }: PageProps<"/usage">) {
  await verifySession();
  const [params, timeZone] = await Promise.all([searchParams, userTimeZone()]);
  const period = periodFromParam(params.period) ?? "30d";
  const keyFilter = keyFilterFromParam(params.source);
  const [{ figures, countingSince }, quotaOverview] = await Promise.all([
    loadUsage(period, undefined, keyFilter),
    loadUserQuotaOverview(),
  ]);
  return (
    <UsageScreen
      figures={figures}
      period={period}
      keyFilter={keyFilter}
      quotaOverview={quotaOverview}
      countingSince={countingSince}
      timeZone={timeZone}
    />
  );
}
