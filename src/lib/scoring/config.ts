import "server-only";

import { KeyPreference, KeySource } from "@/generated/prisma/enums";
import type { OpenRouterDataCollection } from "@/lib/ai/provider-options";
import { getUserContext } from "@/lib/auth/user-context";
import { env, type Env } from "@/lib/env";
import { DECISIONS_KEY, decryptSecret, OPENROUTER_SCORING_KEY, SecretUnreadable, TYPESAFE_KEY, type SecretKind } from "@/lib/secrets";
import type { SettingsData } from "@/lib/settings";
import { loadGlobalSettings, loadSettings } from "@/lib/settings-data";

import { OPENROUTER_SCORING_MODEL, SCORER_INFO, SCORERS, scorerKeyMissing, scorerKeyUnreadable, type Scorer, type ScoringKeyState, type ScoringView } from "./scorers";

// Which scoring model scores postings (#274, E25-2): the choice saved in
// Settings → Scoring, or else DOSSIER_SCORER, or else the AI model; and each
// model's key, saved there (encrypted for it only) or in its variable.

/** What each key is encrypted for, so a key saved for one can't be read as another's. */
export const SCORER_KEY_CONTEXT: Partial<Record<Scorer, SecretKind>> = { JEV: TYPESAFE_KEY, DECISIONS: DECISIONS_KEY, OPENROUTER: OPENROUTER_SCORING_KEY };

type ScorerKeyConfig = { key: string | null; keyState: ScoringKeyState };

export type ScoringConfig = {
  scorer: Scorer;
  /** Whether the choice is saved in Settings, rather than coming from DOSSIER_SCORER or the default. */
  saved: boolean;
  /** The keys of the models that need one. */
  keys: Partial<Record<Scorer, ScorerKeyConfig>>;
  /** The OpenRouter model that scores (E25-4). */
  openrouterModel: string;
  /** OpenRouter's `provider.data_collection` policy for scoring; defaults to `"deny"`. */
  openrouterDataCollection?: OpenRouterDataCollection;
  /** Whether dedicated scoring calls bill the user's BYOK key or a shared global key. */
  keySource?: KeySource;
};

const FROM_ENV: Record<NonNullable<Env["DOSSIER_SCORER"]>, Scorer> = { ai: "AI", jev: "JEV", "openai-decisions": "DECISIONS", openrouter: "OPENROUTER" };

type SavedKeys = Pick<SettingsData, "scorer" | "typesafeKeyEnc"> &
  Partial<Pick<SettingsData, "decisionsKeyEnc" | "openrouterScoringKeyEnc" | "openrouterScoringModel" | "openrouterScoringDataCollection">>;
type KeyEnv = Pick<Env, "DOSSIER_SCORER" | "DOSSIER_TYPESAFE_KEY">;

export function resolveScoringConfig(saved: SavedKeys, source: KeyEnv, secret?: string): ScoringConfig {
  const scorer = saved.scorer ?? (source.DOSSIER_SCORER ? FROM_ENV[source.DOSSIER_SCORER] : "AI");
  const keys: Partial<Record<Scorer, ScorerKeyConfig>> = {};
  for (const id of SCORERS) {
    const info = SCORER_INFO[id].key;
    if (!info) continue;
    const stored = saved[info.setting];
    if (stored) {
      try {
        keys[id] = { key: decryptSecret(SCORER_KEY_CONTEXT[id]!, stored, secret), keyState: "set" };
      } catch (error) {
        if (!(error instanceof SecretUnreadable)) throw error;
        keys[id] = { key: null, keyState: "unreadable" };
      }
      continue;
    }
    const fromEnv = info.envName ? source[info.envName] : undefined;
    keys[id] = fromEnv ? { key: fromEnv, keyState: "env" } : { key: null, keyState: "none" };
  }
  return {
    scorer,
    saved: saved.scorer !== null,
    keys,
    openrouterModel: saved.openrouterScoringModel ?? OPENROUTER_SCORING_MODEL,
    openrouterDataCollection: saved.openrouterScoringDataCollection ?? "deny",
  };
}

