import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KeySource } from "@/generated/prisma/enums";
import { json, stubFetch } from "@/lib/ai/test-http";
import { runWithUserId } from "@/lib/auth/user-context";
import { builtInAdapter } from "@/lib/portals/adapters";
import { EMPTY_QUERY } from "@/lib/job-search/search";
import { jsearchV2LastPage } from "@/test/job-search-fixtures";

import { captureRateLimitHeaders, parseRateLimitHeaders, parseResetHeader } from "./headers";
import { OPENROUTER_KEY_INFO_URL, parseOpenRouterKeyPayload, refreshOpenRouterQuotaIfStale } from "./openrouter";

const storedSnapshots = vi.hoisted(() => new Map<string, {
  userId: string;
  scope: string;
  remaining: number | null;
  limit: number | null;
  unit: string;
  resetsAt: Date | null;
  raw: unknown;
  updatedAt: Date;
}>());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    quotaSnapshot: {
      findUnique: vi.fn(async ({ where }: { where: { userId_scope: { userId: string; scope: string } } }) => {
        const key = `${where.userId_scope.userId}|${where.userId_scope.scope}`;
        return storedSnapshots.get(key) ?? null;
      }),
      upsert: vi.fn(async ({ where, create, update }: {
        where: { userId_scope: { userId: string; scope: string } };
        create: { userId: string; scope: string; remaining: number | null; limit: number | null; unit: string; resetsAt: Date | null; raw?: unknown };
        update: { remaining: number | null; limit: number | null; unit: string; resetsAt: Date | null; raw?: unknown };
      }) => {
        const key = `${where.userId_scope.userId}|${where.userId_scope.scope}`;
        const existing = storedSnapshots.get(key);
        const next = existing
          ? { ...existing, ...update, updatedAt: new Date() }
          : { ...create, raw: create.raw ?? null, updatedAt: new Date() };
        storedSnapshots.set(key, next);
        return next;
      }),
    },
  },
}));

beforeEach(() => {
  storedSnapshots.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("HTTP rate-limit header telemetry", () => {
  const fixedNow = new Date("2026-12-06T12:00:00.000Z");

  it("parses RapidAPI/JSearch x-ratelimit-requests-* headers and standard retry-after on 429", () => {
    const rapidHeaders = new Headers({
      "x-ratelimit-requests-remaining": "142",
      "x-ratelimit-requests-limit": "200",
      "x-ratelimit-requests-reset": "3600",
    });
    const snap = parseRateLimitHeaders(rapidHeaders, 200, fixedNow);
    expect(snap).toEqual({
      remaining: 142,
      limit: 200,
      resetsAt: new Date("2026-12-06T13:00:00.000Z"),
      unit: "requests",
      raw: {
        status: 200,
        remaining: 142,
        limit: 200,
        resetsAt: "2026-12-06T13:00:00.000Z",
      },
    });

    const throttledHeaders = new Headers({ "retry-after": "120" });
    const throttled = parseRateLimitHeaders(throttledHeaders, 429, fixedNow);
    expect(throttled?.remaining).toBe(0);
    expect(throttled?.resetsAt?.toISOString()).toBe("2026-12-06T12:02:00.000Z");

    // Epoch seconds, duration strings, and HTTP-dates parse cleanly.
    expect(parseResetHeader("1796560800", fixedNow)?.toISOString()).toBe(new Date(1796560800 * 1000).toISOString());
    expect(parseResetHeader("2m30s", fixedNow)?.toISOString()).toBe("2026-12-06T12:02:30.000Z");
  });

  it("captures portal rate-limit headers in engine.ts into personal (USER) or global (userId = '') QuotaSnapshot", async () => {
    stubFetch(() =>
      new Response(JSON.stringify(jsearchV2LastPage), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-ratelimit-requests-remaining": "87",
          "x-ratelimit-requests-limit": "500",
          "x-ratelimit-requests-reset": "1800",
        },
      }),
    );

    const jsearch = builtInAdapter("JSEARCH");
    await runWithUserId("alice", async () => {
      await jsearch.search(
        { ...EMPTY_QUERY, keywords: "engineer", country: "us" },
        { key: "rk-alice", host: "rapidapi" },
        null,
        { keySource: KeySource.USER, now: fixedNow },
      );
    });

    expect(storedSnapshots.get("alice|portal:JSEARCH")).toMatchObject({
      userId: "alice",
      scope: "portal:JSEARCH",
      remaining: 87,
      limit: 500,
      unit: "requests",
    });

    // A GLOBAL portal call stores under userId = "" even when run inside a user context.
    await runWithUserId("alice", async () => {
      await captureRateLimitHeaders({
        headers: new Headers({ "x-ratelimit-remaining": "19", "x-ratelimit-limit": "100" }),
        status: 200,
        scope: "portal:ADZUNA",
        keySource: KeySource.GLOBAL,
        now: fixedNow,
      });
    });
    expect(storedSnapshots.get("|portal:ADZUNA")).toMatchObject({
      userId: "",
      scope: "portal:ADZUNA",
      remaining: 19,
      limit: 100,
    });
  });
});

