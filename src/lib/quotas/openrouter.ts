import "server-only";

import { z } from "zod";

import { runUnscoped } from "@/lib/auth/user-context";
import { prisma } from "@/lib/prisma";

import { utcDayWindow, utcMonthWindow } from "./index";

export const OPENROUTER_KEY_INFO_URL = "https://openrouter.ai/api/v1/key";
export const OPENROUTER_CACHE_TTL_MS = 5 * 60 * 1000;
export const OPENROUTER_PROBE_TIMEOUT_MS = 5_000;

const openRouterKeyDataSchema = z.object({
  data: z.object({
    usage: z.number().nonnegative().optional(),
    usage_daily: z.number().nonnegative().nullable().optional(),
    usage_monthly: z.number().nonnegative().nullable().optional(),
    limit: z.number().nonnegative().nullable().optional(),
    limit_remaining: z.number().nullable().optional(),
    limit_reset: z.string().nullable().optional(),
    is_free_tier: z.boolean().optional(),
  }),
});

export type OpenRouterQuotaReading = {
  remaining: number | null;
  limit: number | null;
  usage: number;
  usageDaily: number | null;
  usageMonthly: number | null;
  resetsAt: Date | null;
  isFreeTier: boolean;
  updatedAt: Date;
};

function nextUtcMonday(now: Date): Date {
  const day = now.getUTCDay(); // 0 = Sun ... 6 = Sat
  const daysUntilMonday = day === 0 ? 1 : 8 - day;
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + daysUntilMonday, 0, 0, 0, 0));
}

function resetDateForKind(limitReset: string | null | undefined, now: Date): Date | null {
  if (!limitReset) return null;
  const kind = limitReset.trim().toLowerCase();
  if (kind === "daily") return utcDayWindow(now).resetsAt;
  if (kind === "monthly") return utcMonthWindow(now).resetsAt;
  if (kind === "weekly") return nextUtcMonday(now);
  return null;
}

export function parseOpenRouterKeyPayload(raw: unknown, now = new Date()): OpenRouterQuotaReading | null {
  const parsed = openRouterKeyDataSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { data } = parsed.data;
  return {
    remaining: typeof data.limit_remaining === "number" ? Math.max(0, data.limit_remaining) : null,
    limit: typeof data.limit === "number" ? data.limit : null,
    usage: data.usage ?? 0,
    usageDaily: data.usage_daily ?? null,
    usageMonthly: data.usage_monthly ?? null,
    resetsAt: resetDateForKind(data.limit_reset, now),
    isFreeTier: Boolean(data.is_free_tier),
    updatedAt: now,
  };
}

function canReadWriteQuotaSnapshot(): boolean {
  try {
    const p = prisma as { quotaSnapshot?: { findUnique?: unknown; upsert?: unknown } };
    return Boolean(p.quotaSnapshot?.findUnique && p.quotaSnapshot?.upsert);
  } catch {
    return false;
  }
}

function readingFromSnapshot(snap: {
  remaining: number | null;
  limit: number | null;
  resetsAt: Date | null;
  raw: unknown;
  updatedAt: Date;
}): OpenRouterQuotaReading {
  const rawObj = snap.raw && typeof snap.raw === "object" && !Array.isArray(snap.raw) ? (snap.raw as Record<string, unknown>) : {};
  return {
    remaining: snap.remaining,
    limit: snap.limit,
    usage: typeof rawObj.usage === "number" ? rawObj.usage : 0,
    usageDaily: typeof rawObj.usageDaily === "number" ? rawObj.usageDaily : null,
    usageMonthly: typeof rawObj.usageMonthly === "number" ? rawObj.usageMonthly : null,
    resetsAt: snap.resetsAt,
    isFreeTier: Boolean(rawObj.isFreeTier),
    updatedAt: snap.updatedAt,
  };
}

/**
 * Queries OpenRouter's `GET /api/v1/key` credit endpoint when the cached
 * `QuotaSnapshot` for `(ownerUserId, scope)` is missing or older than `ttlMs` (default 5 minutes).
 * Never throws so unreachable OpenRouter endpoints cannot degrade Settings or `/usage`.
 */
export async function refreshOpenRouterQuotaIfStale({
  apiKey,
  ownerUserId,
  scope,
  now = new Date(),
  ttlMs = OPENROUTER_CACHE_TTL_MS,
  timeoutMs = OPENROUTER_PROBE_TIMEOUT_MS,
  fetchImpl = fetch,
}: {
  apiKey: string;
  ownerUserId: string;
  scope: "ai:OPENROUTER" | "scoring:OPENROUTER";
  now?: Date;
  ttlMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<OpenRouterQuotaReading | null> {
  if (!apiKey.trim()) return null;

  const dbAvailable = canReadWriteQuotaSnapshot();
  const existing = dbAvailable
    ? await runUnscoped(() =>
        prisma.quotaSnapshot.findUnique({
          where: { userId_scope: { userId: ownerUserId, scope } },
        }),
      ).catch(() => null)
    : null;

  if (existing && now.getTime() - existing.updatedAt.getTime() < ttlMs) {
    return readingFromSnapshot(existing);
  }

  try {
    const response = await fetchImpl(OPENROUTER_KEY_INFO_URL, {
      method: "GET",
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: "application/json",
      },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return existing ? readingFromSnapshot(existing) : null;
    }

    const payload: unknown = await response.json().catch(() => null);
    const reading = parseOpenRouterKeyPayload(payload, now);
    if (!reading) return existing ? readingFromSnapshot(existing) : null;

    if (dbAvailable) {
      const raw = {
        usage: reading.usage,
        usageDaily: reading.usageDaily,
        usageMonthly: reading.usageMonthly,
        isFreeTier: reading.isFreeTier,
      };
      const saved = await runUnscoped(() =>
        prisma.quotaSnapshot.upsert({
          where: { userId_scope: { userId: ownerUserId, scope } },
          create: {
            userId: ownerUserId,
            scope,
            remaining: reading.remaining,
            limit: reading.limit,
            unit: "credits",
            resetsAt: reading.resetsAt,
            raw,
          },
          update: {
            remaining: reading.remaining,
            limit: reading.limit,
            unit: "credits",
            resetsAt: reading.resetsAt,
            raw,
          },
        }),
      ).catch(() => null);
      if (saved) return readingFromSnapshot(saved);
    }

    return reading;
  } catch {
    return existing ? readingFromSnapshot(existing) : null;
  }
}
