import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AiProvider, JobStatus, KeyPreference, KeySource, UserRole } from "@/generated/prisma/enums";
import { verifyPassword } from "@/lib/auth/password-hash";
import { runUnscoped, runWithUserId } from "@/lib/auth/user-context";
import { createTestClient, resetDatabase } from "@/test/db";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
const sessionState = vi.hoisted(() => ({
  userId: "admin-1",
  role: "ADMIN" as UserRole,
  allowGlobalKeys: true,
  keyPreference: null as KeyPreference | null,
}));

vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({
    persistent: false,
    issuedAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
    userId: sessionState.userId,
    role: sessionState.role,
    allowGlobalKeys: sessionState.allowGlobalKeys,
    keyPreference: sessionState.keyPreference,
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/env", () => ({
  env: { DOSSIER_SECRET: "s".repeat(40), DOSSIER_DATA_DIR: "/tmp" },
}));

import {
  adminCancelJob,
  adminRetryJob,
  clearLoginThrottle,
  createUser,
  deleteUser,
  resetUserCredentials,
  revokeUserSessions,
  runBackupNow,
  saveAdminInstanceSettings,
  saveGlobalKeySettings,
  saveGlobalQuotaPolicies,
  setUserApiKeys,
  setUserQuotaOverride,
  testInviteSmtp,
  updateUserAccess,
} from "./actions";
import { deleteAllBackups } from "@/lib/backups";
import { loadAdminDashboardData } from "./data";

const prisma = () => db.client!;

beforeEach(async () => {
  await resetDatabase(prisma());
  sessionState.userId = "admin-1";
  sessionState.role = UserRole.ADMIN;
  sessionState.allowGlobalKeys = true;
  sessionState.keyPreference = null;

  await runUnscoped(() =>
    prisma().user.create({
      data: {
        id: "admin-1",
        email: "admin@example.com",
        name: "Admin One",
        passwordHash: "hashed-pw",
        role: UserRole.ADMIN,
        allowGlobalKeys: true,
      },
    }),
  );
});

afterAll(async () => prisma().$disconnect());

