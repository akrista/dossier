import { describe, expect, it, vi } from "vitest";

import { UserRole } from "@/generated/prisma/enums";
import { runWithUserContext, withStrictTenantMode } from "@/lib/auth/user-context";
import { encryptApiKey } from "./api-key";
import { isAiUsable, loadAiSettingsConfig, loadAiSettingsView, nonAdminAiTargetProblem, resolveAiConfig, resolveAiConfigChain, sameServer, verifyNonAdminAiTarget } from "./config";
import { AiError } from "./errors";
import { createProvider, getAiProvider } from "./index";

vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "a".repeat(32) } }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
const saved = vi.hoisted(() => ({
  settings: { provider: null, baseUrl: null, model: null, apiKeyEnc: null } as Record<string, unknown>,
  globalSettings: null as Record<string, unknown> | null,
}));
vi.mock("@/lib/settings-data", () => ({
  loadSettings: async () => saved.settings,
  loadGlobalSettings: async () => saved.globalSettings ?? saved.settings,
}));

const noEnv = {} as Parameters<typeof resolveAiConfig>[1];
const nothingSaved = { provider: null, baseUrl: null, model: null, apiKeyEnc: null };

describe("resolveAiConfig", () => {
  it("defaults to a local model on the standard Ollama address", () => {
    expect(resolveAiConfig(null, noEnv)).toEqual({
      provider: "LOCAL",
      baseUrl: "http://localhost:11434",
      model: null,
      apiKey: null,
      apiKeyProblem: null,
      timeoutMs: 300_000,
    });
  });

  it("uses the DOSSIER_AI_* variables until a provider is saved", () => {
    const config = resolveAiConfig(nothingSaved, {
      DOSSIER_AI_PROVIDER: "anthropic",
      DOSSIER_AI_KEY: "sk-env",
      DOSSIER_AI_TIMEOUT_SECONDS: 90,
    });
    expect(config).toMatchObject({
      provider: "ANTHROPIC",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-5-5",
      apiKey: "sk-env",
      timeoutMs: 90_000,
    });
  });

  it("takes a timeout saved in Settings before DOSSIER_AI_TIMEOUT_SECONDS and the provider's own, for any provider (public issue 118)", () => {
    const env = { DOSSIER_AI_PROVIDER: "anthropic", DOSSIER_AI_TIMEOUT_SECONDS: 90 } as Parameters<typeof resolveAiConfig>[1];
    expect(resolveAiConfig({ ...nothingSaved, aiTimeoutSeconds: 900 }, env).timeoutMs).toBe(900_000);
    expect(resolveAiConfig({ ...nothingSaved, provider: "LMSTUDIO", aiTimeoutSeconds: 1_200 }, noEnv).timeoutMs).toBe(1_200_000);
    expect(resolveAiConfig({ ...nothingSaved, aiTimeoutSeconds: null }, env).timeoutMs).toBe(90_000);
  });

  it("knows Mistral's address and a default model", () => {
    expect(resolveAiConfig(nothingSaved, { DOSSIER_AI_PROVIDER: "mistral", DOSSIER_AI_KEY: "mk-env" })).toMatchObject({
      provider: "MISTRAL",
      baseUrl: "https://api.mistral.ai/v1",
      model: "mistral-small-2603",
      apiKey: "mk-env",
      timeoutMs: 120_000,
    });
  });

  it("finds LM Studio on the Docker host, as patient as a local model", () => {
    expect(resolveAiConfig(nothingSaved, { DOSSIER_AI_PROVIDER: "lmstudio" })).toMatchObject({
      provider: "LMSTUDIO",
      baseUrl: "http://host.docker.internal:1234",
      model: null,
      timeoutMs: 300_000,
    });
  });

  it("prefers what's saved in Settings, with its own key", () => {
    const saved = { provider: "OPENAI" as const, baseUrl: "https://llm.example/v1", model: "gpt-x", apiKeyEnc: encryptApiKey("sk-saved") };
    const config = resolveAiConfig(saved, { DOSSIER_AI_PROVIDER: "local", DOSSIER_AI_URL: "http://ollama:11434", DOSSIER_AI_KEY: "sk-env" });
    expect(config).toMatchObject({ provider: "OPENAI", baseUrl: "https://llm.example/v1", model: "gpt-x", apiKey: "sk-saved", timeoutMs: 120_000 });
  });

  it("lends the env key only to a saved provider of the same kind", () => {
    const saved = { provider: "ANTHROPIC" as const, baseUrl: null, model: null, apiKeyEnc: null };
    expect(resolveAiConfig(saved, { DOSSIER_AI_PROVIDER: "anthropic", DOSSIER_AI_KEY: "sk-env" }).apiKey).toBe("sk-env");
    expect(resolveAiConfig(saved, { DOSSIER_AI_PROVIDER: "openai", DOSSIER_AI_KEY: "sk-env" }).apiKey).toBeNull();
  });

  it("lends the env key only to the env's own server (public PR 107)", () => {
    const source = { DOSSIER_AI_PROVIDER: "openai" as const, DOSSIER_AI_URL: "https://openrouter.ai/api/v1", DOSSIER_AI_KEY: "sk-or-env" };
    const saved = { provider: "OPENAI" as const, baseUrl: "https://api.deepseek.com", model: null, apiKeyEnc: null };
    expect(resolveAiConfig(saved, source).apiKey).toBeNull();
    expect(resolveAiConfig({ ...saved, baseUrl: "https://openrouter.ai/v1" }, source).apiKey).toBe("sk-or-env");
    // Neither address set: both are the provider's default.
    expect(resolveAiConfig({ ...saved, baseUrl: null }, { DOSSIER_AI_PROVIDER: "openai", DOSSIER_AI_KEY: "sk-env" }).apiKey).toBe("sk-env");
  });

  it("reports a saved key it can't read instead of failing", () => {
    const saved = { provider: "ANTHROPIC" as const, baseUrl: null, model: null, apiKeyEnc: encryptApiKey("sk", "b".repeat(32)) };
    const config = resolveAiConfig(saved, noEnv);
    expect(config).toMatchObject({ apiKey: null, apiKeyProblem: "Your saved API key can't be read. Please enter it again." });
    expect(() => createProvider(config)).toThrow(AiError);
  });
});

