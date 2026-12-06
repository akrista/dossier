import { beforeEach, describe, expect, it, vi } from "vitest";

import { AiError } from "@/lib/ai/errors";
import { MockProvider } from "@/lib/ai/providers/mock";
import { demoProfile } from "@/lib/demo-profile";
import { DEFAULT_WORKPLACE } from "@/lib/profile-workplace";

import type { ScoringConfig } from "./config";
import type { FactorAnswers } from "./factors";
import { loadPostingScorer, scoringProblem, testScorer } from "./index";

const state = vi.hoisted(() => ({
  config: { scorer: "AI", saved: false, keys: { JEV: { key: null, keyState: "none" } }, openrouterModel: "openai/gpt-6-luna" } as ScoringConfig,
  chain: null as ScoringConfig[] | null,
  aiReady: true,
  provider: null as unknown,
}));

vi.mock("./config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./config")>()),
  loadScoringConfig: async () => state.config,
  loadScoringConfigChain: async () => state.chain ?? [state.config],
}));
vi.mock("@/lib/ai/config", () => ({ isAiConfigured: async () => state.aiReady, loadAiConfig: async () => ({ timeoutMs: 60_000 }) }));
vi.mock("@/lib/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai")>()),
  getAiProvider: async () => state.provider,
  createProvider: () => state.provider,
}));
vi.mock("@/lib/ai/task-options", () => ({ loadTaskOptions: async () => ({ creativity: "BALANCED", strict: true, language: null }) }));
vi.mock("@/lib/usage-data", () => ({ recordUsage: vi.fn() }));
vi.mock("./profile", () => ({ loadScoringProfile: vi.fn() }));

const answers: FactorAnswers = {
  requirements: [{ text: "Figma", mustHave: true, covered: true, evidence: null }],
  work: { value: 1, reason: "Same work." },
  extra: { value: 1, reason: "Projects." },
  education: { value: 1, reason: "Degree." },
  seniority: { fit: "fits", reason: "Level." },
  location: { fit: "fits", reason: "Place." },
  thin: false,
};
vi.mock("./jev", () => ({ scoreWithJev: vi.fn(async () => ({ answers, scoredWith: "score-posting-jev@2 (jev-1.15.0)" })) }));
vi.mock("./typesafe", async (importOriginal) => ({ ...(await importOriginal<typeof import("./typesafe")>()), askJev: vi.fn(async () => ({ model: "jev-1.15.0", answers: {} })) }));
vi.mock("./decisions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./decisions")>()),
  scoreWithDecisions: vi.fn(async () => ({ answers, scoredWith: "score-posting-decisions@1 (gpt-6-luna)" })),
  askDecisions: vi.fn(async () => ({ model: "gpt-6-luna", answers: {}, refusedLines: new Set<number>(), usage: { input: 10, output: 2 } })),
}));

const { scoreWithJev } = await import("./jev");
const { askJev } = await import("./typesafe");
const { scoreWithDecisions } = await import("./decisions");
const { recordUsage } = await import("@/lib/usage-data");

const profile = { data: demoProfile(), levels: { from: "senior" as const, to: "lead" as const }, workplace: DEFAULT_WORKPLACE };
const posting = { title: "Designer", company: "Ledgerly", place: "Amsterdam", remote: false, salary: "", description: "- You know Figma." };
const signal = new AbortController().signal;

beforeEach(() => {
  state.config = { scorer: "AI", saved: false, keys: { JEV: { key: null, keyState: "none" } }, openrouterModel: "openai/gpt-6-luna" };
  state.chain = null;
  state.aiReady = true;
  vi.mocked(scoreWithJev).mockReset();
  vi.mocked(scoreWithJev).mockImplementation(async () => ({ answers, scoredWith: "score-posting-jev@2 (jev-1.15.0)" }));
  vi.mocked(askJev).mockReset();
  vi.mocked(askJev).mockImplementation(async () => ({ model: "jev-1.15.0", answers: {} }));
  vi.mocked(scoreWithDecisions).mockReset();
  vi.mocked(scoreWithDecisions).mockImplementation(async () => ({ answers, scoredWith: "score-posting-decisions@1 (gpt-6-luna)" }));
});

