import "server-only";

import { isIP, type LookupFunction } from "node:net";

import { AiProvider, KeyPreference, KeySource, UserRole } from "@/generated/prisma/enums";
import { getUserContext, isStrictTenantMode } from "@/lib/auth/user-context";
import { env, type Env } from "@/lib/env";
import { guardedLookup, isPublicAddress } from "@/lib/posting-fetch";
import { isPrivateHost } from "@/lib/private-host";
import { loadGlobalSettings, loadSettings } from "@/lib/settings-data";

import { API_KEY_UNREADABLE, ApiKeyUnreadable, apiKeyState, decryptApiKey } from "./api-key";
import { DEFAULT_TIMEOUT_SECONDS, type AiSettingsView, type KeyState, type OpenRouterDataCollection } from "./provider-options";

// Which provider to use and how to reach it (E6-1): what's saved in Settings,
// or else the DOSSIER_AI_* variables, or else the defaults below.

export type AiConfig = {
  provider: AiProvider;
  baseUrl: string;
  model: string | null;
  apiKey: string | null;
  /** Why the saved key can't be used, e.g. DOSSIER_SECRET changed. */
  apiKeyProblem: string | null;
  timeoutMs: number;
  /** OpenRouter's `provider.data_collection` routing filter; defaults to `"deny"`. */
  openrouterDataCollection?: OpenRouterDataCollection;
  /** True when the provider and server address come from administrator-managed global settings. */
  fromGlobal?: boolean;
  /** Whether calls made with this candidate bill the user's BYOK key or a shared global key. */
  keySource?: KeySource;
};

const PROVIDER_DEFAULTS: Record<AiProvider, { baseUrl: string; model: string | null; timeoutSeconds: number }> = {
  [AiProvider.LOCAL]: { baseUrl: "http://localhost:11434", model: null, timeoutSeconds: DEFAULT_TIMEOUT_SECONDS.local },
  [AiProvider.OPENAI]: { baseUrl: "https://api.openai.com/v1", model: null, timeoutSeconds: DEFAULT_TIMEOUT_SECONDS.hosted },
  [AiProvider.ANTHROPIC]: { baseUrl: "https://api.anthropic.com", model: "claude-sonnet-5-5", timeoutSeconds: DEFAULT_TIMEOUT_SECONDS.hosted },
  [AiProvider.MISTRAL]: { baseUrl: "https://api.mistral.ai/v1", model: "mistral-small-2603", timeoutSeconds: DEFAULT_TIMEOUT_SECONDS.hosted },
  [AiProvider.LMSTUDIO]: { baseUrl: "http://host.docker.internal:1234", model: null, timeoutSeconds: DEFAULT_TIMEOUT_SECONDS.local },
};

const FROM_ENV: Record<NonNullable<Env["DOSSIER_AI_PROVIDER"]>, AiProvider> = {
  local: AiProvider.LOCAL,
  openai: AiProvider.OPENAI,
  anthropic: AiProvider.ANTHROPIC,
  mistral: AiProvider.MISTRAL,
  lmstudio: AiProvider.LMSTUDIO,
};

type SavedSettings = {
  provider: AiProvider | null;
  baseUrl: string | null;
  model: string | null;
  apiKeyEnc: string | null;
  /** Missing in tests that predate it. */
  aiTimeoutSeconds?: number | null;
  openrouterDataCollection?: OpenRouterDataCollection | null;
};

type AiEnv = Pick<
  Env,
  "DOSSIER_AI_PROVIDER" | "DOSSIER_AI_URL" | "DOSSIER_AI_MODEL" | "DOSSIER_AI_KEY" | "DOSSIER_AI_TIMEOUT_SECONDS"
>;

/**
 * Settings win once a provider is saved there; until then the environment
 * decides. The two are never mixed, except that an env key still serves a
 * saved provider of the same kind, on the same server, that has no key of
 * its own. A timeout saved in Settings counts for any provider, before
 * DOSSIER_AI_TIMEOUT_SECONDS.
 */
