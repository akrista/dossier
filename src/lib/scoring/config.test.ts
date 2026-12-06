import { describe, expect, it, vi } from "vitest";

import { KeyPreference } from "@/generated/prisma/enums";
import { DECISIONS_KEY, encryptSecret, JOB_SOURCE_KEY, OPENROUTER_SCORING_KEY, TYPESAFE_KEY } from "@/lib/secrets";

import { resolveScoringConfig, resolveUserScoringConfig, resolveUserScoringConfigChain, scorerKey, scoringView } from "./config";

vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "a".repeat(32) } }));

const nothingSaved = { scorer: null, typesafeKeyEnc: null };

describe("resolveScoringConfig (#274, E25-2)", () => {
  it("scores with the AI model until something chooses another, with each key's state", () => {
    expect(resolveScoringConfig(nothingSaved, {})).toEqual({
      scorer: "AI",
      saved: false,
      keys: { JEV: { key: null, keyState: "none" }, DECISIONS: { key: null, keyState: "none" }, OPENROUTER: { key: null, keyState: "none" } },
      openrouterModel: "openai/gpt-6-luna",
      openrouterDataCollection: "deny",
    });
    expect(resolveScoringConfig(nothingSaved, { DOSSIER_SCORER: "jev", DOSSIER_TYPESAFE_KEY: "ts_env" })).toMatchObject({ scorer: "JEV", saved: false, keys: { JEV: { key: "ts_env", keyState: "env" } } });
  });

  it("prefers what's saved in Settings to DOSSIER_SCORER and the key's variable", () => {
    const saved = { scorer: "AI" as const, typesafeKeyEnc: encryptSecret(TYPESAFE_KEY, "ts_saved") };
    expect(resolveScoringConfig(saved, { DOSSIER_SCORER: "jev", DOSSIER_TYPESAFE_KEY: "ts_env" })).toMatchObject({ scorer: "AI", saved: true, keys: { JEV: { key: "ts_saved", keyState: "set" } } });
  });

  it("calls a key saved under another secret, or for something else, unreadable rather than using the environment's", () => {
    for (const typesafeKeyEnc of [encryptSecret(TYPESAFE_KEY, "ts", "b".repeat(32)), encryptSecret(JOB_SOURCE_KEY, "ak")]) {
      expect(resolveScoringConfig({ scorer: "JEV", typesafeKeyEnc }, { DOSSIER_TYPESAFE_KEY: "ts_env" }).keys.JEV).toEqual({ key: null, keyState: "unreadable" });
    }
  });
});

describe("the keys of OpenAI Decisions and OpenRouter, and OpenRouter's model (E25-3, E25-4)", () => {
  it("reads each key encrypted for it only, and the model chosen or the default", () => {
    const saved = { ...nothingSaved, decisionsKeyEnc: encryptSecret(DECISIONS_KEY, "sk-decisions"), openrouterScoringKeyEnc: encryptSecret(DECISIONS_KEY, "sk-or"), openrouterScoringModel: "mistralai/mistral-small-2603" };
    expect(resolveScoringConfig(saved, {})).toMatchObject({
      keys: { DECISIONS: { key: "sk-decisions", keyState: "set" }, OPENROUTER: { key: null, keyState: "unreadable" } },
      openrouterModel: "mistralai/mistral-small-2603",
    });
    expect(resolveScoringConfig({ ...saved, openrouterScoringKeyEnc: encryptSecret(OPENROUTER_SCORING_KEY, "sk-or"), openrouterScoringDataCollection: "allow" }, {})).toMatchObject({
      keys: { OPENROUTER: { key: "sk-or", keyState: "set" } },
      openrouterDataCollection: "allow",
    });
  });
});