describe("scoringProblem (#274)", () => {
  it("asks for an AI provider, or for the chosen model's key", async () => {
    expect(await scoringProblem()).toBeNull();
    state.aiReady = false;
    expect(await scoringProblem()).toBe("Choose an AI provider in Settings → AI provider first.");

    state.config = { scorer: "JEV", saved: true, keys: { JEV: { key: null, keyState: "none" } }, openrouterModel: "openai/gpt-6-luna" };
    expect(await scoringProblem()).toBe("Enter your TypeSafe key in Settings → Scoring first.");
    expect(await scoringProblem({ ...state.config, keys: { JEV: { key: "ts", keyState: "set" } }, openrouterModel: "openai/gpt-6-luna" })).toBeNull();
  });
});

describe("loadPostingScorer (E25)", () => {
  it("scores with Jev and its key once chosen, and adds its answers up", async () => {
    state.config = { scorer: "JEV", saved: true, keys: { JEV: { key: "ts", keyState: "set" } }, openrouterModel: "openai/gpt-6-luna" };
    state.aiReady = false;
    const score = await loadPostingScorer();
    const { data, scoredWith } = await score(posting, profile, signal);
    expect(scoredWith).toBe("score-posting-jev@2 (jev-1.15.0)");
    expect(data).toMatchObject({ score: 100, breakdown: { cap: null, requirements: answers.requirements } });
    expect(data.reasons[0]).toBe("Requirements 35/35: You show 1 of 1 must-have.");
    // Jev's tokens go to the Usage screen (#290).
    expect(scoreWithJev).toHaveBeenCalledWith(posting, profile, { key: "ts", signal, onUsage: recordUsage });
  });

  it("scores with the AI model's score-posting otherwise, keeping its prompt version", async () => {
    const provider = new MockProvider({
      reply: () => ({
        requirements: [{ line: 0, kind: "must", covered: false, evidence: "", skill: "" }],
        work: { level: 3, reason: "" },
        extra: { level: 3, reason: "" },
        education: { level: 2, reason: "" },
        seniority: { fit: "fits", reason: "" },
        location: { fit: "fits", reason: "" },
        thin: false,
      }),
    });
    state.provider = provider;
    const score = await loadPostingScorer();
    const { data, scoredWith } = await score(posting, profile, signal);
    expect(scoredWith).toBe("score-posting@3");
    // The missing must-have costs its 35 points; the cap of 69 doesn't come into it.
    expect(data.score).toBe(65);
    expect(data.breakdown?.cap).toBeNull();
    expect(data.redFlags).toEqual(["Missing: You know Figma."]);
    expect(provider.calls[0].messages[0].content).toContain("0: You know Figma.");
    expect(scoreWithJev).not.toHaveBeenCalled();
  });

  it("fails with what's missing", async () => {
    state.aiReady = false;
    await expect(loadPostingScorer()).rejects.toThrow(new AiError("config", "Choose an AI provider in Settings → AI provider first."));
    state.config = { scorer: "JEV", saved: true, keys: { JEV: { key: null, keyState: "unreadable" } }, openrouterModel: "openai/gpt-6-luna" };
    await expect(loadPostingScorer()).rejects.toThrow("Your saved TypeSafe key can't be read. Enter it again in Settings → Scoring.");
  });
});

describe("testScorer (E25-2)", () => {
  it("asks the chosen model one short question, or says what's missing", async () => {
    expect(await testScorer("JEV", 1000)).toEqual({ connected: false, message: "Enter your TypeSafe key in Settings → Scoring first." });
    state.config = { scorer: "JEV", saved: true, keys: { JEV: { key: "ts", keyState: "set" } }, openrouterModel: "openai/gpt-6-luna" };
    expect(await testScorer("JEV", 1000)).toEqual({ connected: true, model: "jev-1.15.0", seconds: expect.any(Number) });
  });
});