describe("createProvider", () => {
  it("picks the implementation for the provider", () => {
    const base = { baseUrl: "http://x", model: "m", apiKey: "k", apiKeyProblem: null, timeoutMs: 1000 };
    expect(createProvider({ ...base, provider: "LOCAL" }).kind).toBe("LOCAL");
    expect(createProvider({ ...base, provider: "OPENAI" }).kind).toBe("OPENAI");
    expect(createProvider({ ...base, provider: "ANTHROPIC" }).kind).toBe("ANTHROPIC");
    expect(createProvider({ ...base, provider: "MISTRAL" }).kind).toBe("MISTRAL");
    expect(createProvider({ ...base, provider: "LMSTUDIO" }).kind).toBe("LMSTUDIO");
  });
});

describe("isAiUsable (#221)", () => {
  const usable = async (settings: Record<string, unknown>) => {
    saved.settings = { provider: null, baseUrl: null, model: null, apiKeyEnc: null, ...settings };
    return isAiUsable();
  };

  it("needs a provider with its model", async () => {
    expect(await usable({})).toBe(false);
    expect(await usable({ provider: "LOCAL" })).toBe(false);
    expect(await usable({ provider: "LOCAL", model: "qwen2.5:7b" })).toBe(true);
    // An OpenAI-compatible server may need no key.
    expect(await usable({ provider: "OPENAI", baseUrl: "http://llm.lan/v1", model: "gpt-x" })).toBe(true);
  });

  it("needs a readable key for the hosted providers that always need one", async () => {
    expect(await usable({ provider: "ANTHROPIC" })).toBe(false);
    expect(await usable({ provider: "ANTHROPIC", apiKeyEnc: encryptApiKey("sk-saved") })).toBe(true);
    expect(await usable({ provider: "MISTRAL", apiKeyEnc: encryptApiKey("sk", "b".repeat(32)) })).toBe(false);
  });
});

describe("resolveAiConfigChain (BYOK & Global Keys)", () => {
  const userSaved = {
    provider: "OPENAI" as const,
    baseUrl: null,
    model: "gpt-4o",
    apiKeyEnc: encryptApiKey("sk-user"),
  };
  const globalSaved = {
    provider: "OPENAI" as const,
    baseUrl: null,
    model: "gpt-4o-mini",
    apiKeyEnc: encryptApiKey("sk-global"),
    keyPreference: "USER_FIRST" as const,
  };

  it("forbids global and env keys when allowGlobalKeys is false", () => {
    const withoutUserKey = resolveAiConfigChain(nothingSaved, globalSaved, { DOSSIER_AI_PROVIDER: "openai", DOSSIER_AI_KEY: "sk-env" }, { allowGlobalKeys: false });
    expect(withoutUserKey).toHaveLength(1);
    expect(withoutUserKey[0].apiKey).toBeNull();

    const withUserKey = resolveAiConfigChain(userSaved, globalSaved, { DOSSIER_AI_PROVIDER: "openai", DOSSIER_AI_KEY: "sk-env" }, { allowGlobalKeys: false });
    expect(withUserKey).toHaveLength(1);
    expect(withUserKey[0].apiKey).toBe("sk-user");
  });

  it("orders [user, global] when keyPreference is USER_FIRST and [global, user] when GLOBAL_FIRST", () => {
    const userFirst = resolveAiConfigChain(userSaved, globalSaved, noEnv, { allowGlobalKeys: true, keyPreference: "USER_FIRST" });
    expect(userFirst.map((c) => c.apiKey)).toEqual(["sk-user", "sk-global"]);

    const globalFirst = resolveAiConfigChain(userSaved, globalSaved, noEnv, { allowGlobalKeys: true, keyPreference: "GLOBAL_FIRST" });
    expect(globalFirst.map((c) => c.apiKey)).toEqual(["sk-global", "sk-user"]);
  });
});

