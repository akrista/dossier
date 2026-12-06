import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AiProvider, KeyPreference, KeySource, UserRole } from "@/generated/prisma/enums";
import { encryptApiKey } from "@/lib/ai/api-key";
import { getAiProvider } from "@/lib/ai";
import { json, stubFetch } from "@/lib/ai/test-http";
import { runUnscoped, runWithUserContext } from "@/lib/auth/user-context";
import { clearJobSearchCache } from "@/lib/job-search/cache";
import { askSource } from "@/lib/job-search/find";
import { EMPTY_QUERY } from "@/lib/job-search/search";
import { demoProfile } from "@/lib/demo-profile";
import { DEFAULT_WORKPLACE } from "@/lib/profile-workplace";
import { loadUserQuotaOverview } from "@/lib/quotas/overview";
import { loadPostingScorer } from "@/lib/scoring";
import { encryptSecret, JOB_SOURCE_KEY, OPENROUTER_SCORING_KEY } from "@/lib/secrets";
import { saveGlobalSettings, saveUserSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";
import { jsearchV2LastPage } from "@/test/job-search-fixtures";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "q".repeat(32) } }));

const prisma = () => db.client!;

beforeEach(async () => {
  clearJobSearchCache();
  vi.unstubAllGlobals();
  await resetDatabase(prisma());
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await prisma().$disconnect();
});

const aliceCtx = {
  userId: "alice",
  role: UserRole.USER,
  allowGlobalKeys: true,
  keyPreference: KeyPreference.USER_FIRST,
};

async function seedUsers() {
  await runUnscoped(async () => {
    await prisma().user.createMany({
      data: [
        {
          id: "alice",
          email: "alice@example.com",
          name: "Alice",
          role: UserRole.USER,
          allowGlobalKeys: true,
          keyPreference: KeyPreference.USER_FIRST,
        },
        {
          id: "bob",
          email: "bob@example.com",
          name: "Bob",
          role: UserRole.USER,
          allowGlobalKeys: true,
          keyPreference: KeyPreference.GLOBAL_FIRST,
        },
        {
          id: "charlie",
          email: "charlie@example.com",
          name: "Charlie",
          role: UserRole.USER,
          allowGlobalKeys: true,
          keyPreference: KeyPreference.USER_FIRST,
        },
      ],
    });
  });
}