describe("OpenRouter as a scoring model (E25-4)", () => {
  it("asks the model chosen on OpenRouter, asks its companies not to keep what they're sent, and counts on its own Usage row", async () => {
    const { json, stubFetch } = await import("@/lib/ai/test-http");
    state.config = { scorer: "OPENROUTER", saved: true, keys: { OPENROUTER: { key: "sk-or", keyState: "set" } }, openrouterModel: "mistralai/mistral-small-2603" };
    const answer = {
      requirements: [{ line: 0, kind: "must", covered: true, evidence: "Figma (skill)", skill: "Figma" }],
      work: { level: 3, reason: "" },
      extra: { level: 1, reason: "" },
      education: { level: 2, reason: "" },
      seniority: { fit: "fits", reason: "" },
      location: { fit: "fits", reason: "" },
      thin: false,
    };
    const requests = stubFetch(() =>
      json({ id: "x", model: "mistralai/mistral-small-2603", choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(answer) }, finish_reason: "stop" }], usage: { prompt_tokens: 900, completion_tokens: 120 } }),
    );
    try {
      const score = await loadPostingScorer();
      const { data, scoredWith } = await score(posting, profile, signal);
      expect(scoredWith).toBe("score-posting@3 (mistralai/mistral-small-2603)");
      expect(data.breakdown?.requirements).toEqual([{ text: "You know Figma.", mustHave: true, covered: true, evidence: "Figma (skill)", skill: "Figma" }]);
      expect(requests[0].url.href).toBe("https://openrouter.ai/api/v1/chat/completions");
      expect(requests[0].headers.get("authorization")).toBe("Bearer sk-or");
      expect(requests[0].body).toMatchObject({ model: "mistralai/mistral-small-2603", provider: { data_collection: "deny" } });
      expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ task: "score-posting-openrouter", provider: "OPENROUTER", model: "mistralai/mistral-small-2603" }));

      state.config = {
        scorer: "OPENROUTER",
        saved: true,
        keys: { OPENROUTER: { key: "sk-or", keyState: "set" } },
        openrouterModel: "nvidia/nemotron-3-ultra-550b-a55b:free",
        openrouterDataCollection: "allow",
      };
      const freeScore = await loadPostingScorer();
      await freeScore(posting, profile, signal);
      expect(requests[1].body).toMatchObject({
        model: "nvidia/nemotron-3-ultra-550b-a55b:free",
        provider: { data_collection: "allow" },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("asks for its key first", async () => {
    state.config = { scorer: "OPENROUTER", saved: true, keys: { OPENROUTER: { key: null, keyState: "none" } }, openrouterModel: "openai/gpt-6-luna" };
    expect(await scoringProblem()).toBe("Enter your OpenRouter key in Settings → Scoring first.");
  });
});