export function resolveAiConfig(saved: SavedSettings | null, source: AiEnv, secret?: string): AiConfig {
  const envProvider = source.DOSSIER_AI_PROVIDER ? FROM_ENV[source.DOSSIER_AI_PROVIDER] : null;
  const useSaved = Boolean(saved?.provider);
  const provider = (useSaved ? saved!.provider : envProvider) ?? AiProvider.LOCAL;
  const defaults = PROVIDER_DEFAULTS[provider];

  let apiKey: string | null = null;
  let apiKeyProblem: string | null = null;
  if (useSaved && saved!.apiKeyEnc) {
    try {
      apiKey = decryptApiKey(saved!.apiKeyEnc, secret);
    } catch (error) {
      if (!(error instanceof ApiKeyUnreadable)) throw error;
      apiKeyProblem = API_KEY_UNREADABLE;
    }
  } else if (!useSaved || (envProvider === provider && sameServer(provider, saved!.baseUrl, source.DOSSIER_AI_URL))) {
    apiKey = source.DOSSIER_AI_KEY ?? null;
  }

  return {
    provider,
    baseUrl: (useSaved ? saved!.baseUrl : source.DOSSIER_AI_URL) || defaults.baseUrl,
    model: (useSaved ? saved!.model : source.DOSSIER_AI_MODEL) || defaults.model,
    apiKey,
    apiKeyProblem,
    // Settings → AI provider's timeout, whichever provider (public issue 118).
    timeoutMs: (saved?.aiTimeoutSeconds ?? source.DOSSIER_AI_TIMEOUT_SECONDS ?? defaults.timeoutSeconds) * 1000,
    ...(saved?.openrouterDataCollection ? { openrouterDataCollection: saved.openrouterDataCollection } : {}),
  };
}

/**
 * Whether two addresses of a provider are the same server (scheme, host and
 * port), so a key for one may go to the other: another path is the same
 * server, another host isn't. Empty means the provider's default address.
 */
export function sameServer(provider: AiProvider, a: string | null | undefined, b: string | null | undefined): boolean {
  const origin = (address: string | null | undefined) => {
    const url = address?.trim() || PROVIDER_DEFAULTS[provider].baseUrl;
    return URL.canParse(url) ? new URL(url).origin : null;
  };
  const left = origin(a);
  return left !== null && left === origin(b);
}

const BUILT_IN_HOSTED_BASE_URLS = new Set([
  PROVIDER_DEFAULTS[AiProvider.OPENAI].baseUrl,
  PROVIDER_DEFAULTS[AiProvider.ANTHROPIC].baseUrl,
  PROVIDER_DEFAULTS[AiProvider.MISTRAL].baseUrl,
]);

/** Whether the active caller is a non-administrator tenant who cannot access host-local AI servers or private networks. */
export function isNonAdminAiCaller(): boolean {
  const ctx = getUserContext();
  if (ctx.userId) return ctx.role !== UserRole.ADMIN;
  return isStrictTenantMode() && ctx.role !== UserRole.ADMIN;
}

/**
 * Synchronous SSRF and role check for non-admin AI provider and `baseUrl` choices.
 * Returns a user-facing error message when rejected, or `null` when allowed.
 */
export function nonAdminAiTargetProblem(provider: AiProvider, baseUrl: string | null | undefined): string | null {
  if (provider === AiProvider.LOCAL || provider === AiProvider.LMSTUDIO) {
    return "Local AI servers (Ollama and LM Studio) can only be configured by an administrator.";
  }
  const effectiveUrl = baseUrl?.trim() || PROVIDER_DEFAULTS[provider].baseUrl;
  const parsed = URL.canParse(effectiveUrl) ? new URL(effectiveUrl) : null;
  if (!parsed || parsed.protocol !== "https:") {
    return "Custom AI server URLs for standard users must start with https:// and point to a public internet host.";
  }
  const bareHost = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isIP(bareHost)) {
    if (!isPublicAddress(bareHost)) {
      return "Custom AI server URLs cannot point to local, private, or internal network addresses.";
    }
    return null;
  }
  if (isPrivateHost(parsed.hostname)) {
    return "Custom AI server URLs cannot point to local, private, or internal network addresses.";
  }
  return null;
}