describe("pre-flight quota enforcement and dual-key failover", () => {
  it("fails over AI calls from exhausted BYOK cap to GLOBAL key without calling primary, and records keySource = GLOBAL", async () => {
    await seedUsers();
    await saveGlobalSettings({
      provider: AiProvider.OPENAI,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-global",
      apiKeyEnc: encryptApiKey("sk-global"),
      defaultUserShareQuotas: {
        aiDailyTokens: 50_000,
        aiMonthlyTokens: null,
        scoringDailyCalls: null,
        scoringMonthlyCalls: null,
        portalDailySearches: null,
        portalMonthlySearches: null,
        portals: {},
      },
    });
    await saveUserSettings("alice", {
      provider: AiProvider.OPENAI,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-user",
      apiKeyEnc: encryptApiKey("sk-alice"),
      byokQuotas: {
        aiDailyTokens: 1_000,
        aiMonthlyTokens: null,
        scoringDailyCalls: null,
        scoringMonthlyCalls: null,
        portalDailySearches: null,
        portalMonthlySearches: null,
        portals: {},
      },
    });

    // Seed 1,000 BYOK tokens already used today by Alice.
    await runUnscoped(() =>
      prisma().aiUsage.create({
        data: {
          userId: "alice",
          task: "extract-posting",
          provider: "OPENAI",
          model: "gpt-user",
          keySource: KeySource.USER,
          inputTokens: 700,
          outputTokens: 300,
        },
      }),
    );

    const requests = stubFetch(() =>
      json({
        id: "c1",
        model: "gpt-global",
        choices: [{ index: 0, message: { role: "assistant", content: "Hello from global" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 120, completion_tokens: 40 },
      }),
    );

    const reply = await runWithUserContext(aliceCtx, async () => {
      const provider = await getAiProvider();
      return provider.complete({
        task: "answer-question",
        system: "Be concise.",
        messages: [{ role: "user", content: "Hi" }],
      });
    });

    expect(reply).toBe("Hello from global");
    // Only 1 upstream HTTP call was made — directly with sk-global!
    expect(requests).toHaveLength(1);
    expect(requests[0].headers.get("authorization")).toBe("Bearer sk-global");

    const rows = await runUnscoped(() =>
      prisma().aiUsage.findMany({ where: { userId: "alice", task: "answer-question" } }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].keySource).toBe(KeySource.GLOBAL);
  });

  it("enforces globalPoolQuotas and per-user globalQuotaOverride on GLOBAL_FIRST, failing over to BYOK or blocking without leaking pool totals", async () => {
    await seedUsers();
    await saveGlobalSettings({
      provider: AiProvider.OPENAI,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-global",
      apiKeyEnc: encryptApiKey("sk-global"),
      globalPoolQuotas: {
        aiDailyTokens: 10_000,
        aiMonthlyTokens: null,
        scoringDailyCalls: null,
        scoringMonthlyCalls: null,
        portalDailySearches: 2,
        portalMonthlySearches: null,
        portals: {},
      },
      defaultUserShareQuotas: {
        aiDailyTokens: 5_000,
        aiMonthlyTokens: null,
        scoringDailyCalls: null,
        scoringMonthlyCalls: null,
        portalDailySearches: 1,
        portalMonthlySearches: null,
        portals: {},
      },
      portals: { JSEARCH: { on: true, fields: { host: "openwebninja" }, acceptedAt: null } },
      portalKeysEnc: { JSEARCH: { key: encryptSecret(JOB_SOURCE_KEY, "js-global") } },
    });

    // Give Bob a custom per-user override of 2 portal searches/day, plus his own BYOK JSearch key.
    await runUnscoped(() =>
      prisma().user.update({
        where: { id: "bob" },
        data: {
          globalQuotaOverride: {
            aiDailyTokens: 8_000,
            aiMonthlyTokens: null,
            scoringDailyCalls: null,
            scoringMonthlyCalls: null,
            portalDailySearches: 2,
            portalMonthlySearches: null,
            portals: {},
          },
        },
      }),
    );
    await saveUserSettings("bob", {
      portals: { JSEARCH: { on: true, fields: { host: "openwebninja" }, acceptedAt: null } },
      portalKeysEnc: { JSEARCH: { key: encryptSecret(JOB_SOURCE_KEY, "js-bob-byok") } },
    });

    // Alice already used 2 global portal searches today -> globalPoolQuotas.portalDailySearches (2) is now exhausted!
    await runUnscoped(() =>
      prisma().portalUsage.createMany({
        data: [
          { userId: "alice", portal: "JSEARCH", keySource: KeySource.GLOBAL },
          { userId: "alice", portal: "JSEARCH", keySource: KeySource.GLOBAL },
        ],
      }),
    );

    const requests = stubFetch(() => json(jsearchV2LastPage));
    const bobCtx = {
      userId: "bob",
      role: UserRole.USER,
      allowGlobalKeys: true,
      keyPreference: KeyPreference.GLOBAL_FIRST,
    };

    // Bob's GLOBAL_FIRST search sees global pool exhausted -> skips js-global and dispatches with js-bob-byok!
    const searchRes = await runWithUserContext(bobCtx, () =>
      askSource({ ...EMPTY_QUERY, keywords: "engineer", country: "us" }),
    );
    expect(searchRes).toMatchObject({ ok: true, source: "JSEARCH" });
    expect(requests).toHaveLength(1);
    expect(requests[0].headers.get("x-api-key")).toBe("js-bob-byok");

    const bobPortalRows = await runUnscoped(() => prisma().portalUsage.findMany({ where: { userId: "bob" } }));
    expect(bobPortalRows).toHaveLength(1);
    expect(bobPortalRows[0].keySource).toBe(KeySource.USER);

    // Alice hit her own per-user share cap (2 / 1):
    const aliceBlocked = await runWithUserContext(aliceCtx, () =>
      askSource({ ...EMPTY_QUERY, keywords: "designer", country: "us" }),
    );
    expect(aliceBlocked).toMatchObject({ ok: false, problem: "quota" });
    if (!aliceBlocked.ok) {
      expect(aliceBlocked.message).toContain("Your shared-key daily portal search quota (2 / 1) is exhausted");
    }

    // Charlie has 0 personal searches used (within his 1/day share cap) and no BYOK key:
    // he is blocked by the exhausted global pool WITHOUT revealing global pool numbers ("2 / 2" or "10,000").
    const charlieCtx = {
      userId: "charlie",
      role: UserRole.USER,
      allowGlobalKeys: true,
      keyPreference: KeyPreference.USER_FIRST,
    };
    const blocked = await runWithUserContext(charlieCtx, () =>
      askSource({ ...EMPTY_QUERY, keywords: "designer", country: "us" }),
    );
    expect(blocked).toMatchObject({ ok: false, problem: "quota" });
    if (!blocked.ok) {
      expect(blocked.message).toContain("shared global pool is currently exhausted");
      expect(blocked.message).not.toContain("2 / 2");
      expect(blocked.message).not.toContain("10,000");
    }
  });

  it("enforces dedicated scoring call caps and fails over OpenRouter scoring from USER to GLOBAL", async () => {
    await seedUsers();
    await saveGlobalSettings({
      scorer: "OPENROUTER",
      openrouterScoringKeyEnc: encryptSecret(OPENROUTER_SCORING_KEY, "or-global"),
      openrouterScoringModel: "openai/gpt-6-luna",
    });
    await saveUserSettings("alice", {
      scorer: "OPENROUTER",
      openrouterScoringKeyEnc: encryptSecret(OPENROUTER_SCORING_KEY, "or-alice"),
      openrouterScoringModel: "mistralai/mistral-small-2603",
      byokQuotas: {
        aiDailyTokens: null,
        aiMonthlyTokens: null,
        scoringDailyCalls: 1,
        scoringMonthlyCalls: null,
        portalDailySearches: null,
        portalMonthlySearches: null,
        portals: {},
      },
    });

    await runUnscoped(() =>
      prisma().aiUsage.create({
        data: {
          userId: "alice",
          task: "score-posting-openrouter",
          provider: "OPENROUTER",
          model: "mistralai/mistral-small-2603",
          keySource: KeySource.USER,
          inputTokens: 500,
          outputTokens: 80,
        },
      }),
    );

    const scoreAnswer = {
      requirements: [{ line: 0, kind: "must", covered: true, evidence: "Figma", skill: "Figma" }],
      work: { level: 3, reason: "" },
      extra: { level: 1, reason: "" },
      education: { level: 2, reason: "" },
      seniority: { fit: "fits", reason: "" },
      location: { fit: "fits", reason: "" },
      thin: false,
    };
    const requests = stubFetch(() =>
      json({
        id: "s1",
        model: "openai/gpt-6-luna",
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(scoreAnswer) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 400, completion_tokens: 60 },
      }),
    );

    const profile = { data: demoProfile(), levels: { from: "senior" as const, to: "lead" as const }, workplace: DEFAULT_WORKPLACE };
    const posting = { title: "Designer", company: "Acme", place: "Remote", remote: true, salary: "", description: "- Figma" };

    const scored = await runWithUserContext(aliceCtx, async () => {
      const scorer = await loadPostingScorer();
      return scorer(posting, profile, new AbortController().signal);
    });

    expect(scored.scoredWith).toContain("openai/gpt-6-luna");
    expect(requests).toHaveLength(1);
    expect(requests[0].headers.get("authorization")).toBe("Bearer or-global");

    const latest = await runUnscoped(() =>
      prisma().aiUsage.findMany({ where: { userId: "alice", model: "openai/gpt-6-luna" } }),
    );
    expect(latest).toHaveLength(1);
    expect(latest[0].keySource).toBe(KeySource.GLOBAL);
  });

  it("returns privacy-preserving loadUserQuotaOverview() with zero global pool totals or other users' usage", async () => {
    await seedUsers();
    await saveGlobalSettings({
      provider: AiProvider.OPENAI,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-global",
      apiKeyEnc: encryptApiKey("sk-global"),
      globalPoolQuotas: {
        aiDailyTokens: 777_777,
        aiMonthlyTokens: 9_999_999,
        scoringDailyCalls: null,
        scoringMonthlyCalls: null,
        portalDailySearches: 333,
        portalMonthlySearches: null,
        portals: {},
      },
      defaultUserShareQuotas: {
        aiDailyTokens: 25_000,
        aiMonthlyTokens: null,
        scoringDailyCalls: null,
        scoringMonthlyCalls: null,
        portalDailySearches: 10,
        portalMonthlySearches: null,
        portals: {},
      },
    });

    // Bob consumes 654,321 global tokens — Alice must NEVER see 654,321, 777,777, or 9,999,999!
    await runUnscoped(() =>
      prisma().aiUsage.createMany({
        data: [
          {
            userId: "bob",
            task: "tailor-resume",
            provider: "OPENAI",
            model: "gpt-global",
            keySource: KeySource.GLOBAL,
            inputTokens: 600_000,
            outputTokens: 54_321,
          },
          {
            userId: "alice",
            task: "tailor-resume",
            provider: "OPENAI",
            model: "gpt-global",
            keySource: KeySource.GLOBAL,
            inputTokens: 3_000,
            outputTokens: 1_200,
          },
        ],
      }),
    );

    const overview = await runWithUserContext(aliceCtx, () => loadUserQuotaOverview());
    expect(overview.shared?.ai).toEqual({
      usedDaily: 4_200,
      usedMonthly: 4_200,
      dailyCap: 25_000,
      monthlyCap: null,
    });
    expect(overview.shared?.globalPool.ai).toBe("available");

    const serialized = JSON.stringify(overview);
    expect(serialized).not.toContain("777777");
    expect(serialized).not.toContain("9999999");
    expect(serialized).not.toContain("654321");
    expect(serialized).not.toContain("333");
    expect(serialized).not.toContain("bob");
  });
});