describe("Scoring key failover across JEV, DECISIONS, and OPENROUTER", () => {
  it("retries JEV once with the secondary key on auth, rate-limited, or busy errors, and not on invalid-output", async () => {
    state.chain = [
      { scorer: "JEV", saved: true, keys: { JEV: { key: "ts_primary", keyState: "set" } }, openrouterModel: "openai/gpt-6-luna" },
      { scorer: "JEV", saved: true, keys: { JEV: { key: "ts_secondary", keyState: "env" } }, openrouterModel: "openai/gpt-6-luna" },
    ];

    for (const kind of ["auth", "rate-limited", "busy"] as const) {
      vi.mocked(scoreWithJev)
        .mockRejectedValueOnce(new AiError(kind, `Primary ${kind} failure`))
        .mockResolvedValueOnce({ answers, scoredWith: "score-posting-jev@2 (jev-1.15.0)" });
      const score = await loadPostingScorer();
      const result = await score(posting, profile, signal);
      expect(result.scoredWith).toBe("score-posting-jev@2 (jev-1.15.0)");
      expect(scoreWithJev).toHaveBeenNthCalledWith(1, posting, profile, expect.objectContaining({ key: "ts_primary" }));
      expect(scoreWithJev).toHaveBeenNthCalledWith(2, posting, profile, expect.objectContaining({ key: "ts_secondary" }));
      vi.mocked(scoreWithJev).mockClear();
    }

    vi.mocked(scoreWithJev).mockRejectedValueOnce(new AiError("invalid-output", "Malformed answer"));
    const score = await loadPostingScorer();
    await expect(score(posting, profile, signal)).rejects.toThrow("Malformed answer");
    expect(scoreWithJev).toHaveBeenCalledTimes(1);
  });

  it("retries DECISIONS once with the secondary key on quota or provider errors and falls back when primary key is unreadable", async () => {
    state.chain = [
      { scorer: "DECISIONS", saved: true, keys: { DECISIONS: { key: "dec_primary", keyState: "env" } }, openrouterModel: "openai/gpt-6-luna" },
      { scorer: "DECISIONS", saved: true, keys: { DECISIONS: { key: "dec_secondary", keyState: "set" } }, openrouterModel: "openai/gpt-6-luna" },
    ];
    vi.mocked(scoreWithDecisions)
      .mockRejectedValueOnce(new AiError("rate-limited", "429"))
      .mockResolvedValueOnce({ answers, scoredWith: "score-posting-decisions@1 (gpt-6-luna)" });

    const score = await loadPostingScorer();
    const result = await score(posting, profile, signal);
    expect(result.scoredWith).toBe("score-posting-decisions@1 (gpt-6-luna)");
    expect(scoreWithDecisions).toHaveBeenNthCalledWith(1, posting, profile, expect.objectContaining({ key: "dec_primary" }));
    expect(scoreWithDecisions).toHaveBeenNthCalledWith(2, posting, profile, expect.objectContaining({ key: "dec_secondary" }));

    // Unreadable primary key falls back to secondary key at load time and in scoringProblem / testScorer.
    state.chain = [
      { scorer: "JEV", saved: true, keys: { JEV: { key: null, keyState: "unreadable" } }, openrouterModel: "openai/gpt-6-luna" },
      { scorer: "JEV", saved: true, keys: { JEV: { key: "ts_global", keyState: "env" } }, openrouterModel: "openai/gpt-6-luna" },
    ];
    expect(await scoringProblem()).toBeNull();
    vi.mocked(askJev).mockRejectedValueOnce(new AiError("auth", "401")).mockResolvedValueOnce({ model: "jev-1.15.0", answers: {} });
    state.chain = [
      { scorer: "JEV", saved: true, keys: { JEV: { key: "ts_bad", keyState: "set" } }, openrouterModel: "openai/gpt-6-luna" },
      { scorer: "JEV", saved: true, keys: { JEV: { key: "ts_good", keyState: "env" } }, openrouterModel: "openai/gpt-6-luna" },
    ];
    expect(await testScorer("JEV", 1000)).toEqual({ connected: true, model: "jev-1.15.0", seconds: expect.any(Number) });
  });

  it("retries OPENROUTER scoring once with the secondary key when the primary key fails with HTTP 401", async () => {
    const { json, stubFetch } = await import("@/lib/ai/test-http");
    state.chain = [
      { scorer: "OPENROUTER", saved: true, keys: { OPENROUTER: { key: "sk-or-expired", keyState: "set" } }, openrouterModel: "mistralai/mistral-small-2603" },
      { scorer: "OPENROUTER", saved: true, keys: { OPENROUTER: { key: "sk-or-global", keyState: "env" } }, openrouterModel: "openai/gpt-6-luna" },
    ];
    const answer = {
      requirements: [{ line: 0, kind: "must", covered: true, evidence: "Figma (skill)", skill: "Figma" }],
      work: { level: 3, reason: "" },
      extra: { level: 1, reason: "" },
      education: { level: 2, reason: "" },
      seniority: { fit: "fits", reason: "" },
      location: { fit: "fits", reason: "" },
      thin: false,
    };
    let attempt = 0;
    const requests = stubFetch(() => {
      attempt += 1;
      if (attempt === 1) {
        return new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 401, headers: { "content-type": "application/json" } });
      }
      return json({
        id: "x",
        model: "openai/gpt-6-luna",
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(answer) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 900, completion_tokens: 120 },
      });
    });
    try {
      const score = await loadPostingScorer();
      const { scoredWith } = await score(posting, profile, signal);
      expect(scoredWith).toBe("score-posting@3 (openai/gpt-6-luna)");
      expect(requests).toHaveLength(2);
      expect(requests[0].headers.get("authorization")).toBe("Bearer sk-or-expired");
      expect(requests[1].headers.get("authorization")).toBe("Bearer sk-or-global");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