/**
 * Verifies both static URL rules and DNS resolution (`guardedLookup`) for non-admin AI `baseUrl`s
 * so DNS rebinding or private internal hostnames cannot reach loopback, RFC1918, or metadata IPs.
 */
export async function verifyNonAdminAiTarget(
  provider: AiProvider,
  baseUrl: string | null | undefined,
  lookupImpl: LookupFunction = guardedLookup,
): Promise<string | null> {
  const syncProblem = nonAdminAiTargetProblem(provider, baseUrl);
  if (syncProblem) return syncProblem;
  const effectiveUrl = baseUrl?.trim() || PROVIDER_DEFAULTS[provider].baseUrl;
  if (BUILT_IN_HOSTED_BASE_URLS.has(effectiveUrl)) return null;
  const parsed = new URL(effectiveUrl);
  const bareHost = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isIP(bareHost)) return null;
  const privateDns = await new Promise<boolean>((resolve) => {
    lookupImpl(parsed.hostname, { all: true }, (err) => {
      resolve(Boolean(err && (err as NodeJS.ErrnoException).code === "EPRIVATE"));
    });
  });
  if (privateDns) {
    return "Custom AI server URLs cannot point to local, private, or internal network addresses.";
  }
  return null;
}

/**
 * Resolves an ordered `[primary, secondary]` AI configuration chain for a user,
 * honoring `allowGlobalKeys` and `keyPreference` (`USER_FIRST` vs `GLOBAL_FIRST`).
 */