describe("sameServer", () => {
  it("compares scheme, host and port, with the provider's default for an empty address", () => {
    expect(sameServer("OPENAI", "https://openrouter.ai/v1", "https://OpenRouter.ai/api/v1/")).toBe(true);
    expect(sameServer("OPENAI", "", "https://api.openai.com/v1")).toBe(true);
    expect(sameServer("OPENAI", "https://openrouter.ai/api/v1", "https://openrouter.ai.example/api/v1")).toBe(false);
    expect(sameServer("OPENAI", "https://openrouter.ai", "http://openrouter.ai")).toBe(false);
    expect(sameServer("LMSTUDIO", "http://localhost:1234", "http://host.docker.internal:1234")).toBe(false);
    expect(sameServer("OPENAI", "https://", "https://")).toBe(false);
  });
});

describe("non-admin SSRF and local AI guards", () => {
  it("blocks LOCAL, LMSTUDIO, non-https schemes, loopback, RFC1918, metadata IPs, and private DNS answers for non-admins", async () => {
    expect(nonAdminAiTargetProblem("LOCAL", "http://localhost:11434")).toContain("administrator");
    expect(nonAdminAiTargetProblem("LMSTUDIO", "https://llm.example.com")).toContain("administrator");
    expect(nonAdminAiTargetProblem("OPENAI", "http://api.openai.com/v1")).toContain("https://");
    expect(nonAdminAiTargetProblem("OPENAI", "https://127.0.0.1:8080/v1")).toContain("private");
    expect(nonAdminAiTargetProblem("OPENAI", "https://169.254.169.254/latest/meta-data")).toContain("private");
    expect(nonAdminAiTargetProblem("OPENAI", "https://10.0.0.5/v1")).toContain("private");
    expect(nonAdminAiTargetProblem("OPENAI", "https://[::1]:8080/v1")).toContain("private");
    expect(nonAdminAiTargetProblem("OPENAI", "https://host.docker.internal/v1")).toContain("private");
    expect(nonAdminAiTargetProblem("OPENAI", "https://postgres:5432/v1")).toContain("private");
    expect(nonAdminAiTargetProblem("OPENAI", "https://openrouter.ai/api/v1")).toBeNull();

    // DNS rebinding check: public hostname resolving to 169.254.169.254 (EPRIVATE) is rejected!
    const fakeRebindLookup = ((_host: string, _opts: unknown, cb: (err: Error | null, address: string, family: number) => void) => {
      cb(Object.assign(new Error("private address"), { code: "EPRIVATE" }), "", 0);
    }) as Parameters<typeof verifyNonAdminAiTarget>[2];
    expect(await verifyNonAdminAiTarget("OPENAI", "https://rebind.attacker.example/v1", fakeRebindLookup)).toContain("private");

    // Runtime getAiProvider blocks non-admin personal SSRF config even if imported into Settings:
    saved.settings = {
      provider: "OPENAI",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "llama3",
      apiKeyEnc: encryptApiKey("sk-user"),
    };
    await withStrictTenantMode(async () => {
      await expect(
        runWithUserContext({ userId: "u-carlos", role: UserRole.USER, allowGlobalKeys: false, keyPreference: null }, () => getAiProvider()),
      ).rejects.toThrow("https://");
    });
  });
});

describe("loadAiSettingsConfig", () => {
  it("selects the user's saved personal key on Settings → AI provider even when keyPreference is GLOBAL_FIRST", async () => {
    saved.globalSettings = {
      provider: "OPENAI",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "nvidia/nemotron-3-ultra-550b-a55b:free",
      apiKeyEnc: encryptApiKey("sk-or-v1-revoked5518"),
    };
    saved.settings = {
      provider: "OPENAI",
      baseUrl: null,
      model: null,
      apiKeyEnc: encryptApiKey("sk-or-v1-valid0079d4"),
      aiTest: null,
    };
    try {
      await runWithUserContext(
        { userId: "u-admin", role: UserRole.ADMIN, allowGlobalKeys: true, keyPreference: "GLOBAL_FIRST" },
        async () => {
          const cfg = await loadAiSettingsConfig();
          expect(cfg.apiKey).toBe("sk-or-v1-valid0079d4");
          expect(cfg.keySource).toBe("USER");
          const view = await loadAiSettingsView();
          expect(view.keyEnding).toBe("79d4");
          expect(view.keyState).toBe("set");
        },
      );
    } finally {
      saved.globalSettings = null;
    }
  });
});