describe("OpenRouter /api/v1/key cached balance telemetry", () => {
  it("fetches live OpenRouter credits, caches for 5 minutes, refreshes when stale, and survives upstream errors", async () => {
    const t0 = new Date("2026-12-06T14:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(t0);

    let fetchCount = 0;
    const requests = stubFetch(() => {
      fetchCount += 1;
      if (fetchCount === 1) {
        return json({
          data: {
            usage: 2.5,
            usage_daily: 0.4,
            usage_monthly: 2.5,
            limit: 20,
            limit_remaining: 17.5,
            limit_reset: "monthly",
            is_free_tier: false,
          },
        });
      }
      if (fetchCount === 2) {
        return new Response("Bad Gateway", { status: 502 });
      }
      return json({
        data: {
          usage: 3.25,
          usage_daily: 1.15,
          usage_monthly: 3.25,
          limit: 20,
          limit_remaining: 16.75,
          limit_reset: "monthly",
          is_free_tier: false,
        },
      });
    });

    const first = await refreshOpenRouterQuotaIfStale({
      apiKey: "sk-or-v1-abc",
      ownerUserId: "alice",
      scope: "ai:OPENROUTER",
      now: t0,
    });
    expect(first).toMatchObject({
      remaining: 17.5,
      limit: 20,
      usage: 2.5,
      usageDaily: 0.4,
      usageMonthly: 2.5,
      isFreeTier: false,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].url.href).toBe(OPENROUTER_KEY_INFO_URL);
    expect(requests[0].headers.get("authorization")).toBe("Bearer sk-or-v1-abc");

    // Within 5-minute TTL (2 minutes later): returns cached reading without hitting OpenRouter again.
    const t2m = new Date(t0.getTime() + 2 * 60 * 1000);
    vi.setSystemTime(t2m);
    const cachedReading = await refreshOpenRouterQuotaIfStale({
      apiKey: "sk-or-v1-abc",
      ownerUserId: "alice",
      scope: "ai:OPENROUTER",
      now: t2m,
    });
    expect(cachedReading?.remaining).toBe(17.5);
    expect(requests).toHaveLength(1);

    // After 6 minutes (stale) when OpenRouter returns 502: returns stale reading without throwing!
    const t6m = new Date(t0.getTime() + 6 * 60 * 1000);
    vi.setSystemTime(t6m);
    const fallbackReading = await refreshOpenRouterQuotaIfStale({
      apiKey: "sk-or-v1-abc",
      ownerUserId: "alice",
      scope: "ai:OPENROUTER",
      now: t6m,
    });
    expect(fallbackReading?.remaining).toBe(17.5);
    expect(requests).toHaveLength(2);

    // Next stale check succeeds and updates cached balance to 16.75.
    const t7m = new Date(t0.getTime() + 7 * 60 * 1000);
    vi.setSystemTime(t7m);
    const refreshed = await refreshOpenRouterQuotaIfStale({
      apiKey: "sk-or-v1-abc",
      ownerUserId: "alice",
      scope: "ai:OPENROUTER",
      now: t7m,
    });
    expect(refreshed?.remaining).toBe(16.75);
    expect(requests).toHaveLength(3);

    // Uncapped OpenRouter key (limit = null, limit_remaining = null) parses cleanly.
    expect(parseOpenRouterKeyPayload({ data: { usage: 0.85, limit: null, limit_remaining: null, is_free_tier: true } }, t0)).toMatchObject({
      remaining: null,
      limit: null,
      usage: 0.85,
      isFreeTier: true,
    });
  });
});