export function resolveAiConfigChain(
  userSettings: SavedSettings | null,
  globalSettings: (SavedSettings & { keyPreference?: KeyPreference }) | null,
  source: AiEnv,
  options: {
    allowGlobalKeys?: boolean;
    keyPreference?: KeyPreference | null;
    isAdmin?: boolean;
    secret?: string;
  } = {},
): AiConfig[] {
  const allowGlobalKeys = options.allowGlobalKeys ?? true;
  const isAdmin = options.isAdmin ?? true;
  const preference = options.keyPreference ?? globalSettings?.keyPreference ?? KeyPreference.USER_FIRST;
  const noKeyEnv: AiEnv = { DOSSIER_AI_TIMEOUT_SECONDS: source.DOSSIER_AI_TIMEOUT_SECONDS };

  // When global keys are forbidden for this user, only their own saved settings apply.
  if (!allowGlobalKeys) {
    const effectiveUser =
      !isAdmin && !userSettings?.provider
        ? { ...(userSettings ?? { baseUrl: null, model: null, apiKeyEnc: null }), provider: AiProvider.OPENAI }
        : userSettings;
    return [{ ...resolveAiConfig(effectiveUser, noKeyEnv, options.secret), keySource: KeySource.USER }];
  }

  const globalConfig: AiConfig = { ...resolveAiConfig(globalSettings, source, options.secret), fromGlobal: true, keySource: KeySource.GLOBAL };
  const hasGlobalCandidate = Boolean(
    globalSettings?.provider ||
      source.DOSSIER_AI_PROVIDER ||
      globalConfig.apiKey,
  );

  const hasUserKey = Boolean(
    userSettings?.apiKeyEnc ||
      userSettings?.provider === AiProvider.LOCAL ||
      userSettings?.provider === AiProvider.LMSTUDIO,
  );

  if (hasUserKey) {
    const effectiveUserSaved: SavedSettings = {
      provider: userSettings?.provider ?? globalConfig.provider,
      baseUrl: userSettings?.baseUrl ?? (userSettings?.provider && userSettings.provider !== globalConfig.provider ? null : globalSettings?.baseUrl ?? null),
      model: userSettings?.model ?? (userSettings?.provider && userSettings.provider !== globalConfig.provider ? null : globalConfig.model),
      apiKeyEnc: userSettings?.apiKeyEnc ?? null,
      aiTimeoutSeconds: userSettings?.aiTimeoutSeconds ?? globalSettings?.aiTimeoutSeconds ?? null,
      openrouterDataCollection:
        userSettings?.openrouterDataCollection ??
        (userSettings?.provider && userSettings.provider !== globalConfig.provider ? null : globalSettings?.openrouterDataCollection ?? null),
    };
    const userConfig: AiConfig = {
      ...resolveAiConfig(effectiveUserSaved, noKeyEnv, options.secret),
      fromGlobal: false,
      keySource: KeySource.USER,
    };

    if (!hasGlobalCandidate) return [userConfig];
    const ordered = preference === KeyPreference.GLOBAL_FIRST ? [globalConfig, userConfig] : [userConfig, globalConfig];
    if (
      ordered[0].provider === ordered[1].provider &&
      ordered[0].baseUrl === ordered[1].baseUrl &&
      ordered[0].model === ordered[1].model &&
      ordered[0].apiKey === ordered[1].apiKey &&
      ordered[0].openrouterDataCollection === ordered[1].openrouterDataCollection
    ) {
      return [ordered[0]];
    }
    return ordered;
  }

  if (userSettings?.provider) {
    // User selected a provider/model without setting a personal key: lend the global/env key if compatible.
    const sameGlobalServer =
      globalSettings?.provider === userSettings.provider &&
      sameServer(userSettings.provider, userSettings.baseUrl, globalSettings.baseUrl);
    const mergedSaved: SavedSettings = {
      provider: userSettings.provider,
      baseUrl: userSettings.baseUrl ?? (globalSettings?.provider === userSettings.provider ? globalSettings.baseUrl : null),
      model: userSettings.model ?? (globalSettings?.provider === userSettings.provider ? globalSettings.model : null),
      apiKeyEnc: sameGlobalServer ? globalSettings.apiKeyEnc : null,
      aiTimeoutSeconds: userSettings.aiTimeoutSeconds ?? globalSettings?.aiTimeoutSeconds ?? null,
      openrouterDataCollection: userSettings.openrouterDataCollection ?? (sameGlobalServer ? globalSettings?.openrouterDataCollection ?? null : null),
    };
    const usesGlobalKey = sameGlobalServer && Boolean(globalSettings?.apiKeyEnc || source.DOSSIER_AI_KEY);
    return [
      {
        ...resolveAiConfig(mergedSaved, source, options.secret),
        fromGlobal: !userSettings.baseUrl && sameGlobalServer,
        keySource: usesGlobalKey ? KeySource.GLOBAL : KeySource.USER,
      },
    ];
  }

  if (
    (userSettings?.aiTimeoutSeconds !== undefined && userSettings.aiTimeoutSeconds !== null) ||
    (userSettings?.openrouterDataCollection !== undefined && userSettings.openrouterDataCollection !== null)
  ) {
    return [
      {
        ...resolveAiConfig(
          {
            ...(globalSettings ?? { provider: null, baseUrl: null, model: null, apiKeyEnc: null }),
            ...(userSettings.aiTimeoutSeconds !== undefined && userSettings.aiTimeoutSeconds !== null ? { aiTimeoutSeconds: userSettings.aiTimeoutSeconds } : {}),
            ...(userSettings.openrouterDataCollection !== undefined && userSettings.openrouterDataCollection !== null
              ? { openrouterDataCollection: userSettings.openrouterDataCollection }
              : {}),
          },
          source,
          options.secret,
        ),
        fromGlobal: true,
        keySource: KeySource.GLOBAL,
      },
    ];
  }

  return [globalConfig];
}

async function safeLoadGlobalSettings(): Promise<(SavedSettings & { keyPreference?: KeyPreference }) | null> {
  try {
    return await loadGlobalSettings();
  } catch {
    return null;
  }
}

/** Loads the ordered `[primary, secondary]` AI configuration chain for the active user context. */
export async function loadAiConfigChain(): Promise<AiConfig[]> {
  const ctx = getUserContext();
  const userSettings = await loadSettings();
  if (!ctx.userId) {
    const base = resolveAiConfig(userSettings, env);
    const keySource = userSettings.apiKeyEnc ? KeySource.USER : env.DOSSIER_AI_KEY ? KeySource.GLOBAL : KeySource.USER;
    return [{ ...base, keySource }];
  }
  const globalSettings = await safeLoadGlobalSettings();
  return resolveAiConfigChain(userSettings, globalSettings, env, {
    allowGlobalKeys: ctx.allowGlobalKeys,
    keyPreference: ctx.keyPreference,
    isAdmin: ctx.role === UserRole.ADMIN,
  });
}