/**
 * Resolves a user's effective scoring config with `allowGlobalKeys` and `keyPreference`,
 * mapping inherited global keys to `"env"` so non-personal keys never show a personal `"set"` state.
 */
export function resolveUserScoringConfig(
  userSettings: SavedKeys,
  globalSettings: (SavedKeys & { keyPreference?: KeyPreference }) | null,
  source: KeyEnv,
  options: { allowGlobalKeys?: boolean; keyPreference?: KeyPreference | null; secret?: string } = {},
): ScoringConfig {
  const allowGlobalKeys = options.allowGlobalKeys ?? true;
  if (!allowGlobalKeys) {
    return resolveScoringConfig(userSettings, {}, options.secret);
  }
  if (!globalSettings) {
    return resolveScoringConfig(userSettings, source, options.secret);
  }
  const preference = options.keyPreference ?? globalSettings.keyPreference ?? KeyPreference.USER_FIRST;
  const userConfig = resolveScoringConfig(userSettings, {}, options.secret);
  const globalConfig = resolveScoringConfig(globalSettings, source, options.secret);
  const keys: Partial<Record<Scorer, ScorerKeyConfig>> = {};
  for (const id of SCORERS) {
    if (!SCORER_INFO[id].key) continue;
    const uKey = userConfig.keys[id] ?? { key: null, keyState: "none" as const };
    const gKey: ScorerKeyConfig = globalConfig.keys[id]
      ? { key: globalConfig.keys[id]!.key, keyState: globalConfig.keys[id]!.key ? "env" : "none" }
      : { key: null, keyState: "none" };
    if (preference === KeyPreference.GLOBAL_FIRST) {
      keys[id] = gKey.key ? gKey : uKey;
    } else {
      keys[id] = uKey.keyState !== "none" ? uKey : gKey;
    }
  }
  const scorer =
    userSettings.scorer ??
    globalSettings.scorer ??
    (source.DOSSIER_SCORER ? FROM_ENV[source.DOSSIER_SCORER] : "AI");
  const primaryKeyState = keys[scorer]?.keyState;
  return {
    scorer,
    saved: userSettings.scorer !== null || globalSettings.scorer !== null,
    keys,
    openrouterModel: userSettings.openrouterScoringModel ?? globalSettings.openrouterScoringModel ?? OPENROUTER_SCORING_MODEL,
    openrouterDataCollection: userSettings.openrouterScoringDataCollection ?? globalSettings.openrouterScoringDataCollection ?? "deny",
    keySource: primaryKeyState === "env" ? KeySource.GLOBAL : KeySource.USER,
  };
}

/**
 * Resolves an ordered `[primary, secondary]` scoring configuration chain for a user,
 * honoring `allowGlobalKeys` and `keyPreference` (`USER_FIRST` vs `GLOBAL_FIRST`) across
 * dedicated scoring keys (`JEV`, `DECISIONS`, `OPENROUTER`).
 */