describe("scorerKey and scoringView", () => {
  it("gives the key, or says what's missing; the AI model needs none", () => {
    expect(scorerKey({ keys: { JEV: { key: "ts", keyState: "set" } } }, "JEV")).toEqual({ key: "ts", problem: null });
    expect(scorerKey({ keys: { JEV: { key: null, keyState: "none" } } }, "JEV")).toEqual({ key: null, problem: "Enter your TypeSafe key in Settings → Scoring first." });
    expect(scorerKey({ keys: { JEV: { key: null, keyState: "unreadable" } } }, "JEV")).toEqual({ key: null, problem: "Your saved TypeSafe key can't be read. Enter it again in Settings → Scoring." });
    expect(scorerKey({ keys: {} }, "AI")).toEqual({ key: "", problem: null });
  });

  it("never shows a key", () => {
    expect(scoringView({ scorer: "JEV", saved: true, keys: { JEV: { key: "ts_secret", keyState: "set" } }, openrouterModel: "openai/gpt-6-luna" })).toEqual({
      scorer: "JEV",
      keys: { JEV: "set" },
      openrouterModel: "openai/gpt-6-luna",
      openrouterDataCollection: "deny",
    });
  });

  it("maps inherited global scoring keys to 'env' for users while keeping personal keys 'set'", () => {
    const globalSaved = {
      scorer: "JEV" as const,
      typesafeKeyEnc: encryptSecret(TYPESAFE_KEY, "ts_global"),
      decisionsKeyEnc: encryptSecret(DECISIONS_KEY, "dec_global"),
      keyPreference: KeyPreference.USER_FIRST,
    };
    const inherited = resolveUserScoringConfig(nothingSaved, globalSaved, {}, { allowGlobalKeys: true });
    expect(scorerKey(inherited, "JEV")).toEqual({ key: "ts_global", problem: null });
    expect(scoringView(inherited)).toMatchObject({ scorer: "JEV", keys: { JEV: "env", DECISIONS: "env", OPENROUTER: "none" } });

    const byokOnly = resolveUserScoringConfig(nothingSaved, globalSaved, { DOSSIER_SCORER: "jev", DOSSIER_TYPESAFE_KEY: "ts_env" }, { allowGlobalKeys: false });
    expect(scoringView(byokOnly)).toMatchObject({ scorer: "AI", keys: { JEV: "none", DECISIONS: "none", OPENROUTER: "none" } });

    const userOverride = resolveUserScoringConfig({ scorer: "JEV", typesafeKeyEnc: encryptSecret(TYPESAFE_KEY, "ts_personal") }, globalSaved, {}, { allowGlobalKeys: true });
    expect(scorerKey(userOverride, "JEV")).toEqual({ key: "ts_personal", problem: null });
    expect(scoringView(userOverride).keys.JEV).toBe("set");
  });

  it("builds an ordered [primary, secondary] scoring chain for USER_FIRST and GLOBAL_FIRST when allowed", () => {
    const globalSaved = {
      scorer: "JEV" as const,
      typesafeKeyEnc: encryptSecret(TYPESAFE_KEY, "ts_global"),
      decisionsKeyEnc: encryptSecret(DECISIONS_KEY, "dec_global"),
      openrouterScoringKeyEnc: encryptSecret(OPENROUTER_SCORING_KEY, "or_global"),
      openrouterScoringModel: "mistralai/mistral-small-2603",
      keyPreference: KeyPreference.USER_FIRST,
    };
    const userSaved = {
      scorer: "JEV" as const,
      typesafeKeyEnc: encryptSecret(TYPESAFE_KEY, "ts_user"),
      decisionsKeyEnc: encryptSecret(DECISIONS_KEY, "dec_user"),
      openrouterScoringKeyEnc: encryptSecret(OPENROUTER_SCORING_KEY, "or_user"),
      openrouterScoringModel: "openai/gpt-6-luna",
    };

    const userFirst = resolveUserScoringConfigChain(userSaved, globalSaved, {}, { allowGlobalKeys: true, keyPreference: KeyPreference.USER_FIRST });
    expect(userFirst).toHaveLength(2);
    expect(userFirst[0].keys.JEV).toEqual({ key: "ts_user", keyState: "set" });
    expect(userFirst[1].keys.JEV).toEqual({ key: "ts_global", keyState: "env" });

    const globalFirst = resolveUserScoringConfigChain(userSaved, globalSaved, {}, { allowGlobalKeys: true, keyPreference: KeyPreference.GLOBAL_FIRST, scorer: "OPENROUTER" });
    expect(globalFirst).toHaveLength(2);
    expect(globalFirst[0].keys.OPENROUTER).toEqual({ key: "or_global", keyState: "env" });
    expect(globalFirst[0].openrouterModel).toBe("mistralai/mistral-small-2603");
    expect(globalFirst[1].keys.OPENROUTER).toEqual({ key: "or_user", keyState: "set" });
    expect(globalFirst[1].openrouterModel).toBe("openai/gpt-6-luna");

    // No secondary leg when allowGlobalKeys is false, when keys are identical, or when user has no BYOK key.
    expect(resolveUserScoringConfigChain(userSaved, globalSaved, {}, { allowGlobalKeys: false })).toHaveLength(1);
    expect(
      resolveUserScoringConfigChain(
        { scorer: "JEV", typesafeKeyEnc: encryptSecret(TYPESAFE_KEY, "ts_global") },
        globalSaved,
        {},
        { allowGlobalKeys: true },
      ),
    ).toHaveLength(1);
    const fallbackImmediate = resolveUserScoringConfigChain(nothingSaved, globalSaved, {}, { allowGlobalKeys: true });
    expect(fallbackImmediate).toHaveLength(1);
    expect(fallbackImmediate[0].keys.JEV).toEqual({ key: "ts_global", keyState: "env" });

    // Unreadable user key keeps global key as secondary fallback when allowGlobalKeys is true.
    const unreadablePrimary = resolveUserScoringConfigChain(
      { scorer: "JEV", typesafeKeyEnc: encryptSecret(TYPESAFE_KEY, "ts_old", "b".repeat(32)) },
      globalSaved,
      {},
      { allowGlobalKeys: true },
    );
    expect(unreadablePrimary).toHaveLength(2);
    expect(unreadablePrimary[0].keys.JEV).toEqual({ key: null, keyState: "unreadable" });
    expect(unreadablePrimary[1].keys.JEV).toEqual({ key: "ts_global", keyState: "env" });
  });
});
