import "server-only";

import { KeySource } from "@/generated/prisma/enums";
import { currentUserId, runUnscoped } from "@/lib/auth/user-context";
import { prisma } from "@/lib/prisma";

export type ParsedRateLimitSnapshot = {
  remaining: number | null;
  limit: number | null;
  resetsAt: Date | null;
  unit: string;
  raw: Record<string, string | number>;
};

function parseFiniteNumber(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function parseDurationMs(value: string): number | null {
  const match = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2] && !match[3] && !match[4])) return null;
  const hours = match[1] ? Number(match[1]) * 3_600_000 : 0;
  const minutes = match[2] ? Number(match[2]) * 60_000 : 0;
  const seconds = match[3] ? Number(match[3]) * 1_000 : 0;
  const millis = match[4] ? Number(match[4]) : 0;
  return hours + minutes + seconds + millis;
}

export function parseResetHeader(raw: string | null, now = new Date()): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric >= 0) {
    if (numeric > 1_000_000_000_000) return new Date(numeric);
    if (numeric > 1_000_000_000) return new Date(numeric * 1_000);
    return new Date(now.getTime() + numeric * 1_000);
  }

  const durationMs = parseDurationMs(trimmed);
  if (durationMs !== null) {
    return new Date(now.getTime() + durationMs);
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return new Date(parsedDate);
  }
  return null;
}

/**
 * Extracts rate-limit quota telemetry from standard and RapidAPI/JSearch HTTP headers.
 */
export function parseRateLimitHeaders(headers: Headers, status: number, now = new Date()): ParsedRateLimitSnapshot | null {
  const remaining =
    parseFiniteNumber(headers.get("x-ratelimit-requests-remaining")) ??
    parseFiniteNumber(headers.get("x-ratelimit-remaining")) ??
    parseFiniteNumber(headers.get("ratelimit-remaining"));

  const limit =
    parseFiniteNumber(headers.get("x-ratelimit-requests-limit")) ??
    parseFiniteNumber(headers.get("x-ratelimit-limit")) ??
    parseFiniteNumber(headers.get("ratelimit-limit"));

  const resetsAt =
    parseResetHeader(headers.get("x-ratelimit-requests-reset"), now) ??
    parseResetHeader(headers.get("x-ratelimit-reset"), now) ??
    parseResetHeader(headers.get("ratelimit-reset"), now) ??
    parseResetHeader(headers.get("retry-after"), now);

  if (remaining === null && limit === null && !(status === 429 && resetsAt !== null)) {
    return null;
  }

  const effectiveRemaining = remaining ?? (status === 429 ? 0 : null);
  const raw: Record<string, string | number> = { status };
  if (effectiveRemaining !== null) raw.remaining = effectiveRemaining;
  if (limit !== null) raw.limit = limit;
  if (resetsAt) raw.resetsAt = resetsAt.toISOString();

  return {
    remaining: effectiveRemaining,
    limit,
    resetsAt,
    unit: "requests",
    raw,
  };
}

function canWriteQuotaSnapshot(): boolean {
  try {
    return Boolean((prisma as { quotaSnapshot?: { upsert?: unknown } }).quotaSnapshot?.upsert);
  } catch {
    return false;
  }
}

/**
 * Passively records HTTP rate-limit headers into `QuotaSnapshot` for either the
 * active user (`keySource = USER`) or the shared global pool (`keySource = GLOBAL`, `userId = ""`).
 */
export async function captureRateLimitHeaders({
  headers,
  status,
  scope,
  keySource = KeySource.USER,
  userId,
  now = new Date(),
}: {
  headers: Headers;
  status: number;
  scope: string;
  keySource?: KeySource;
  userId?: string;
  now?: Date;
}): Promise<ParsedRateLimitSnapshot | null> {
  const parsed = parseRateLimitHeaders(headers, status, now);
  if (!parsed || !canWriteQuotaSnapshot()) return parsed;

  const ownerUserId = keySource === KeySource.GLOBAL ? "" : (userId ?? currentUserId());
  try {
    await runUnscoped(() =>
      prisma.quotaSnapshot.upsert({
        where: { userId_scope: { userId: ownerUserId, scope } },
        create: {
          userId: ownerUserId,
          scope,
          remaining: parsed.remaining,
          limit: parsed.limit,
          unit: parsed.unit,
          resetsAt: parsed.resetsAt,
          raw: parsed.raw,
        },
        update: {
          remaining: parsed.remaining,
          limit: parsed.limit,
          unit: parsed.unit,
          resetsAt: parsed.resetsAt,
          raw: parsed.raw,
        },
      }),
    );
  } catch {
    // Passive telemetry must never fail live portal or AI calls.
  }
  return parsed;
}