export function resolveUserScoringConfigChain(
  userSettings: SavedKeys,
  globalSettings: (SavedKeys & { keyPreference?: KeyPreference }) | null,
  source: KeyEnv,
  options: { allowGlobalKeys?: boolean; keyPreference?: KeyPreference | null; scorer?: Scorer; secret?: string } = {},
): ScoringConfig[] {
  const allowGlobalKeys = options.allowGlobalKeys ?? true;
  const primary = resolveUserScoringConfig(userSettings, globalSettings, source, options);
  const target = options.scorer ?? primary.scorer;
  if (!allowGlobalKeys || !globalSettings || !SCORER_INFO[target].key) {
    return [primary];
  }

  const preference = options.keyPreference ?? globalSettings.keyPreference ?? KeyPreference.USER_FIRST;
  const userConfig = resolveScoringConfig(userSettings, {}, options.secret);
  const globalConfig = resolveScoringConfig(globalSettings, source, options.secret);
  const uKey = userConfig.keys[target] ?? { key: null, keyState: "none" as const };
  const gKey: ScorerKeyConfig = globalConfig.keys[target]
    ? { key: globalConfig.keys[target]!.key, keyState: globalConfig.keys[target]!.key ? "env" : "none" }
    : { key: null, keyState: "none" };

  if (preference === KeyPreference.GLOBAL_FIRST) {
    if (!gKey.key || !uKey.key || uKey.key === gKey.key) {
      return [{ ...primary, keySource: gKey.key ? KeySource.GLOBAL : KeySource.USER }];
    }
    return [
      {
        ...primary,
        keySource: KeySource.GLOBAL,
        openrouterModel: globalSettings.openrouterScoringModel ?? userSettings.openrouterScoringModel ?? OPENROUTER_SCORING_MODEL,
        openrouterDataCollection: globalSettings.openrouterScoringDataCollection ?? userSettings.openrouterScoringDataCollection ?? "deny",
      },
      {
        ...primary,
        keys: { ...primary.keys, [target]: uKey },
        keySource: KeySource.USER,
        openrouterModel: userSettings.openrouterScoringModel ?? globalSettings.openrouterScoringModel ?? OPENROUTER_SCORING_MODEL,
        openrouterDataCollection: userSettings.openrouterScoringDataCollection ?? globalSettings.openrouterScoringDataCollection ?? "deny",
      },
    ];
  }

  if (uKey.keyState === "none" || !gKey.key || gKey.key === uKey.key) {
    return [{ ...primary, keySource: primary.keys[target]?.keyState === "env" ? KeySource.GLOBAL : KeySource.USER }];
  }
  return [
    { ...primary, keySource: KeySource.USER },
    {
      ...primary,
      keys: { ...primary.keys, [target]: gKey },
      keySource: KeySource.GLOBAL,
      openrouterModel: globalSettings.openrouterScoringModel ?? userSettings.openrouterScoringModel ?? OPENROUTER_SCORING_MODEL,
      openrouterDataCollection: globalSettings.openrouterScoringDataCollection ?? userSettings.openrouterScoringDataCollection ?? "deny",
    },
  ];
}

/** The scoring configuration in effect right now. */
export async function loadScoringConfig(): Promise<ScoringConfig> {
  const ctx = getUserContext();
  const userSettings = await loadSettings();
  if (!ctx.allowGlobalKeys) {
    return resolveScoringConfig(userSettings, {});
  }
  if (!ctx.userId) {
    return resolveScoringConfig(userSettings, env);
  }
  const globalSettings = await loadGlobalSettings().catch(() => null);
  return resolveUserScoringConfig(userSettings, globalSettings, env, {
    allowGlobalKeys: ctx.allowGlobalKeys,
    keyPreference: ctx.keyPreference,
  });
}

/**
 * The ordered `[primary, secondary]` scoring configuration chain in effect right now,
 * enabling automatic failover between personal BYOK and shared global scoring keys.
 */
export async function loadScoringConfigChain(scorer?: Scorer): Promise<ScoringConfig[]> {
  const ctx = getUserContext();
  const userSettings = await loadSettings();
  if (!ctx.allowGlobalKeys) {
    return [resolveScoringConfig(userSettings, {})];
  }
  if (!ctx.userId) {
    return [resolveScoringConfig(userSettings, env)];
  }
  const globalSettings = await loadGlobalSettings().catch(() => null);
  return resolveUserScoringConfigChain(userSettings, globalSettings, env, {
    allowGlobalKeys: ctx.allowGlobalKeys,
    keyPreference: ctx.keyPreference,
    scorer,
  });
}

export const scoringView = (config: ScoringConfig): ScoringView => ({
  scorer: config.scorer,
  keys: Object.fromEntries(Object.entries(config.keys).map(([id, key]) => [id, key.keyState])),
  openrouterModel: config.openrouterModel,
  openrouterDataCollection: config.openrouterDataCollection ?? "deny",
});

/** A scoring model's key, or why there isn't one, in words; a model without a key needs none. */
export function scorerKey(config: Pick<ScoringConfig, "keys">, scorer: Scorer): { key: string; problem: null } | { key: null; problem: string } {
  const found = config.keys[scorer];
  if (!SCORER_INFO[scorer].key) return { key: "", problem: null };
  if (found?.key) return { key: found.key, problem: null };
  return { key: null, problem: found?.keyState === "unreadable" ? scorerKeyUnreadable(scorer) : scorerKeyMissing(scorer) };
}
