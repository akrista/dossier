import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { AiProvider, JobStatus, KeyPreference, UserRole } from "@/generated/prisma/enums";
import { quotaPolicySchema } from "@/lib/settings";

const saveGlobalKeySettingsMock = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, data: null })));
const saveGlobalQuotaPoliciesMock = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, data: null })));
const setUserApiKeysMock = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, data: null })));
const setUserQuotaOverrideMock = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, data: null })));
const saveAdminInstanceSettingsMock = vi.hoisted(() =>
  vi.fn(async () => ({
    ok: true as const,
    data: {
      googleClient: { id: "gid", idState: "set" as const, secretState: "set" as const },
      smtp: { host: "smtp.fastmail.com", port: 587, user: "u", from: "u@example.com", source: "app" as const, passState: "set" as const },
    },
  })),
);
const testInviteSmtpMock = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, data: { sent: true as const, to: "ops@example.com" } })));
const revokeUserSessionsMock = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, data: { sessionVersion: 1 } })));
const adminCancelJobMock = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, data: null })));
const adminRetryJobMock = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, data: null })));
const clearLoginThrottleMock = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, data: { cleared: 1 } })));
const runBackupNowMock = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, data: { written: 1, files: [] } })));
const testGlobalAiConnectionMock = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true as const, data: { connected: true as const, model: "claude-sonnet-5", seconds: 0.4, at: "2026-12-06T00:00:00.000Z" } })),
);

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/admin" }));
vi.mock("./actions", () => ({
  adminCancelJob: adminCancelJobMock,
  adminRetryJob: adminRetryJobMock,
  checkAdminUpdates: vi.fn(async () => ({ ok: true as const, data: { status: "latest" as const } })),
  clearLoginThrottle: clearLoginThrottleMock,
  createUser: vi.fn(),
  deleteUser: vi.fn(),
  resetUserCredentials: vi.fn(),
  revokeUserSessions: revokeUserSessionsMock,
  runBackupNow: runBackupNowMock,
  saveAdminInstanceSettings: saveAdminInstanceSettingsMock,
  saveGlobalKeySettings: saveGlobalKeySettingsMock,
  saveGlobalQuotaPolicies: saveGlobalQuotaPoliciesMock,
  setUserApiKeys: setUserApiKeysMock,
  setUserQuotaOverride: setUserQuotaOverrideMock,
  testGlobalAiConnection: testGlobalAiConnectionMock,
  testGlobalPortal: vi.fn(async () => ({ ok: true as const, data: { connected: true as const, seconds: 0.2 } })),
  testGlobalScoringModel: vi.fn(async () => ({ ok: true as const, data: { connected: true as const, model: "jev", seconds: 0.3 } })),
  testInviteSmtp: testInviteSmtpMock,
  updateUserAccess: vi.fn(),
}));

import { AdminScreen } from "./admin-screen";