/** The primary AI configuration in effect right now. */
export async function loadAiConfig(): Promise<AiConfig> {
  const [primary] = await loadAiConfigChain();
  return primary;
}

/**
 * The AI configuration shown and tested in `Settings → AI provider`: when the
 * user has saved their own personal key (or a local server), inspect and test
 * that personal candidate even if `keyPreference` is `GLOBAL_FIRST`; otherwise
 * fall back to the inherited primary configuration.
 */
export async function loadAiSettingsConfig(): Promise<AiConfig> {
  const saved = await loadSettings();
  const chain = await loadAiConfigChain();
  if (saved.apiKeyEnc || saved.provider === AiProvider.LOCAL || saved.provider === AiProvider.LMSTUDIO) {
    return chain.find((candidate) => candidate.keySource === KeySource.USER) ?? chain[0];
  }
  return chain[0];
}

/**
 * The AI settings as the settings screen shows them: what's in effect,
 * whether it comes from Settings or DOSSIER_AI_*, and never the key.
 */
export async function loadAiSettingsView(): Promise<AiSettingsView> {
  const ctx = getUserContext();
  const saved = await loadSettings();
  const config = await loadAiSettingsConfig();
  const model = config.model ?? "";
  const test = saved.aiTest;
  return {
    provider: config.provider,
    baseUrl: config.baseUrl,
    model,
    keyState: !ctx.allowGlobalKeys && !saved.apiKeyEnc ? "none" : keyStateOf(saved, config),
    keyEnding: keyEnding(saved),
    // The last connection test, if it tested what's chosen now (E34-1).
    test: test && test.provider === config.provider && test.baseUrl === config.baseUrl && test.model === model ? { at: test.at, ok: test.ok, seconds: test.seconds, error: test.error } : null,
    timeoutSeconds: saved.aiTimeoutSeconds,
    envTimeoutSeconds: env.DOSSIER_AI_TIMEOUT_SECONDS ?? null,
    openrouterDataCollection: config.openrouterDataCollection ?? "deny",
  };
}

/**
 * A saved key's last four characters (ST4), decrypted here so the key
 * itself never leaves the server; null when none is saved, it can't be
 * read, or it's too short to show any of.
 */
export function keyEnding(saved: { provider: AiProvider | null; apiKeyEnc: string | null }): string | null {
  if (!saved.provider || !saved.apiKeyEnc) return null;
  try {
    const key = decryptApiKey(saved.apiKeyEnc);
    return key.length >= 12 ? key.slice(-4) : null;
  } catch {
    return null;
  }
}

/** Whether a key is in play for the provider in effect, and where it comes from. */
export function keyStateOf(saved: { provider: AiProvider | null; apiKeyEnc: string | null } | null, config: AiConfig): KeyState {
  if (saved?.provider && saved.apiKeyEnc) return apiKeyState(saved.apiKeyEnc);
  return config.apiKey ? "env" : "none";
}

/** Whether an AI provider has been chosen, in Settings or with DOSSIER_AI_PROVIDER. */
export async function isAiConfigured(): Promise<boolean> {
  const ctx = getUserContext();
  const userSettings = await loadSettings();
  if (userSettings.provider) return true;
  if (!ctx.allowGlobalKeys) return false;
  if (env.DOSSIER_AI_PROVIDER) return true;
  if (!ctx.userId) return false;
  const globalSettings = await safeLoadGlobalSettings();
  return Boolean(globalSettings?.provider);
}

/**
 * Whether Dossier's own AI model can be called: a provider with its model,
 * and a key for the hosted ones that always need one.
 */
export async function isAiUsable(): Promise<boolean> {
  if (!(await isAiConfigured())) return false;
  const chain = await loadAiConfigChain();
  return chain.some((config) => {
    if (!config.model || config.apiKeyProblem) return false;
    const needsKey = config.provider === AiProvider.ANTHROPIC || config.provider === AiProvider.MISTRAL;
    return !needsKey || Boolean(config.apiKey);
  });
}