describe("Admin actions (Task 5.1)", () => {
  it("rejects calls when the signed-in user is not an ADMIN", async () => {
    sessionState.role = UserRole.USER;
    const res = await createUser({
      email: "bob@example.com",
      role: UserRole.USER,
      allowGlobalKeys: false,
    });
    expect(res).toEqual({
      ok: false,
      error: "Only an administrator can do that.",
    });
  });

  it("creates users with either a direct password or a one-time invite link", async () => {
    const invited = await createUser({
      email: "Alice@Example.com",
      name: "Alice",
      role: UserRole.USER,
      allowGlobalKeys: true,
      keyPreference: KeyPreference.USER_FIRST,
    });
    expect(invited.ok).toBe(true);
    if (!invited.ok) return;
    expect(invited.data.invitePath).toMatch(/^\/login\/invite\?token=[A-Za-z0-9_-]+$/);

    const direct = await createUser({
      email: "bob@example.com",
      name: "Bob",
      role: UserRole.USER,
      allowGlobalKeys: false,
      password: "super-secret-password",
    });
    expect(direct).toEqual({
      ok: true,
      data: { userId: expect.any(String), invitePath: null },
    });
    if (!direct.ok) return;

    const bob = await runUnscoped(() => prisma().user.findUniqueOrThrow({ where: { id: direct.data.userId } }));
    expect(await verifyPassword("super-secret-password", bob.passwordHash)).toBe(true);
    expect(bob.allowGlobalKeys).toBe(false);
    expect(bob.keyPreference).toBeNull();

    const alice = await runUnscoped(() => prisma().user.findUniqueOrThrow({ where: { id: invited.data.userId } }));
    expect(alice.allowGlobalKeys).toBe(true);
    expect(alice.keyPreference).toBe(KeyPreference.USER_FIRST);
  });

  it("protects the last active ADMIN from being disabled, demoted, or deleted", async () => {
    expect(await updateUserAccess({ userId: "admin-1", disabled: true })).toEqual({
      ok: false,
      error: "You cannot disable or demote the last active administrator.",
    });
    expect(await updateUserAccess({ userId: "admin-1", role: UserRole.USER })).toEqual({
      ok: false,
      error: "You cannot disable or demote the last active administrator.",
    });
    expect(await deleteUser({ userId: "admin-1" })).toEqual({
      ok: false,
      error: "You cannot delete the last active administrator.",
    });
  });

  it("updates user access flags, resets credentials, and deletes non-last users with their data", async () => {
    const created = await createUser({
      email: "member@example.com",
      role: UserRole.USER,
      allowGlobalKeys: false,
      password: "initial-password-123",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const userId = created.data.userId;

    await runWithUserId(userId, async () => {
      const profile = await prisma().profile.create({ data: { name: "Member Profile" } });
      await prisma().application.create({ data: { company: "Acme", role: "Designer" } });
      await prisma().skill.create({ data: { profileId: profile.id, name: "Figma" } });
      await prisma().job.create({ data: { id: "queued-job-1", type: "extract-posting", status: JobStatus.QUEUED, input: {} } });
    });

    expect(
      await updateUserAccess({
        userId,
        allowGlobalKeys: true,
        keyPreference: KeyPreference.GLOBAL_FIRST,
        disabled: true,
      }),
    ).toEqual({ ok: true, data: null });

    const cancelledJob = await runUnscoped(() => prisma().job.findUniqueOrThrow({ where: { id: "queued-job-1" } }));
    expect(cancelledJob.status).toBe(JobStatus.FAILED);

    const afterGlobalFirst = await runUnscoped(() => prisma().user.findUniqueOrThrow({ where: { id: userId } }));
    expect(afterGlobalFirst.allowGlobalKeys).toBe(true);
    expect(afterGlobalFirst.keyPreference).toBe(KeyPreference.GLOBAL_FIRST);

    // Switching to allowGlobalKeys = true with null keyPreference defaults to USER_FIRST
    expect(
      await updateUserAccess({
        userId,
        allowGlobalKeys: true,
        keyPreference: null,
      }),
    ).toEqual({ ok: true, data: null });
    const afterUserFirstDefault = await runUnscoped(() => prisma().user.findUniqueOrThrow({ where: { id: userId } }));
    expect(afterUserFirstDefault.allowGlobalKeys).toBe(true);
    expect(afterUserFirstDefault.keyPreference).toBe(KeyPreference.USER_FIRST);

    // Switching to BYOK only (allowGlobalKeys = false) clears keyPreference to null
    expect(
      await updateUserAccess({
        userId,
        allowGlobalKeys: false,
      }),
    ).toEqual({ ok: true, data: null });
    const afterByokOnly = await runUnscoped(() => prisma().user.findUniqueOrThrow({ where: { id: userId } }));
    expect(afterByokOnly.allowGlobalKeys).toBe(false);
    expect(afterByokOnly.keyPreference).toBeNull();

    const reset = await resetUserCredentials({ userId });
    expect(reset.ok).toBe(true);
    if (reset.ok) expect(reset.data.invitePath).toMatch(/^\/login\/invite\?token=/);

    expect(await deleteUser({ userId })).toEqual({ ok: true, data: null });
    expect(await runUnscoped(() => prisma().user.findUnique({ where: { id: userId } }))).toBeNull();
    expect(await runUnscoped(() => prisma().application.count({ where: { userId } }))).toBe(0);
    expect(await runUnscoped(() => prisma().skill.count({ where: { userId } }))).toBe(0);
  });

  it("sets and clears a specific user's BYOK keys and global keys without exposing plaintext", async () => {
    const created = await createUser({
      email: "byok@example.com",
      role: UserRole.USER,
      allowGlobalKeys: true,
    });
    if (!created.ok) throw new Error(created.error);
    const userId = created.data.userId;

    expect(
      await setUserApiKeys({
        userId,
        aiProvider: AiProvider.OPENAI,
        aiKey: { action: "set", value: "sk-user-secret" },
        jsearchKey: { action: "set", value: "ak-user-jsearch" },
      }),
    ).toEqual({ ok: true, data: null });

    expect(
      await saveGlobalKeySettings({
        keyPreference: KeyPreference.GLOBAL_FIRST,
        aiProvider: AiProvider.ANTHROPIC,
        aiModel: "claude-sonnet-5",
        aiKey: { action: "set", value: "sk-global-secret" },
        jobSource: "JSEARCH",
        jsearchKey: { action: "set", value: "ak-global-jsearch" },
      }),
    ).toEqual({ ok: true, data: null });

    const dashboard = await loadAdminDashboardData();
    const userSummary = dashboard.users.find((u) => u.id === userId)!;
    expect(userSummary).toMatchObject({
      aiProvider: AiProvider.OPENAI,
      aiKeyState: "set",
      jsearchKeyState: "set",
    });
    expect(JSON.stringify(dashboard)).not.toContain("sk-user-secret");
    expect(JSON.stringify(dashboard)).not.toContain("sk-global-secret");
    expect(dashboard.globalSettings).toMatchObject({
      keyPreference: KeyPreference.GLOBAL_FIRST,
      ai: {
        provider: AiProvider.ANTHROPIC,
        model: "claude-sonnet-5",
        keyState: "set",
      },
      jobSearch: {
        source: "JSEARCH",
        jsearch: { keyState: "set" },
      },
    });
  });

  it("saves global pool caps, per-user shared quota overrides, and aggregates GLOBAL vs USER usage in loadAdminDashboardData", async () => {
    const created = await createUser({
      email: "quota-user@example.com",
      name: "Quota User",
      role: UserRole.USER,
      allowGlobalKeys: true,
    });
    if (!created.ok) throw new Error(created.error);
    const userId = created.data.userId;

    expect(
      await saveGlobalQuotaPolicies({
        globalPoolQuotas: { aiDailyTokens: 200_000, portalDailySearches: 50 },
        defaultUserShareQuotas: { aiDailyTokens: 20_000, portalDailySearches: 5 },
      }),
    ).toEqual({ ok: true, data: null });

    expect(
      await setUserQuotaOverride({
        userId,
        override: { aiDailyTokens: 60_000, portalDailySearches: 12 },
      }),
    ).toEqual({ ok: true, data: null });

    await runUnscoped(async () => {
      await prisma().aiUsage.createMany({
        data: [
          { userId, task: "tailor-resume", provider: "OPENAI", model: "gpt-5", keySource: KeySource.GLOBAL, inputTokens: 4_000, outputTokens: 1_000 },
          { userId, task: "tailor-resume", provider: "OPENAI", model: "gpt-5", keySource: KeySource.USER, inputTokens: 2_000, outputTokens: 500 },
        ],
      });
      await prisma().portalUsage.createMany({
        data: [
          { userId, portal: "JSEARCH", keySource: KeySource.GLOBAL },
          { userId, portal: "JSEARCH", keySource: KeySource.USER },
          { userId, portal: "ADZUNA", keySource: KeySource.USER },
        ],
      });
      await prisma().quotaSnapshot.upsert({
        where: { userId_scope: { userId: "", scope: "portal:JSEARCH" } },
        create: { userId: "", scope: "portal:JSEARCH", remaining: 499, limit: 500, unit: "requests" },
        update: { remaining: 499 },
      });
    });

    const dashboard = await loadAdminDashboardData();
    const userRow = dashboard.users.find((u) => u.id === userId)!;
    expect(userRow.globalQuotaOverride).toMatchObject({ aiDailyTokens: 60_000, portalDailySearches: 12 });
    expect(userRow.usage).toEqual({
      globalTokensDay: 5_000,
      globalTokensMonth: 5_000,
      userTokensMonth: 2_500,
      globalSearchesDay: 1,
      globalSearchesMonth: 1,
      userSearchesMonth: 2,
    });
    expect(dashboard.globalSettings.globalPoolQuotas).toMatchObject({ aiDailyTokens: 200_000, portalDailySearches: 50 });
    expect(dashboard.globalSettings.defaultUserShareQuotas).toMatchObject({ aiDailyTokens: 20_000, portalDailySearches: 5 });
    expect(dashboard.globalSettings.poolUsage).toMatchObject({
      aiTokensDay: 5_000,
      aiTokensMonth: 5_000,
      portalSearchesDay: 1,
      portalSearchesMonth: 1,
      snapshots: [{ scope: "portal:JSEARCH", remaining: 499, limit: 500, unit: "requests", resetsAt: null }],
    });

    // Clearing the override resets globalQuotaOverride to null.
    expect(await setUserQuotaOverride({ userId, override: null })).toEqual({ ok: true, data: null });
    const afterClear = await loadAdminDashboardData();
    expect(afterClear.users.find((u) => u.id === userId)!.globalQuotaOverride).toBeNull();
  });

  it("saves encrypted global SMTP and instance settings without returning secrets to the client", async () => {
    const unconfiguredTest = await testInviteSmtp({ to: "ops@example.com" });
    expect(unconfiguredTest).toEqual({
      ok: false,
      error: "Save an SMTP host and sender address first.",
    });

    const saved = await saveAdminInstanceSettings({
      googleClientId: "12345.apps.googleusercontent.com",
      googleClientSecret: { action: "set", value: "GOCSPX-super-secret" },
      smtpHost: "smtp.fastmail.com",
      smtpPort: 587,
      smtpUser: "invites@example.com",
      smtpPass: { action: "set", value: "smtp-app-password-999" },
      smtpFrom: '"Dossier Team" <invites@example.com>',
      nightlyBackup: false,
      jobRetentionHours: 168,
      updateCheck: false,
      usagePingChoice: "off",
    });

    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.data).toEqual({
      googleClient: {
        id: "12345.apps.googleusercontent.com",
        idState: "set",
        secretState: "set",
      },
      smtp: {
        host: "smtp.fastmail.com",
        port: 587,
        user: "invites@example.com",
        from: '"Dossier Team" <invites@example.com>',
        source: "app",
        passState: "set",
      },
    });
    expect(JSON.stringify(saved.data)).not.toContain("GOCSPX-super-secret");
    expect(JSON.stringify(saved.data)).not.toContain("smtp-app-password-999");

    // Verify encrypted storage at userId = ""
    const rawSmtpRow = await runUnscoped(() =>
      prisma().setting.findUniqueOrThrow({ where: { userId_key: { userId: "", key: "smtpPassEnc" } } }),
    );
    expect(rawSmtpRow.value).toMatch(/^v1\./);
    expect(rawSmtpRow.value).not.toContain("smtp-app-password-999");

    // Keeping secret preserves it; clearing removes it
    const kept = await saveAdminInstanceSettings({
      smtpPass: { action: "keep" },
    });
    expect(kept.ok && kept.data.smtp.passState).toBe("set");

    const cleared = await saveAdminInstanceSettings({
      smtpPass: { action: "clear" },
    });
    expect(cleared.ok && cleared.data.smtp.passState).toBe("none");
  });

  it("batch-loads user health, scoring key states, and custom portal states without N+1 setting queries", async () => {
    const u1 = await createUser({ email: "health1@example.com", role: UserRole.USER, password: "password-123" });
    const u2 = await createUser({ email: "health2@example.com", role: UserRole.USER, password: "password-123" });
    expect(u1.ok && u2.ok).toBe(true);
    if (!u1.ok || !u2.ok) return;

    await setUserApiKeys({
      userId: u1.data.userId,
      scorer: "OPENROUTER",
      openrouterScoringModel: "openai/gpt-4o-mini",
      typesafeKey: { action: "set", value: "jev-key-1" },
      openrouterScoringKey: { action: "set", value: "or-score-key-1" },
    });

    await runWithUserId(u1.data.userId, async () => {
      const profile = await prisma().profile.create({ data: { name: "Health Profile" } });
      await prisma().setting.upsert({
        where: { userId_key: { userId: u1.data.userId, key: "agentEnabled" } },
        create: { key: "agentEnabled", value: "true" },
        update: { value: "true" },
      });
      await prisma().agentSearch.create({
        data: {
          name: "Frontend Remote",
          profileId: profile.id,
          enabled: true,
          query: { query: "frontend", remote: true },
        },
      });
      await prisma().notificationChannel.create({
        data: {
          type: "NTFY",
          name: "My ntfy",
          config: { server: "https://ntfy.sh", topic: "dossier" },
          pausedAt: new Date(),
        },
      });
    });

    await runUnscoped(() =>
      prisma().googleAccount.create({
        data: {
          id: u1.data.userId,
          email: "health1@gmail.com",
          refreshTokenEnc: "",
          syncProblem: "Quota exceeded",
        },
      }),
    );

    const settingFindManySpy = vi.spyOn(prisma().setting, "findMany");
    const dashboard = await loadAdminDashboardData();
    expect(settingFindManySpy).toHaveBeenCalledTimes(1);
    settingFindManySpy.mockRestore();

    const row1 = dashboard.users.find((u) => u.id === u1.data.userId)!;
    expect(row1.scorer).toBe("OPENROUTER");
    expect(row1.openrouterScoringModel).toBe("openai/gpt-4o-mini");
    expect(row1.scoringKeyStates).toEqual({
      JEV: "set",
      DECISIONS: "none",
      OPENROUTER: "set",
    });
    expect(row1.health).toEqual({
      agentEnabled: true,
      enabledAgentSearches: 1,
      pausedChannels: 1,
      google: {
        connected: true,
        email: "health1@gmail.com",
        lastSyncAt: null,
        problem: "Google refused saved access; reconnect required.",
      },
    });
  });

  it("handles session revocation, cross-user job cancel/retry, lockout unlock, manual backups, and multi-portal saves", async () => {
    const created = await createUser({ email: "ops@example.com", role: UserRole.USER, password: "password-123" });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const targetId = created.data.userId;

    // 1. revokeUserSessions increments User.sessionVersion without changing passwordHash
    const beforeUser = await runUnscoped(() => prisma().user.findUniqueOrThrow({ where: { id: targetId } }));
    const rev1 = await revokeUserSessions({ userId: targetId });
    expect(rev1).toEqual({ ok: true, data: { sessionVersion: 1 } });
    const afterUser = await runUnscoped(() => prisma().user.findUniqueOrThrow({ where: { id: targetId } }));
    expect(afterUser.sessionVersion).toBe(1);
    expect(afterUser.passwordHash).toBe(beforeUser.passwordHash);

    // 2. adminCancelJob & adminRetryJob operate across user scopes
    await runWithUserId(targetId, async () => {
      await prisma().job.createMany({
        data: [
          { id: "ops-job-queued", type: "unknown-noop-job", status: JobStatus.QUEUED, input: {} },
          { id: "ops-job-failed", type: "unknown-noop-job", status: JobStatus.FAILED, error: "Boom", input: {} },
        ],
      });
    });

    expect(await adminCancelJob({ jobId: "ops-job-queued" })).toEqual({ ok: true, data: null });
    const afterCancel = await runUnscoped(() => prisma().job.findUniqueOrThrow({ where: { id: "ops-job-queued" } }));
    expect(afterCancel.status).toBe(JobStatus.FAILED);
    expect(afterCancel.error).toBe("Cancelled.");

    expect(await adminRetryJob({ jobId: "ops-job-failed" })).toEqual({ ok: true, data: null });

    // 3. clearLoginThrottle unlocks single IP and all entries
    await runUnscoped(() =>
      prisma().loginThrottle.createMany({
        data: [
          { key: "198.51.100.7", failures: 10, windowStart: new Date(), blockedUntil: new Date(Date.now() + 60_000) },
          { key: "*", failures: 30, windowStart: new Date(), blockedUntil: new Date(Date.now() + 60_000) },
        ],
      }),
    );
    expect(await clearLoginThrottle({ key: "198.51.100.7" })).toEqual({ ok: true, data: { cleared: 1 } });
    expect(await clearLoginThrottle({ all: true })).toEqual({ ok: true, data: { cleared: 1 } });
    expect(await runUnscoped(() => prisma().loginThrottle.count())).toBe(0);

    // 4. Multi-portal saveGlobalKeySettings preserves multiple enabled portals + enforces BA consent, and setUserApiKeys infers provider
    const missingConsent = await saveGlobalKeySettings({
      portals: {
        JSEARCH: { on: true },
        FREEHIRE: { on: true },
        ARBEITSAGENTUR: { on: true, acceptConsent: false },
      },
    });
    expect(missingConsent.ok).toBe(false);

    expect(
      await saveGlobalKeySettings({
        aiTimeoutSeconds: 120,
        openrouterDataCollection: "allow",
        openrouterScoringDataCollection: "allow",
        portals: {
          JSEARCH: { on: true, fields: { host: "rapidapi" } },
          FREEHIRE: { on: true },
          ARBEITSAGENTUR: { on: true, acceptConsent: true },
        },
      }),
    ).toEqual({ ok: true, data: null });

    await setUserApiKeys({
      userId: targetId,
      aiKey: { action: "set", value: "sk-ant-byok-test" },
      aiModel: "claude-sonnet-5",
    });

    const dash = await loadAdminDashboardData();
    const enabledPortalIds = (dash.globalSettings.jobSearch.portals ?? []).filter((p) => p.on).map((p) => p.id);
    expect(enabledPortalIds).toEqual(expect.arrayContaining(["JSEARCH", "FREEHIRE", "ARBEITSAGENTUR"]));
    expect(dash.globalSettings.ai.timeoutSeconds).toBe(120);
    expect(dash.globalSettings.ai.openrouterDataCollection).toBe("allow");
    const targetSummary = dash.users.find((u) => u.id === targetId)!;
    expect(targetSummary.aiProvider).toBe(AiProvider.ANTHROPIC);
    expect(targetSummary.aiModel).toBe("claude-sonnet-5");

    // 5. runBackupNow writes isolated backup archive for user
    try {
      const backupRes = await runBackupNow({ userId: targetId });
      expect(backupRes.ok).toBe(true);
      if (backupRes.ok) {
        expect(backupRes.data.written).toBe(1);
        expect(backupRes.data.files[0].file).toMatch(/^dossier-backup-manual-.*\.json$/);
      }
    } finally {
      await deleteAllBackups(targetId);
    }
  });
});