describe("AdminScreen", () => {
  it("renders tabbed navigation, user search/filtering, health badges, Force sign-out, and full BYOK + global key controls", async () => {
    const user = userEvent.setup();
    render(
      <AdminScreen
        currentUserId="admin-1"
        initialUsers={[
          {
            id: "admin-1",
            email: "admin@example.com",
            name: "Admin User",
            role: UserRole.ADMIN,
            allowGlobalKeys: true,
            keyPreference: null,
            disabled: false,
            hasPassword: true,
            invitePending: false,
            aiProvider: AiProvider.OPENAI,
            aiModel: "gpt-5",
            aiKeyState: "set",
            scorer: "OPENROUTER",
            openrouterScoringModel: "openai/gpt-4o-mini",
            scoringKeyStates: { JEV: "set", DECISIONS: "none", OPENROUTER: "set" },
            jsearchKeyState: "none",
            adzunaAppId: "",
            adzunaKeyState: "none",
            customPortals: [
              {
                id: "ACME_JOBS",
                name: "Acme Jobs",
                secretFields: [{ name: "apiKey", label: "API Key", state: "set" }],
                textFields: [{ name: "board", label: "Board slug", value: "acme" }],
              },
            ],
            health: {
              agentEnabled: true,
              enabledAgentSearches: 2,
              pausedChannels: 1,
              google: { connected: true, email: "admin@gmail.com", lastSyncAt: null, problem: null },
            },
            lastSignInAt: "2026-10-31T10:00:00.000Z",
            applicationCount: 7,
            createdAt: "2026-10-30T00:00:00.000Z",
          },
          {
            id: "user-1",
            email: "member@example.com",
            name: "Member User",
            role: UserRole.USER,
            allowGlobalKeys: false,
            keyPreference: KeyPreference.USER_FIRST,
            disabled: false,
            hasPassword: false,
            invitePending: true,
            aiProvider: null,
            aiKeyState: "none",
            jsearchKeyState: "set",
            adzunaAppId: "",
            adzunaKeyState: "none",
            lastSignInAt: null,
            applicationCount: 0,
            createdAt: "2026-10-31T00:00:00.000Z",
          },
        ]}
        initialGlobal={{
          keyPreference: KeyPreference.USER_FIRST,
          ai: {
            provider: AiProvider.ANTHROPIC,
            baseUrl: "https://api.anthropic.com",
            model: "claude-sonnet-5",
            keyState: "set",
            timeoutSeconds: 90,
            openrouterDataCollection: "deny",
          },
          jobSearch: {
            source: "JSEARCH",
            jsearch: { host: "openwebninja", keyState: "set" },
            adzuna: { appId: "", keyState: "none" },
            arbeitsagentur: { offered: true, acceptedAt: null },
            freehire: { host: "freehire.me" },
            portals: [
              {
                id: "JSEARCH",
                name: "JSearch",
                description: "Global aggregator",
                tag: "API key",
                keyUrl: null,
                quotaPeriod: "this month",
                countries: null,
                kinds: [],
                version: "1.0.0",
                on: true,
                consent: null,
                acceptedAt: null,
                installed: null,
                update: null,
                withdrawal: null,
                fields: [],
              },
              {
                id: "ARBEITSAGENTUR",
                name: "Bundesagentur für Arbeit",
                description: "German job board",
                tag: "Free",
                keyUrl: null,
                quotaPeriod: null,
                countries: ["DE"],
                kinds: [],
                version: "1.0.0",
                on: false,
                consent: "BA note",
                acceptedAt: null,
                installed: null,
                update: null,
                withdrawal: null,
                fields: [],
              },
            ],
          },
          scoring: {
            scorer: "JEV",
            keys: { JEV: "set", DECISIONS: "none", OPENROUTER: "none" },
            openrouterModel: "openai/gpt-6-luna",
            openrouterDataCollection: "deny",
          },
        }}
      />,
    );

    // Tab bar rendered with all 4 tabs:
    expect(screen.getByRole("tab", { name: /Users/i })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Keys & Portals" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tab", { name: "Instance Settings" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Operations & Security/i })).toBeInTheDocument();

    // Users tab content & health badges:
    expect(screen.getByRole("heading", { name: "Administration" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Invite or create user" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Users (2)" })).toBeInTheDocument();
    expect(screen.getByText("Agent: On (2 searches)")).toBeInTheDocument();
    expect(screen.getByText("Google: admin@gmail.com")).toBeInTheDocument();
    expect(screen.getByText("1 paused channel")).toBeInTheDocument();
    expect(screen.getByText("Invite pending")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revoke invite" })).toBeInTheDocument();

    const keyPolicySelects = screen.getAllByLabelText("Key policy") as HTMLSelectElement[];
    expect(keyPolicySelects).toHaveLength(3);
    expect(keyPolicySelects[0].value).toBe("BYOK_ONLY");
    expect(keyPolicySelects[1].value).toBe("USER_FIRST");
    expect(keyPolicySelects[2].value).toBe("BYOK_ONLY");

    // Search & filter users:
    await user.type(screen.getByLabelText("Search users"), "member");
    expect(screen.getByRole("heading", { name: "Users (1)" })).toBeInTheDocument();
    expect(screen.queryByText("Admin User")).not.toBeInTheDocument();
    await user.clear(screen.getByLabelText("Search users"));
    expect(screen.getByRole("heading", { name: "Users (2)" })).toBeInTheDocument();

    // Force sign-out invokes revokeUserSessions:
    const forceButtons = screen.getAllByRole("button", { name: "Force sign-out" });
    await user.click(forceButtons[0]);
    expect(revokeUserSessionsMock).toHaveBeenCalledWith({ userId: "admin-1" });

    // Manage BYOK keys drawer exposes AI provider/model, scoring keys, and custom portals:
    const manageButtons = screen.getAllByRole("button", { name: "Manage BYOK keys" });
    await user.click(manageButtons[0]);
    expect(screen.getByLabelText("User AI provider")).toHaveValue("OPENAI");
    expect(screen.getByLabelText("User AI model")).toHaveValue("gpt-5");
    expect(screen.getByLabelText("User scoring model")).toHaveValue("OPENROUTER");
    expect(screen.getByLabelText("Acme Jobs · Board slug")).toHaveValue("acme");
    expect(screen.getByRole("button", { name: "Clear Acme Jobs API Key" })).toBeInTheDocument();

    // Switch to Keys & Portals tab:
    await user.click(screen.getByRole("tab", { name: "Keys & Portals" }));
    expect(screen.getByRole("heading", { name: "Global keys & failover policy" })).toBeInTheDocument();
    expect(screen.getByLabelText("Global key priority")).toHaveValue("USER_FIRST");
    expect(screen.getByLabelText("Global AI timeout (seconds)")).toHaveValue("90");
    expect(screen.getByLabelText("Global OpenRouter data policy")).toHaveValue("deny");
    expect(screen.getByLabelText("Global scoring model")).toHaveValue("JEV");
    expect(screen.getByRole("button", { name: "Clear global AI key" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear global JSearch key" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear global TypeSafe key" })).toBeInTheDocument();
    expect(screen.getByText("I understand Bundesagentur für Arbeit search terms")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Test global AI" }));
    expect(testGlobalAiConnectionMock).toHaveBeenCalledOnce();
    expect(await screen.findByText(/Connected \(claude-sonnet-5/)).toBeInTheDocument();
  });

  it("displays global pool analytics, live upstream snapshots, per-user GLOBAL vs USER usage, and saves quota policies + overrides", async () => {
    const user = userEvent.setup();
    render(
      <AdminScreen
        currentUserId="admin-1"
        initialUsers={[
          {
            id: "user-1",
            email: "member@example.com",
            name: "Member User",
            role: UserRole.USER,
            allowGlobalKeys: true,
            keyPreference: KeyPreference.USER_FIRST,
            globalQuotaOverride: quotaPolicySchema.parse({ aiDailyTokens: 40_000 }),
            usage: {
              globalTokensDay: 3_000,
              globalTokensMonth: 18_500,
              userTokensMonth: 9_200,
              globalSearchesDay: 1,
              globalSearchesMonth: 6,
              userSearchesMonth: 4,
            },
            disabled: false,
            hasPassword: true,
            invitePending: false,
            aiProvider: AiProvider.OPENAI,
            aiKeyState: "set",
            jsearchKeyState: "none",
            adzunaAppId: "",
            adzunaKeyState: "none",
            lastSignInAt: "2026-12-05T10:00:00.000Z",
            applicationCount: 2,
            createdAt: "2026-11-01T00:00:00.000Z",
          },
        ]}
        initialGlobal={{
          keyPreference: KeyPreference.USER_FIRST,
          ai: {
            provider: AiProvider.OPENAI,
            baseUrl: "https://openrouter.ai/api/v1",
            model: "openai/gpt-6-luna",
            keyState: "set",
          },
          jobSearch: {
            source: "JSEARCH",
            jsearch: { host: "rapidapi", keyState: "set" },
            adzuna: { appId: "", keyState: "none" },
            arbeitsagentur: { offered: true, acceptedAt: null },
            freehire: { host: "freehire.me" },
          },
          globalPoolQuotas: quotaPolicySchema.parse({ aiDailyTokens: 500_000, portalDailySearches: 50 }),
          defaultUserShareQuotas: quotaPolicySchema.parse({ aiDailyTokens: 25_000, portalDailySearches: 5 }),
          poolUsage: {
            aiTokensDay: 120_000,
            aiTokensMonth: 850_000,
            scoringCallsDay: 14,
            scoringCallsMonth: 95,
            portalSearchesDay: 8,
            portalSearchesMonth: 44,
            snapshots: [
              { scope: "ai:OPENROUTER", remaining: 31.5, limit: 50, unit: "credits", resetsAt: null },
              { scope: "portal:JSEARCH", remaining: 412, limit: 500, unit: "requests", resetsAt: null },
            ],
          },
        }}
      />,
    );

    // Per-user GLOBAL vs USER usage breakdown and override badge on Users tab:
    expect(screen.getByText(/18,500/)).toBeInTheDocument();
    expect(screen.getByText(/9,200/)).toBeInTheDocument();
    expect(screen.getByText("Custom quota override")).toBeInTheDocument();

    // Open per-user quota override panel & save:
    await user.click(screen.getByRole("button", { name: "Quota override" }));
    const userPortalInput = screen.getByLabelText("User daily shared portal searches");
    await user.type(userPortalInput, "15");
    await user.click(screen.getByRole("button", { name: "Save user quota override" }));
    expect(setUserQuotaOverrideMock).toHaveBeenCalledWith({
      userId: "user-1",
      override: {
        aiDailyTokens: 40_000,
        aiMonthlyTokens: null,
        portalDailySearches: 15,
        portalMonthlySearches: null,
      },
    });

    // Switch to Keys & Portals tab to inspect global pool totals & save quota policies:
    await user.click(screen.getByRole("tab", { name: "Keys & Portals" }));
    expect(screen.getByText(/120,000 \/ 500,000 today/)).toBeInTheDocument();
    expect(screen.getByText(/31\.50 \/ 50\.00 credits remaining/)).toBeInTheDocument();
    expect(screen.getByText(/412 \/ 500 requests remaining/)).toBeInTheDocument();

    const poolMonthlyInput = screen.getByLabelText("Global pool monthly AI tokens");
    await user.type(poolMonthlyInput, "5000000");
    await user.click(screen.getByRole("button", { name: "Save quota policies" }));
    expect(saveGlobalQuotaPoliciesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        globalPoolQuotas: expect.objectContaining({ aiDailyTokens: 500_000, aiMonthlyTokens: 5_000_000 }),
        defaultUserShareQuotas: expect.objectContaining({ aiDailyTokens: 25_000, portalDailySearches: 5 }),
      }),
    );
  });

  it("wires Instance Settings (SMTP, Google OAuth, retention) and Operations & Security (jobs, lockouts, backups)", async () => {
    const user = userEvent.setup();
    render(
      <AdminScreen
        currentUserId="admin-1"
        initialTab="instance"
        initialUsers={[
          {
            id: "admin-1",
            email: "admin@example.com",
            name: "Admin",
            role: UserRole.ADMIN,
            allowGlobalKeys: true,
            keyPreference: null,
            disabled: false,
            hasPassword: true,
            invitePending: false,
            aiProvider: null,
            aiKeyState: "none",
            jsearchKeyState: "none",
            adzunaAppId: "",
            adzunaKeyState: "none",
            lastSignInAt: null,
            applicationCount: 0,
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ]}
        initialGlobal={{
          keyPreference: KeyPreference.USER_FIRST,
          ai: { provider: AiProvider.LOCAL, baseUrl: "http://localhost:11434", model: "llama3", keyState: "none" },
          jobSearch: {
            source: "OFF",
            jsearch: { host: "openwebninja", keyState: "none" },
            adzuna: { appId: "", keyState: "none" },
            arbeitsagentur: { offered: true, acceptedAt: null },
            freehire: { host: "freehire.me" },
          },
        }}
        initialOps={{
          jobs: [
            {
              id: "job-running",
              userId: "admin-1",
              userEmail: "admin@example.com",
              type: "extract-posting",
              status: JobStatus.RUNNING,
              step: "Reading posting",
              error: null,
              createdAt: "2026-12-06T12:00:00.000Z",
              startedAt: "2026-12-06T12:00:01.000Z",
              finishedAt: null,
            },
            {
              id: "job-failed",
              userId: "admin-1",
              userEmail: "admin@example.com",
              type: "write-application",
              status: JobStatus.FAILED,
              step: null,
              error: "Provider timed out",
              createdAt: "2026-12-06T11:50:00.000Z",
              startedAt: "2026-12-06T11:50:01.000Z",
              finishedAt: "2026-12-06T11:51:00.000Z",
            },
          ],
          lockouts: [
            {
              key: "203.0.113.42",
              failures: 8,
              windowStart: "2026-12-06T11:55:00.000Z",
              blockedUntil: "2026-12-06T12:10:00.000Z",
              active: true,
              updatedAt: "2026-12-06T11:59:00.000Z",
            },
          ],
          backups: [
            {
              dirSegment: "admin-1",
              userLabel: "admin@example.com",
              file: "dossier-backup-manual-2026-12-06-120000.json",
              modifiedAt: "2026-12-06T12:00:00.000Z",
              sizeBytes: 2048,
            },
          ],
        }}
      />,
    );

    // Instance Settings tab:
    await user.type(screen.getByLabelText("SMTP host"), "smtp.fastmail.com");
    await user.type(screen.getByLabelText("SMTP From address"), "ops@example.com");
    await user.click(screen.getByRole("button", { name: "Save instance settings" }));
    expect(saveAdminInstanceSettingsMock).toHaveBeenCalledWith(
      expect.objectContaining({ smtpHost: "smtp.fastmail.com", smtpFrom: "ops@example.com" }),
    );

    await user.type(screen.getByLabelText("Test recipient email"), "ops@example.com");
    await user.click(screen.getByRole("button", { name: "Send test email" }));
    expect(testInviteSmtpMock).toHaveBeenCalledWith({ to: "ops@example.com" });

    // Switch to Operations & Security tab:
    await user.click(screen.getByRole("tab", { name: /Operations & Security/i }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(adminCancelJobMock).toHaveBeenCalledWith({ jobId: "job-running" });

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(adminRetryJobMock).toHaveBeenCalledWith({ jobId: "job-failed" });

    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(clearLoginThrottleMock).toHaveBeenCalledWith({ key: "203.0.113.42" });

    await user.click(screen.getByRole("button", { name: "Run backup now" }));
    expect(runBackupNowMock).toHaveBeenCalledWith({});

    const downloadLink = screen.getByRole("link", { name: "Download" });
    expect(downloadLink).toHaveAttribute(
      "href",
      "/api/admin/backups/admin-1/dossier-backup-manual-2026-12-06-120000.json",
    );
  });

  it("parses adminTabFromParam from a non-client module safe for RSC callers", async () => {
    const { adminTabFromParam } = await import("./tabs");
    expect(adminTabFromParam(undefined)).toBe("users");
    expect(adminTabFromParam("invalid")).toBe("users");
    expect(adminTabFromParam("keys")).toBe("keys");
    expect(adminTabFromParam("instance")).toBe("instance");
    expect(adminTabFromParam("ops")).toBe("ops");
  });
});
