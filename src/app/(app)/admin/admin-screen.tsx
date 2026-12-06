"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { PageHeader } from "@/components/page-header";
import { toast, toastResult } from "@/components/toast";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { AiProvider, JobStatus, KeyPreference, UserRole } from "@/generated/prisma/enums";
import {
  AI_TIMEOUT_LIMITS,
  OPENROUTER_DATA_COLLECTION,
  PROVIDER_OPTIONS,
  type OpenRouterDataCollection,
} from "@/lib/ai/provider-options";
import { JOB_SOURCES, JSEARCH_HOSTS, type JobSource } from "@/lib/job-search/search";
import { OPENROUTER_SCORING_MODEL, SCORER_INFO, SCORERS, type Scorer } from "@/lib/scoring/scorers";
import { JOB_RETENTION_OPTIONS } from "@/lib/settings";

import {
  adminCancelJob,
  adminRetryJob,
  checkAdminUpdates,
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
  testGlobalAiConnection,
  testGlobalPortal,
  testGlobalScoringModel,
  testInviteSmtp,
  updateUserAccess,
} from "./actions";
import type {
  AdminGlobalSettingsSummary,
  AdminInstanceSettingsSummary,
  AdminOperationsSummary,
  AdminUserSummary,
} from "./data";

export type AdminTab = "users" | "keys" | "instance" | "ops";

export function adminTabFromParam(raw: string | null | undefined): AdminTab {
  if (raw === "keys" || raw === "instance" || raw === "ops") return raw;
  return "users";
}

const fmtNum = (n: number) => n.toLocaleString("en-US");

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseOptionalCapInput(raw: string): number | null {
  const cleaned = raw.replace(/,/g, "").trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

export type UserKeyPolicy = "BYOK_ONLY" | "USER_FIRST" | "GLOBAL_FIRST";

export function policyOfUser(user: Pick<AdminUserSummary, "allowGlobalKeys" | "keyPreference">): UserKeyPolicy {
  if (!user.allowGlobalKeys) return "BYOK_ONLY";
  return user.keyPreference === KeyPreference.GLOBAL_FIRST ? "GLOBAL_FIRST" : "USER_FIRST";
}

export function flagsForPolicy(policy: UserKeyPolicy): { allowGlobalKeys: boolean; keyPreference: KeyPreference | null } {
  if (policy === "BYOK_ONLY") return { allowGlobalKeys: false, keyPreference: null };
  return {
    allowGlobalKeys: true,
    keyPreference: policy === "GLOBAL_FIRST" ? KeyPreference.GLOBAL_FIRST : KeyPreference.USER_FIRST,
  };
}

const DEFAULT_INSTANCE: AdminInstanceSettingsSummary = {
  smtp: { host: "", port: 587, user: "", from: "", source: "none", passState: "none" },
  googleClient: { id: "", idState: "none", secretState: "none", redirectPath: "/api/google/callback" },
  backups: { nightlyOn: true, retentionDays: 14, dir: "/data/backups", lastNightlyAt: null, problem: null },
  jobRetentionHours: 24,
  updates: { daily: true, available: null, disabled: false, upgradeGuideUrl: "" },
  usagePing: { host: "telemetry.dossier.aien.me", choice: null, source: null, id: null, production: false },
  about: { version: "1.0.0", databaseEngine: "SQLite", databaseSize: null, totalUsers: 0, totalApplications: 0 },
};

const DEFAULT_OPS: AdminOperationsSummary = {
  jobs: [],
  lockouts: [],
  backups: [],
};

type UserFilter = "all" | "ADMIN" | "USER" | "disabled" | "invite";

export function AdminScreen({
  initialUsers,
  initialGlobal,
  initialInstance = DEFAULT_INSTANCE,
  initialOps = DEFAULT_OPS,
  initialTab = "users",
  currentUserId,
}: {
  initialUsers: AdminUserSummary[];
  initialGlobal: AdminGlobalSettingsSummary;
  initialInstance?: AdminInstanceSettingsSummary;
  initialOps?: AdminOperationsSummary;
  initialTab?: AdminTab;
  currentUserId: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);

  const selectTab = (tab: AdminTab) => {
    setActiveTab(tab);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (tab === "users") url.searchParams.delete("tab");
      else url.searchParams.set("tab", tab);
      window.history.replaceState(null, "", url.toString());
    }
  };

  // User search & filter state
  const [userSearch, setUserSearch] = useState("");
  const [userFilter, setUserFilter] = useState<UserFilter>("all");

  // New user form state
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState<UserRole>(UserRole.USER);
  const [newKeyPolicy, setNewKeyPolicy] = useState<UserKeyPolicy>("BYOK_ONLY");
  const [newPassword, setNewPassword] = useState("");
  const [lastInviteUrl, setLastInviteUrl] = useState<string | null>(null);

  // Global key & portal settings state
  const [globalKeyPref, setGlobalKeyPref] = useState<KeyPreference>(initialGlobal.keyPreference);
  const [globalAiProvider, setGlobalAiProvider] = useState<AiProvider>(initialGlobal.ai.provider);
  const [globalAiUrl, setGlobalAiUrl] = useState(initialGlobal.ai.baseUrl);
  const [globalAiModel, setGlobalAiModel] = useState(initialGlobal.ai.model);
  const [globalAiTimeout, setGlobalAiTimeout] = useState(
    initialGlobal.ai.timeoutSeconds != null ? String(initialGlobal.ai.timeoutSeconds) : "",
  );
  const [globalOrDataCollection, setGlobalOrDataCollection] = useState<OpenRouterDataCollection>(
    initialGlobal.ai.openrouterDataCollection ?? "deny",
  );
  const [globalAiKey, setGlobalAiKey] = useState("");
  const [globalAiTestMsg, setGlobalAiTestMsg] = useState<string | null>(null);

  const [globalJobSource, setGlobalJobSource] = useState<(typeof JOB_SOURCES)[number] | "OFF">(initialGlobal.jobSearch.source);
  const [globalJsearchHost, setGlobalJsearchHost] = useState(initialGlobal.jobSearch.jsearch.host);
  const [globalJsearchKey, setGlobalJsearchKey] = useState("");
  const [globalAdzunaAppId, setGlobalAdzunaAppId] = useState(initialGlobal.jobSearch.adzuna.appId);
  const [globalAdzunaKey, setGlobalAdzunaKey] = useState("");
  const [globalBaAccepted, setGlobalBaAccepted] = useState(Boolean(initialGlobal.jobSearch.arbeitsagentur.acceptedAt));

  const initialPortalsList = initialGlobal.jobSearch.portals ?? [];
  const [portalToggles, setPortalToggles] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(initialPortalsList.map((p) => [p.id, p.on])),
  );
  const [portalFieldInputs, setPortalFieldInputs] = useState<Record<string, Record<string, string>>>(() =>
    Object.fromEntries(
      initialPortalsList.map((p) => [
        p.id,
        Object.fromEntries(
          p.fields
            .filter((f): f is Extract<typeof f, { type: "text" | "choice" | "list" }> => f.type !== "secret")
            .map((f) => [f.name, f.value]),
        ),
      ]),
    ),
  );
  const [portalSecretInputs, setPortalSecretInputs] = useState<Record<string, Record<string, string>>>({});
  const [portalTestMsgs, setPortalTestMsgs] = useState<Record<string, string>>({});

  const initialScoring = initialGlobal.scoring ?? {
    scorer: "AI" as Scorer,
    keys: {},
    openrouterModel: OPENROUTER_SCORING_MODEL,
    openrouterDataCollection: "deny" as OpenRouterDataCollection,
  };
  const [globalScorer, setGlobalScorer] = useState<Scorer>(initialScoring.scorer);
  const [globalOpenrouterModel, setGlobalOpenrouterModel] = useState(initialScoring.openrouterModel);
  const [globalOrScoringDataCollection, setGlobalOrScoringDataCollection] = useState<OpenRouterDataCollection>(
    initialScoring.openrouterDataCollection ?? "deny",
  );
  const [globalTypesafeKey, setGlobalTypesafeKey] = useState("");
  const [globalDecisionsKey, setGlobalDecisionsKey] = useState("");
  const [globalOpenrouterScoringKey, setGlobalOpenrouterScoringKey] = useState("");
  const [globalScorerTestMsg, setGlobalScorerTestMsg] = useState<string | null>(null);

  // Per-user editing state
  const [editingKeysFor, setEditingKeysFor] = useState<string | null>(null);
  const [userAiProvider, setUserAiProvider] = useState<AiProvider | "">("");
  const [userAiModel, setUserAiModel] = useState("");
  const [userAiBaseUrl, setUserAiBaseUrl] = useState("");
  const [userOrDataCollection, setUserOrDataCollection] = useState<OpenRouterDataCollection | "">("");
  const [userAiKey, setUserAiKey] = useState("");
  const [userScorer, setUserScorer] = useState<Scorer | "">("");
  const [userOpenrouterScoringModel, setUserOpenrouterScoringModel] = useState("");
  const [userTypesafeKey, setUserTypesafeKey] = useState("");
  const [userDecisionsKey, setUserDecisionsKey] = useState("");
  const [userOpenrouterScoringKey, setUserOpenrouterScoringKey] = useState("");
  const [userJsearchKey, setUserJsearchKey] = useState("");
  const [userAdzunaAppId, setUserAdzunaAppId] = useState("");
  const [userAdzunaKey, setUserAdzunaKey] = useState("");
  const [userCustomPortalFields, setUserCustomPortalFields] = useState<Record<string, Record<string, string>>>({});
  const [userCustomPortalSecrets, setUserCustomPortalSecrets] = useState<Record<string, Record<string, string>>>({});

  const [editingAccountFor, setEditingAccountFor] = useState<string | null>(null);
  const [editEmail, setEditEmail] = useState("");
  const [editName, setEditName] = useState("");
  const [editPassword, setEditPassword] = useState("");
  const [deletingUser, setDeletingUser] = useState<AdminUserSummary | null>(null);

  // Global pool & default per-user shared quota state
  const [poolAiDaily, setPoolAiDaily] = useState(
    initialGlobal.globalPoolQuotas?.aiDailyTokens != null ? String(initialGlobal.globalPoolQuotas.aiDailyTokens) : "",
  );
  const [poolAiMonthly, setPoolAiMonthly] = useState(
    initialGlobal.globalPoolQuotas?.aiMonthlyTokens != null ? String(initialGlobal.globalPoolQuotas.aiMonthlyTokens) : "",
  );
  const [poolScoreDaily, setPoolScoreDaily] = useState(
    initialGlobal.globalPoolQuotas?.scoringDailyCalls != null ? String(initialGlobal.globalPoolQuotas.scoringDailyCalls) : "",
  );
  const [poolPortalDaily, setPoolPortalDaily] = useState(
    initialGlobal.globalPoolQuotas?.portalDailySearches != null ? String(initialGlobal.globalPoolQuotas.portalDailySearches) : "",
  );
  const [poolPortalMonthly, setPoolPortalMonthly] = useState(
    initialGlobal.globalPoolQuotas?.portalMonthlySearches != null ? String(initialGlobal.globalPoolQuotas.portalMonthlySearches) : "",
  );

  const [shareAiDaily, setShareAiDaily] = useState(
    initialGlobal.defaultUserShareQuotas?.aiDailyTokens != null ? String(initialGlobal.defaultUserShareQuotas.aiDailyTokens) : "",
  );
  const [shareAiMonthly, setShareAiMonthly] = useState(
    initialGlobal.defaultUserShareQuotas?.aiMonthlyTokens != null ? String(initialGlobal.defaultUserShareQuotas.aiMonthlyTokens) : "",
  );
  const [shareScoreDaily, setShareScoreDaily] = useState(
    initialGlobal.defaultUserShareQuotas?.scoringDailyCalls != null ? String(initialGlobal.defaultUserShareQuotas.scoringDailyCalls) : "",
  );
  const [sharePortalDaily, setSharePortalDaily] = useState(
    initialGlobal.defaultUserShareQuotas?.portalDailySearches != null ? String(initialGlobal.defaultUserShareQuotas.portalDailySearches) : "",
  );
  const [sharePortalMonthly, setSharePortalMonthly] = useState(
    initialGlobal.defaultUserShareQuotas?.portalMonthlySearches != null ? String(initialGlobal.defaultUserShareQuotas.portalMonthlySearches) : "",
  );

  // Per-user shared quota override state
  const [editingQuotaFor, setEditingQuotaFor] = useState<string | null>(null);
  const [overrideAiDaily, setOverrideAiDaily] = useState("");
  const [overrideAiMonthly, setOverrideAiMonthly] = useState("");
  const [overridePortalDaily, setOverridePortalDaily] = useState("");
  const [overridePortalMonthly, setOverridePortalMonthly] = useState("");

  // Instance Settings tab state
  const [smtpHost, setSmtpHost] = useState(initialInstance.smtp.host);
  const [smtpPort, setSmtpPort] = useState(String(initialInstance.smtp.port || 587));
  const [smtpUser, setSmtpUser] = useState(initialInstance.smtp.user);
  const [smtpPass, setSmtpPass] = useState("");
  const [smtpFrom, setSmtpFrom] = useState(initialInstance.smtp.from);
  const [smtpTestRecipient, setSmtpTestRecipient] = useState("");
  const [googleClientId, setGoogleClientId] = useState(initialInstance.googleClient.id);
  const [googleClientSecret, setGoogleClientSecret] = useState("");
  const [nightlyBackup, setNightlyBackup] = useState(initialInstance.backups.nightlyOn);
  const [jobRetentionHours, setJobRetentionHours] = useState(initialInstance.jobRetentionHours);
  const [updateCheckDaily, setUpdateCheckDaily] = useState(initialInstance.updates.daily);
  const [usagePingOn, setUsagePingOn] = useState(initialInstance.usagePing.choice === "on");
  const [updateStatusMsg, setUpdateStatusMsg] = useState<string | null>(null);

  // Operations tab state
  const [backupTargetUserId, setBackupTargetUserId] = useState<string>("all");

  const filteredUsers = initialUsers.filter((u) => {
    if (userFilter === "ADMIN" && u.role !== UserRole.ADMIN) return false;
    if (userFilter === "USER" && u.role !== UserRole.USER) return false;
    if (userFilter === "disabled" && !u.disabled) return false;
    if (userFilter === "invite" && !u.invitePending) return false;
    const q = userSearch.trim().toLowerCase();
    if (!q) return true;
    return u.email.toLowerCase().includes(q) || u.name.toLowerCase().includes(q);
  });

  const activeJobsCount = initialOps.jobs.filter(
    (j) => j.status === JobStatus.QUEUED || j.status === JobStatus.RUNNING,
  ).length;
  const activeLockoutsCount = initialOps.lockouts.filter((l) => l.active).length;

  const openUserKeysDrawer = (user: AdminUserSummary) => {
    if (editingKeysFor === user.id) {
      setEditingKeysFor(null);
      return;
    }
    setEditingKeysFor(user.id);
    setUserAiProvider(user.aiProvider ?? "");
    setUserAiModel(user.aiModel ?? "");
    setUserAiBaseUrl(user.aiBaseUrl ?? "");
    setUserOrDataCollection(user.openrouterDataCollection ?? "");
    setUserAiKey("");
    setUserScorer(user.scorer ?? "");
    setUserOpenrouterScoringModel(user.openrouterScoringModel ?? "");
    setUserTypesafeKey("");
    setUserDecisionsKey("");
    setUserOpenrouterScoringKey("");
    setUserJsearchKey("");
    setUserAdzunaAppId(user.adzunaAppId);
    setUserAdzunaKey("");
    setUserCustomPortalFields(
      Object.fromEntries(
        (user.customPortals ?? []).map((cp) => [
          cp.id,
          Object.fromEntries(cp.textFields.map((tf) => [tf.name, tf.value])),
        ]),
      ),
    );
    setUserCustomPortalSecrets({});
  };

  const handleCreateUser = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const res = toastResult(
        await createUser({
          email: newEmail,
          name: newName || undefined,
          role: newRole,
          ...flagsForPolicy(newKeyPolicy),
          password: newPassword.trim() ? newPassword : undefined,
        }),
      );
      if (!res.ok) return;
      setNewEmail("");
      setNewName("");
      setNewPassword("");
      if (res.data.invitePath) {
        const fullUrl = typeof window !== "undefined" ? `${window.location.origin}${res.data.invitePath}` : res.data.invitePath;
        setLastInviteUrl(fullUrl);
        if (res.data.emailSent) {
          toast("User created and invitation email sent.");
        } else if (res.data.emailError) {
          toast(`User created, but email failed (${res.data.emailError}). Share the link below.`);
        } else {
          toast("User created. Share the one-time invite link below.");
        }
      } else {
        setLastInviteUrl(null);
        toast("User created.");
      }
      router.refresh();
    });
  };

  const handleSaveGlobal = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const parsedTimeout = globalAiTimeout.trim() ? Number(globalAiTimeout.trim()) : null;
      const portalsPayload =
        initialPortalsList.length > 0
          ? Object.fromEntries(
              initialPortalsList.map((p) => [
                p.id,
                {
                  on: portalToggles[p.id] ?? p.on,
                  fields: portalFieldInputs[p.id] ?? {},
                  ...(p.id === "ARBEITSAGENTUR" ? { acceptConsent: globalBaAccepted } : {}),
                },
              ]),
            )
          : undefined;
      const portalKeysPayload = Object.fromEntries(
        Object.entries(portalSecretInputs)
          .map(([pid, map]) => [
            pid,
            Object.fromEntries(
              Object.entries(map)
                .filter(([, val]) => val.trim().length > 0)
                .map(([fname, val]) => [fname, { action: "set" as const, value: val.trim() }]),
            ),
          ])
          .filter(([, map]) => Object.keys(map).length > 0),
      );

      const res = toastResult(
        await saveGlobalKeySettings({
          keyPreference: globalKeyPref,
          aiProvider: globalAiProvider,
          aiBaseUrl: globalAiUrl,
          aiModel: globalAiModel,
          aiTimeoutSeconds: Number.isInteger(parsedTimeout) ? parsedTimeout : null,
          openrouterDataCollection: globalOrDataCollection,
          ...(globalAiKey.trim() ? { aiKey: { action: "set", value: globalAiKey } } : {}),
          ...(portalsPayload ? { portals: portalsPayload } : { jobSource: globalJobSource }),
          jsearchHost: globalJsearchHost,
          ...(globalJsearchKey.trim() ? { jsearchKey: { action: "set", value: globalJsearchKey } } : {}),
          adzunaAppId: globalAdzunaAppId,
          ...(globalAdzunaKey.trim() ? { adzunaKey: { action: "set", value: globalAdzunaKey } } : {}),
          arbeitsagenturAccepted: globalBaAccepted,
          ...(Object.keys(portalKeysPayload).length > 0 ? { portalKeys: portalKeysPayload } : {}),
          scorer: globalScorer,
          openrouterScoringModel: globalOpenrouterModel,
          openrouterScoringDataCollection: globalOrScoringDataCollection,
          ...(globalTypesafeKey.trim() ? { typesafeKey: { action: "set", value: globalTypesafeKey } } : {}),
          ...(globalDecisionsKey.trim() ? { decisionsKey: { action: "set", value: globalDecisionsKey } } : {}),
          ...(globalOpenrouterScoringKey.trim() ? { openrouterScoringKey: { action: "set", value: globalOpenrouterScoringKey } } : {}),
        }),
      );
      if (!res.ok) return;
      setGlobalAiKey("");
      setGlobalJsearchKey("");
      setGlobalAdzunaKey("");
      setGlobalTypesafeKey("");
      setGlobalDecisionsKey("");
      setGlobalOpenrouterScoringKey("");
      setPortalSecretInputs({});
      toast("Global key & portal settings saved.");
      router.refresh();
    });
  };

  const handleTestGlobalAi = () => {
    setGlobalAiTestMsg("Testing…");
    startTransition(async () => {
      const res = await testGlobalAiConnection({});
      if (!res.ok) {
        setGlobalAiTestMsg(res.error);
        return;
      }
      setGlobalAiTestMsg(
        res.data.connected
          ? `Connected (${res.data.model} · ${res.data.seconds}s)`
          : res.data.message,
      );
    });
  };

  const handleTestGlobalScorer = () => {
    setGlobalScorerTestMsg("Testing…");
    startTransition(async () => {
      const res = await testGlobalScoringModel({ scorer: globalScorer });
      if (!res.ok) {
        setGlobalScorerTestMsg(res.error);
        return;
      }
      setGlobalScorerTestMsg(
        res.data.connected
          ? `Connected (${res.data.model} · ${res.data.seconds}s)`
          : res.data.message,
      );
    });
  };

  const handleTestGlobalPortal = (portal: string) => {
    setPortalTestMsgs((prev) => ({ ...prev, [portal]: "Testing…" }));
    startTransition(async () => {
      const res = await testGlobalPortal({ portal: portal as JobSource });
      if (!res.ok) {
        setPortalTestMsgs((prev) => ({ ...prev, [portal]: res.error }));
        return;
      }
      setPortalTestMsgs((prev) => ({
        ...prev,
        [portal]: res.data.connected ? `Connected (${res.data.seconds}s)` : res.data.message,
      }));
    });
  };

  const handleToggleUserFlag = (_userId: string, changes: Parameters<typeof updateUserAccess>[0]) => {
    startTransition(async () => {
      const res = toastResult(await updateUserAccess(changes));
      if (res.ok) router.refresh();
    });
  };

  const handleForceSignOut = (user: AdminUserSummary) => {
    startTransition(async () => {
      const res = toastResult(await revokeUserSessions({ userId: user.id }));
      if (!res.ok) return;
      toast(`Signed out active sessions for ${user.email}.`);
      router.refresh();
    });
  };

  const handleResetInvite = (userId: string) => {
    startTransition(async () => {
      const res = toastResult(await resetUserCredentials({ userId }));
      if (!res.ok) return;
      if (res.data.invitePath) {
        const fullUrl = typeof window !== "undefined" ? `${window.location.origin}${res.data.invitePath}` : res.data.invitePath;
        setLastInviteUrl(fullUrl);
        if (res.data.emailSent) {
          toast("Invitation email sent (backup link also shown above).");
        } else if (res.data.emailError) {
          toast(`Invite link generated, but email failed: ${res.data.emailError}`);
        } else {
          toast("New one-time invite link generated.");
        }
      }
      router.refresh();
    });
  };

  const handleRevokeInvite = (userId: string) => {
    startTransition(async () => {
      const res = toastResult(await resetUserCredentials({ userId, revokeInvite: true }));
      if (!res.ok) return;
      toast("Pending invite revoked.");
      router.refresh();
    });
  };

  const handleSaveUserProfile = (userId: string) => {
    startTransition(async () => {
      const res = toastResult(
        await updateUserAccess({
          userId,
          email: editEmail,
          name: editName,
        }),
      );
      if (!res.ok) return;
      toast("User profile updated.");
      router.refresh();
    });
  };

  const handleSetUserPassword = (userId: string) => {
    if (!editPassword.trim()) return;
    startTransition(async () => {
      const res = toastResult(
        await resetUserCredentials({
          userId,
          password: editPassword,
        }),
      );
      if (!res.ok) return;
      setEditPassword("");
      toast("User password updated.");
      router.refresh();
    });
  };

  const handleClearGlobalKey = (
    which: "ai" | "jsearch" | "adzuna" | "typesafe" | "decisions" | "openrouterScoring",
    customPortal?: { portalId: string; fieldName: string },
  ) => {
    startTransition(async () => {
      const res = toastResult(
        await saveGlobalKeySettings(
          customPortal
            ? { portalKeys: { [customPortal.portalId]: { [customPortal.fieldName]: { action: "clear" } } } }
            : {
                ...(which === "ai" ? { aiKey: { action: "clear" } } : {}),
                ...(which === "jsearch" ? { jsearchKey: { action: "clear" } } : {}),
                ...(which === "adzuna" ? { adzunaKey: { action: "clear" }, adzunaAppId: "" } : {}),
                ...(which === "typesafe" ? { typesafeKey: { action: "clear" } } : {}),
                ...(which === "decisions" ? { decisionsKey: { action: "clear" } } : {}),
                ...(which === "openrouterScoring" ? { openrouterScoringKey: { action: "clear" } } : {}),
              },
        ),
      );
      if (res.ok) {
        if (which === "adzuna" && !customPortal) setGlobalAdzunaAppId("");
        toast("Cleared global key.");
        router.refresh();
      }
    });
  };

  const handleSaveUserKeys = (userId: string) => {
    startTransition(async () => {
      const portalKeysPayload = Object.fromEntries(
        Object.entries(userCustomPortalSecrets)
          .map(([pid, map]) => [
            pid,
            Object.fromEntries(
              Object.entries(map)
                .filter(([, val]) => val.trim().length > 0)
                .map(([fname, val]) => [fname, { action: "set" as const, value: val.trim() }]),
            ),
          ])
          .filter(([, map]) => Object.keys(map).length > 0),
      );

      const res = toastResult(
        await setUserApiKeys({
          userId,
          aiProvider: userAiProvider === "" ? null : userAiProvider,
          aiModel: userAiModel,
          aiBaseUrl: userAiBaseUrl,
          openrouterDataCollection: userOrDataCollection === "" ? null : userOrDataCollection,
          ...(userAiKey.trim() ? { aiKey: { action: "set", value: userAiKey } } : {}),
          scorer: userScorer === "" ? null : userScorer,
          openrouterScoringModel: userOpenrouterScoringModel,
          ...(userTypesafeKey.trim() ? { typesafeKey: { action: "set", value: userTypesafeKey } } : {}),
          ...(userDecisionsKey.trim() ? { decisionsKey: { action: "set", value: userDecisionsKey } } : {}),
          ...(userOpenrouterScoringKey.trim()
            ? { openrouterScoringKey: { action: "set", value: userOpenrouterScoringKey } }
            : {}),
          ...(userJsearchKey.trim() ? { jsearchKey: { action: "set", value: userJsearchKey } } : {}),
          adzunaAppId: userAdzunaAppId,
          ...(userAdzunaKey.trim() ? { adzunaKey: { action: "set", value: userAdzunaKey } } : {}),
          ...(Object.keys(userCustomPortalFields).length > 0 ? { portalFields: userCustomPortalFields } : {}),
          ...(Object.keys(portalKeysPayload).length > 0 ? { portalKeys: portalKeysPayload } : {}),
        }),
      );
      if (!res.ok) return;
      setUserAiKey("");
      setUserTypesafeKey("");
      setUserDecisionsKey("");
      setUserOpenrouterScoringKey("");
      setUserJsearchKey("");
      setUserAdzunaKey("");
      setUserCustomPortalSecrets({});
      setEditingKeysFor(null);
      toast("User API keys updated.");
      router.refresh();
    });
  };

  const handleClearUserKey = (
    userId: string,
    which: "ai" | "jsearch" | "adzuna" | "typesafe" | "decisions" | "openrouterScoring",
    customPortal?: { portalId: string; fieldName: string },
  ) => {
    startTransition(async () => {
      const res = toastResult(
        await setUserApiKeys(
          customPortal
            ? { userId, portalKeys: { [customPortal.portalId]: { [customPortal.fieldName]: { action: "clear" } } } }
            : {
                userId,
                ...(which === "ai" ? { aiKey: { action: "clear" } } : {}),
                ...(which === "jsearch" ? { jsearchKey: { action: "clear" } } : {}),
                ...(which === "adzuna" ? { adzunaKey: { action: "clear" }, adzunaAppId: "" } : {}),
                ...(which === "typesafe" ? { typesafeKey: { action: "clear" } } : {}),
                ...(which === "decisions" ? { decisionsKey: { action: "clear" } } : {}),
                ...(which === "openrouterScoring" ? { openrouterScoringKey: { action: "clear" } } : {}),
              },
        ),
      );
      if (res.ok) {
        toast("Cleared key.");
        router.refresh();
      }
    });
  };

  const handleConfirmDelete = () => {
    if (!deletingUser) return;
    const targetId = deletingUser.id;
    setDeletingUser(null);
    startTransition(async () => {
      const res = toastResult(await deleteUser({ userId: targetId }));
      if (res.ok) {
        toast("User deleted.");
        router.refresh();
      }
    });
  };

  const handleSaveGlobalQuotas = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const res = toastResult(
        await saveGlobalQuotaPolicies({
          globalPoolQuotas: {
            aiDailyTokens: parseOptionalCapInput(poolAiDaily),
            aiMonthlyTokens: parseOptionalCapInput(poolAiMonthly),
            scoringDailyCalls: parseOptionalCapInput(poolScoreDaily),
            portalDailySearches: parseOptionalCapInput(poolPortalDaily),
            portalMonthlySearches: parseOptionalCapInput(poolPortalMonthly),
          },
          defaultUserShareQuotas: {
            aiDailyTokens: parseOptionalCapInput(shareAiDaily),
            aiMonthlyTokens: parseOptionalCapInput(shareAiMonthly),
            scoringDailyCalls: parseOptionalCapInput(shareScoreDaily),
            portalDailySearches: parseOptionalCapInput(sharePortalDaily),
            portalMonthlySearches: parseOptionalCapInput(sharePortalMonthly),
          },
        }),
      );
      if (res.ok) {
        toast("Saved global pool & shared quota policies.");
        router.refresh();
      }
    });
  };

  const handleSaveUserQuotaOverride = (userId: string) => {
    startTransition(async () => {
      const res = toastResult(
        await setUserQuotaOverride({
          userId,
          override: {
            aiDailyTokens: parseOptionalCapInput(overrideAiDaily),
            aiMonthlyTokens: parseOptionalCapInput(overrideAiMonthly),
            portalDailySearches: parseOptionalCapInput(overridePortalDaily),
            portalMonthlySearches: parseOptionalCapInput(overridePortalMonthly),
          },
        }),
      );
      if (res.ok) {
        setEditingQuotaFor(null);
        toast("Saved user shared-key quota override.");
        router.refresh();
      }
    });
  };

  const handleClearUserQuotaOverride = (userId: string) => {
    startTransition(async () => {
      const res = toastResult(await setUserQuotaOverride({ userId, override: null }));
      if (res.ok) {
        setEditingQuotaFor(null);
        toast("Cleared user quota override.");
        router.refresh();
      }
    });
  };

  const handleSaveInstanceSettings = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const parsedPort = smtpPort.trim() ? Number(smtpPort.trim()) : null;
      const res = toastResult(
        await saveAdminInstanceSettings({
          smtpHost,
          smtpPort: Number.isInteger(parsedPort) ? parsedPort : null,
          smtpUser,
          smtpPass: smtpPass.trim() ? { action: "set", value: smtpPass } : { action: "keep" },
          smtpFrom,
          googleClientId,
          googleClientSecret: googleClientSecret.trim()
            ? { action: "set", value: googleClientSecret }
            : { action: "keep" },
          nightlyBackup,
          jobRetentionHours,
          updateCheck: updateCheckDaily,
          ...(initialInstance.usagePing.source !== "env" && initialInstance.usagePing.production
            ? { usagePingChoice: usagePingOn ? "on" : "off" }
            : {}),
        }),
      );
      if (!res.ok) return;
      setSmtpPass("");
      setGoogleClientSecret("");
      toast("Instance settings saved.");
      router.refresh();
    });
  };

  const handleClearInstanceSecret = (which: "smtp" | "google") => {
    startTransition(async () => {
      const res = toastResult(
        await saveAdminInstanceSettings(
          which === "smtp"
            ? { smtpPass: { action: "clear" } }
            : { googleClientSecret: { action: "clear" } },
        ),
      );
      if (res.ok) {
        toast(which === "smtp" ? "Cleared SMTP password." : "Cleared Google client secret.");
        router.refresh();
      }
    });
  };

  const handleTestSmtp = () => {
    if (!smtpTestRecipient.trim()) return;
    startTransition(async () => {
      const res = toastResult(await testInviteSmtp({ to: smtpTestRecipient }));
      if (res.ok) toast(`Test email sent to ${res.data.to}.`);
    });
  };

  const handleCheckUpdates = () => {
    setUpdateStatusMsg("Checking…");
    startTransition(async () => {
      const res = await checkAdminUpdates({});
      if (!res.ok) {
        setUpdateStatusMsg(res.error);
        return;
      }
      if (res.data.status === "newer" && "version" in res.data) {
        setUpdateStatusMsg(`Update available: ${res.data.version}`);
      } else if (res.data.status === "latest") {
        setUpdateStatusMsg("Up to date.");
      } else {
        setUpdateStatusMsg("Couldn't check releases right now.");
      }
    });
  };

  const handleCancelJob = (jobId: string) => {
    startTransition(async () => {
      const res = toastResult(await adminCancelJob({ jobId }));
      if (res.ok) {
        toast("Job cancelled.");
        router.refresh();
      }
    });
  };

  const handleRetryJob = (jobId: string) => {
    startTransition(async () => {
      const res = toastResult(await adminRetryJob({ jobId }));
      if (res.ok) {
        toast("Job queued for retry.");
        router.refresh();
      }
    });
  };

  const handleUnlockThrottle = (opts: { key?: string; all?: boolean }) => {
    startTransition(async () => {
      const res = toastResult(await clearLoginThrottle(opts));
      if (res.ok) {
        toast(opts.all ? "Cleared all login lockouts." : `Unlocked ${opts.key}.`);
        router.refresh();
      }
    });
  };

  const handleRunBackupNow = () => {
    startTransition(async () => {
      const res = toastResult(
        await runBackupNow(backupTargetUserId === "all" ? {} : { userId: backupTargetUserId }),
      );
      if (res.ok) {
        toast(`Wrote ${res.data.written} backup${res.data.written === 1 ? "" : "s"}.`);
        router.refresh();
      }
    });
  };

  const tabs: { id: AdminTab; label: string; badge?: number }[] = [
    { id: "users", label: "Users", badge: initialUsers.length },
    { id: "keys", label: "Keys & Portals" },
    { id: "instance", label: "Instance Settings" },
    { id: "ops", label: "Operations & Security", badge: activeJobsCount + activeLockoutsCount || undefined },
  ];

  return (
    <>
      <PageHeader
        title="Administration"
        description="Manage users, shared global & BYOK keys, instance configuration, background jobs, lockouts, and backups."
      />

      <div className="flex max-w-[980px] flex-col gap-6 px-10 pb-20">
        <div
          role="tablist"
          aria-label="Administration sections"
          className="flex flex-wrap gap-1 border-b border-line pb-2"
        >
          {tabs.map((t) => {
            const selected = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => selectTab(t.id)}
                className={`inline-flex items-center gap-2 rounded-control px-3.5 py-1.5 text-control font-medium transition-colors ${
                  selected ? "bg-selected text-ink" : "text-muted hover:bg-hover hover:text-ink"
                }`}
              >
                <span>{t.label}</span>
                {t.badge !== undefined && (
                  <span className="rounded-full border border-line px-1.5 py-0.2 text-[11px] font-mono">
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {lastInviteUrl && (
          <Card className="flex flex-col gap-2 border-primary bg-selected">
            <h2 className="text-sm font-semibold">One-time invite link ready</h2>
            <p className="text-meta text-muted">Share this link with the user so they can set their password and sign in:</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="rounded-control border border-line-field bg-input px-3 py-1.5 font-mono text-xs [overflow-wrap:anywhere]">
                {lastInviteUrl}
              </code>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(lastInviteUrl);
                  toast("Copied invite link.");
                }}
              >
                Copy link
              </Button>
            </div>
          </Card>
        )}

        {/* ─── TAB 1: USERS ────────────────────────────────────────────────── */}
        {activeTab === "users" && (
          <div className="flex flex-col gap-8">
            <section aria-labelledby="create-user-heading" className="flex flex-col gap-3">
              <h2 id="create-user-heading" className="font-serif text-section">
                Invite or create user
              </h2>
              <Card>
                <form onSubmit={handleCreateUser} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Input
                    label="Email or username"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="alex@example.com"
                  />
                  <Input
                    label="Display name"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Alex Rivera"
                  />
                  <Select
                    label="Role"
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as UserRole)}
                  >
                    <option value={UserRole.USER}>User</option>
                    <option value={UserRole.ADMIN}>Administrator</option>
                  </Select>
                  <Input
                    label="Initial password (leave empty for one-time invite link)"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Leave blank to generate invite link"
                  />
                  <div className="sm:col-span-2">
                    <Select
                      label="Key policy"
                      value={newKeyPolicy}
                      onChange={(e) => setNewKeyPolicy(e.target.value as UserKeyPolicy)}
                    >
                      <option value="BYOK_ONLY">User key only (BYOK required)</option>
                      <option value="USER_FIRST">User key first (fallback to global)</option>
                      <option value="GLOBAL_FIRST">Global key first (fallback to user)</option>
                    </Select>
                  </div>
                  <div className="sm:col-span-2">
                    <Button type="submit" disabled={pending}>
                      {newPassword.trim() ? "Create user" : "Create user & generate invite link"}
                    </Button>
                  </div>
                </form>
              </Card>
            </section>

            <section aria-labelledby="users-heading" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 id="users-heading" className="font-serif text-section">
                  Users ({filteredUsers.length})
                </h2>
                <div className="flex flex-wrap items-end gap-3">
                  <Input
                    label="Search users"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Filter by name or email…"
                  />
                  <Select
                    label="Filter users"
                    value={userFilter}
                    onChange={(e) => setUserFilter(e.target.value as UserFilter)}
                  >
                    <option value="all">All users</option>
                    <option value="ADMIN">Administrators</option>
                    <option value="USER">Standard users</option>
                    <option value="disabled">Disabled accounts</option>
                    <option value="invite">Pending invitations</option>
                  </Select>
                </div>
              </div>

              <div className="flex flex-col gap-3">
                {filteredUsers.map((user) => (
                  <Card key={user.id} className="flex flex-col gap-4">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-ink">{user.name}</span>
                          <span className="font-mono text-xs text-muted">({user.email})</span>
                          <span className="rounded-full border border-line px-2 py-0.5 text-[11px] font-medium text-muted">
                            {user.role}
                          </span>
                          {user.disabled && (
                            <span className="rounded-full bg-danger-surface px-2 py-0.5 text-[11px] font-medium text-error">
                              Disabled
                            </span>
                          )}
                          {user.invitePending && (
                            <span className="rounded-full bg-selected px-2 py-0.5 text-[11px] font-medium text-ink">
                              Invite pending
                            </span>
                          )}
                          {!user.hasPassword && !user.invitePending && (
                            <span className="rounded-full border border-line px-2 py-0.5 text-[11px] font-medium text-muted">
                              No password set
                            </span>
                          )}
                        </div>
                        <p className="text-meta text-muted">
                          Applications: <span className="font-medium">{user.applicationCount}</span> · Last sign-in:{" "}
                          <span className="font-medium">{user.lastSignInAt ? user.lastSignInAt.slice(0, 10) : "Never"}</span> · Created:{" "}
                          <span className="font-medium">{user.createdAt.slice(0, 10)}</span>
                        </p>
                        <p className="text-meta text-muted">
                          BYOK status: AI key <span className="font-medium">{user.aiKeyState}</span>
                          {user.aiProvider ? ` (${user.aiProvider}${user.aiModel ? ` · ${user.aiModel}` : ""})` : ""} · JSearch key{" "}
                          <span className="font-medium">{user.jsearchKeyState}</span> · Adzuna key{" "}
                          <span className="font-medium">{user.adzunaKeyState}</span>
                          {user.scoringKeyStates &&
                            (user.scoringKeyStates.JEV !== "none" ||
                              user.scoringKeyStates.DECISIONS !== "none" ||
                              user.scoringKeyStates.OPENROUTER !== "none") && (
                              <>
                                {" "}
                                · Scoring keys:{" "}
                                <span className="font-medium">
                                  {[
                                    user.scoringKeyStates.JEV !== "none" ? `JEV ${user.scoringKeyStates.JEV}` : null,
                                    user.scoringKeyStates.DECISIONS !== "none" ? `Decisions ${user.scoringKeyStates.DECISIONS}` : null,
                                    user.scoringKeyStates.OPENROUTER !== "none" ? `OpenRouter ${user.scoringKeyStates.OPENROUTER}` : null,
                                  ]
                                    .filter(Boolean)
                                    .join(", ")}
                                </span>
                              </>
                            )}
                        </p>
                        {user.health && (
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                            <span className="rounded-full border border-line px-2 py-0.5">
                              Agent: {user.health.agentEnabled ? `On (${user.health.enabledAgentSearches} searches)` : "Off"}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 ${
                                user.health.google.problem ? "border-error/40 bg-danger-surface text-error" : "border-line"
                              }`}
                            >
                              {user.health.google.connected
                                ? user.health.google.problem
                                  ? `Google issue: ${user.health.google.email}`
                                  : `Google: ${user.health.google.email}`
                                : "Google: Disconnected"}
                            </span>
                            {user.health.pausedChannels > 0 && (
                              <span className="rounded-full bg-danger-surface px-2 py-0.5 font-medium text-error">
                                {user.health.pausedChannels} paused channel{user.health.pausedChannels === 1 ? "" : "s"}
                              </span>
                            )}
                          </div>
                        )}
                        {user.usage && (
                          <p className="text-meta text-muted">
                            This month — Shared global: <span className="font-medium text-ink">{fmtNum(user.usage.globalTokensMonth)}</span> tokens ·{" "}
                            <span className="font-medium text-ink">{fmtNum(user.usage.globalSearchesMonth)}</span> searches | Personal BYOK:{" "}
                            <span className="font-medium text-ink">{fmtNum(user.usage.userTokensMonth)}</span> tokens ·{" "}
                            <span className="font-medium text-ink">{fmtNum(user.usage.userSearchesMonth)}</span> searches
                            {user.globalQuotaOverride && (
                              <span className="ml-2 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-ink">
                                Custom quota override
                              </span>
                            )}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            if (editingQuotaFor === user.id) {
                              setEditingQuotaFor(null);
                            } else {
                              setEditingQuotaFor(user.id);
                              setOverrideAiDaily(
                                user.globalQuotaOverride?.aiDailyTokens != null ? String(user.globalQuotaOverride.aiDailyTokens) : "",
                              );
                              setOverrideAiMonthly(
                                user.globalQuotaOverride?.aiMonthlyTokens != null ? String(user.globalQuotaOverride.aiMonthlyTokens) : "",
                              );
                              setOverridePortalDaily(
                                user.globalQuotaOverride?.portalDailySearches != null
                                  ? String(user.globalQuotaOverride.portalDailySearches)
                                  : "",
                              );
                              setOverridePortalMonthly(
                                user.globalQuotaOverride?.portalMonthlySearches != null
                                  ? String(user.globalQuotaOverride.portalMonthlySearches)
                                  : "",
                              );
                            }
                          }}
                        >
                          {editingQuotaFor === user.id ? "Close quota" : "Quota override"}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            if (editingAccountFor === user.id) {
                              setEditingAccountFor(null);
                            } else {
                              setEditingAccountFor(user.id);
                              setEditEmail(user.email);
                              setEditName(user.name);
                              setEditPassword("");
                            }
                          }}
                        >
                          {editingAccountFor === user.id ? "Close account" : "Edit account"}
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => openUserKeysDrawer(user)}>
                          {editingKeysFor === user.id ? "Close keys" : "Manage BYOK keys"}
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => handleResetInvite(user.id)}>
                          New invite link
                        </Button>
                        {user.invitePending && (
                          <Button variant="secondary" size="sm" onClick={() => handleRevokeInvite(user.id)}>
                            Revoke invite
                          </Button>
                        )}
                        <Button variant="secondary" size="sm" onClick={() => handleForceSignOut(user)}>
                          Force sign-out
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleToggleUserFlag(user.id, { userId: user.id, disabled: !user.disabled })}
                        >
                          {user.disabled ? "Enable" : "Disable"}
                        </Button>
                        {user.id !== currentUserId && (
                          <Button variant="danger-outline" size="sm" onClick={() => setDeletingUser(user)}>
                            Delete
                          </Button>
                        )}
                      </div>
                    </div>

                    {editingAccountFor === user.id && (
                      <div className="flex flex-col gap-4 rounded-control border border-line bg-paper p-4">
                        <div className="flex flex-col gap-3">
                          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                            Profile & identifier for {user.email}
                          </h3>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <Input
                              label="User email or username"
                              value={editEmail}
                              onChange={(e) => setEditEmail(e.target.value)}
                            />
                            <Input
                              label="User display name"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                            />
                          </div>
                          <div>
                            <Button size="sm" onClick={() => handleSaveUserProfile(user.id)} disabled={pending}>
                              Save profile
                            </Button>
                          </div>
                        </div>
                        <div className="flex flex-col gap-3 border-t border-line pt-3">
                          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                            Direct password reset
                          </h3>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <Input
                              label="New password for user"
                              type="password"
                              autoComplete="new-password"
                              value={editPassword}
                              onChange={(e) => setEditPassword(e.target.value)}
                              placeholder="At least 8 characters"
                            />
                          </div>
                          <div>
                            <Button
                              size="sm"
                              onClick={() => handleSetUserPassword(user.id)}
                              disabled={pending || editPassword.trim().length < 8}
                            >
                              Set password
                            </Button>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-4 border-t border-line pt-3 sm:grid-cols-2">
                      <Select
                        label="Key policy"
                        value={policyOfUser(user)}
                        onChange={(e) =>
                          handleToggleUserFlag(user.id, {
                            userId: user.id,
                            ...flagsForPolicy(e.target.value as UserKeyPolicy),
                          })
                        }
                      >
                        <option value="BYOK_ONLY">User key only (BYOK required)</option>
                        <option value="USER_FIRST">User key first (fallback to global)</option>
                        <option value="GLOBAL_FIRST">Global key first (fallback to user)</option>
                      </Select>
                      <Select
                        label="Role"
                        value={user.role}
                        onChange={(e) => handleToggleUserFlag(user.id, { userId: user.id, role: e.target.value as UserRole })}
                      >
                        <option value={UserRole.USER}>User</option>
                        <option value={UserRole.ADMIN}>Administrator</option>
                      </Select>
                    </div>

                    {editingKeysFor === user.id && (
                      <div className="flex flex-col gap-4 rounded-control border border-line bg-paper p-4">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                          BYOK AI, scoring &amp; portal keys for {user.email}
                        </h3>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <Select
                            label="User AI provider"
                            value={userAiProvider}
                            onChange={(e) => setUserAiProvider(e.target.value as AiProvider | "")}
                          >
                            <option value="">Server default</option>
                            {PROVIDER_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.name}
                              </option>
                            ))}
                          </Select>
                          <Input
                            label="User AI model"
                            value={userAiModel}
                            onChange={(e) => setUserAiModel(e.target.value)}
                            placeholder="Optional personal model override"
                          />
                          <Input
                            label="User AI server URL"
                            value={userAiBaseUrl}
                            onChange={(e) => setUserAiBaseUrl(e.target.value)}
                            placeholder="Optional custom API URL"
                          />
                          <Select
                            label="User OpenRouter data policy"
                            value={userOrDataCollection}
                            onChange={(e) => setUserOrDataCollection(e.target.value as OpenRouterDataCollection | "")}
                          >
                            <option value="">Inherit default (deny)</option>
                            {OPENROUTER_DATA_COLLECTION.map((mode) => (
                              <option key={mode} value={mode}>
                                {mode}
                              </option>
                            ))}
                          </Select>
                          <div className="flex flex-col gap-1.5 sm:col-span-2">
                            <Input
                              label="User AI API Key"
                              type="password"
                              value={userAiKey}
                              onChange={(e) => setUserAiKey(e.target.value)}
                              placeholder={user.aiKeyState === "set" ? "Saved · enter new key to replace" : "Enter AI API key"}
                            />
                            {user.aiKeyState !== "none" && (
                              <Button variant="text" size="sm" className="self-start" onClick={() => handleClearUserKey(user.id, "ai")}>
                                Clear user AI key
                              </Button>
                            )}
                          </div>

                          <Select
                            label="User scoring model"
                            value={userScorer}
                            onChange={(e) => setUserScorer(e.target.value as Scorer | "")}
                          >
                            <option value="">Server default</option>
                            {SCORERS.map((id) => (
                              <option key={id} value={id}>
                                {SCORER_INFO[id].name}
                              </option>
                            ))}
                          </Select>
                          <Input
                            label="User OpenRouter scoring model"
                            value={userOpenrouterScoringModel}
                            onChange={(e) => setUserOpenrouterScoringModel(e.target.value)}
                            placeholder={OPENROUTER_SCORING_MODEL}
                          />
                          <div className="flex flex-col gap-1.5">
                            <Input
                              label="User TypeSafe (Jev) Key"
                              type="password"
                              value={userTypesafeKey}
                              onChange={(e) => setUserTypesafeKey(e.target.value)}
                              placeholder={user.scoringKeyStates?.JEV === "set" ? "Saved · enter to replace" : "Enter TypeSafe key"}
                            />
                            {user.scoringKeyStates?.JEV && user.scoringKeyStates.JEV !== "none" && (
                              <Button
                                variant="text"
                                size="sm"
                                className="self-start"
                                onClick={() => handleClearUserKey(user.id, "typesafe")}
                              >
                                Clear user TypeSafe key
                              </Button>
                            )}
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <Input
                              label="User OpenAI Decisions Key"
                              type="password"
                              value={userDecisionsKey}
                              onChange={(e) => setUserDecisionsKey(e.target.value)}
                              placeholder={user.scoringKeyStates?.DECISIONS === "set" ? "Saved · enter to replace" : "Enter Decisions key"}
                            />
                            {user.scoringKeyStates?.DECISIONS && user.scoringKeyStates.DECISIONS !== "none" && (
                              <Button
                                variant="text"
                                size="sm"
                                className="self-start"
                                onClick={() => handleClearUserKey(user.id, "decisions")}
                              >
                                Clear user Decisions key
                              </Button>
                            )}
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <Input
                              label="User OpenRouter Scoring Key"
                              type="password"
                              value={userOpenrouterScoringKey}
                              onChange={(e) => setUserOpenrouterScoringKey(e.target.value)}
                              placeholder={user.scoringKeyStates?.OPENROUTER === "set" ? "Saved · enter to replace" : "Enter OpenRouter scoring key"}
                            />
                            {user.scoringKeyStates?.OPENROUTER && user.scoringKeyStates.OPENROUTER !== "none" && (
                              <Button
                                variant="text"
                                size="sm"
                                className="self-start"
                                onClick={() => handleClearUserKey(user.id, "openrouterScoring")}
                              >
                                Clear user OpenRouter scoring key
                              </Button>
                            )}
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <Input
                              label="User JSearch Key"
                              type="password"
                              value={userJsearchKey}
                              onChange={(e) => setUserJsearchKey(e.target.value)}
                              placeholder={user.jsearchKeyState === "set" ? "Saved · enter new key to replace" : "Enter JSearch key"}
                            />
                            {user.jsearchKeyState !== "none" && (
                              <Button variant="text" size="sm" className="self-start" onClick={() => handleClearUserKey(user.id, "jsearch")}>
                                Clear user JSearch key
                              </Button>
                            )}
                          </div>
                          <Input
                            label="User Adzuna App ID"
                            value={userAdzunaAppId}
                            onChange={(e) => setUserAdzunaAppId(e.target.value)}
                            placeholder="Adzuna App ID"
                          />
                          <div className="flex flex-col gap-1.5">
                            <Input
                              label="User Adzuna Key"
                              type="password"
                              value={userAdzunaKey}
                              onChange={(e) => setUserAdzunaKey(e.target.value)}
                              placeholder={user.adzunaKeyState === "set" ? "Saved · enter new key to replace" : "Enter Adzuna key"}
                            />
                            {user.adzunaKeyState !== "none" && (
                              <Button variant="text" size="sm" className="self-start" onClick={() => handleClearUserKey(user.id, "adzuna")}>
                                Clear user Adzuna key
                              </Button>
                            )}
                          </div>
                        </div>

                        {(user.customPortals ?? []).length > 0 && (
                          <div className="flex flex-col gap-3 border-t border-line pt-3">
                            <p className="text-xs font-semibold uppercase tracking-wider text-muted">Custom installed portals</p>
                            {(user.customPortals ?? []).map((cp) => (
                              <div key={cp.id} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                {cp.textFields.map((tf) => (
                                  <Input
                                    key={tf.name}
                                    label={`${cp.name} · ${tf.label}`}
                                    value={userCustomPortalFields[cp.id]?.[tf.name] ?? ""}
                                    onChange={(e) =>
                                      setUserCustomPortalFields((prev) => ({
                                        ...prev,
                                        [cp.id]: { ...(prev[cp.id] ?? {}), [tf.name]: e.target.value },
                                      }))
                                    }
                                  />
                                ))}
                                {cp.secretFields.map((sf) => (
                                  <div key={sf.name} className="flex flex-col gap-1.5">
                                    <Input
                                      label={`${cp.name} · ${sf.label}`}
                                      type="password"
                                      value={userCustomPortalSecrets[cp.id]?.[sf.name] ?? ""}
                                      onChange={(e) =>
                                        setUserCustomPortalSecrets((prev) => ({
                                          ...prev,
                                          [cp.id]: { ...(prev[cp.id] ?? {}), [sf.name]: e.target.value },
                                        }))
                                      }
                                      placeholder={sf.state === "set" ? "Saved · enter to replace" : `Enter ${sf.label}`}
                                    />
                                    {sf.state !== "none" && (
                                      <Button
                                        variant="text"
                                        size="sm"
                                        className="self-start"
                                        onClick={() => handleClearUserKey(user.id, "jsearch", { portalId: cp.id, fieldName: sf.name })}
                                      >
                                        Clear {cp.name} {sf.label}
                                      </Button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            ))}
                          </div>
                        )}

                        <div>
                          <Button size="sm" onClick={() => handleSaveUserKeys(user.id)} disabled={pending}>
                            Save user keys
                          </Button>
                        </div>
                      </div>
                    )}

                    {editingQuotaFor === user.id && (
                      <div className="flex flex-col gap-3 rounded-control border border-line bg-paper p-4">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                          Shared-key quota override for {user.email}
                        </h3>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <Input
                            label="User daily shared AI tokens"
                            inputMode="numeric"
                            placeholder="Default allowance"
                            value={overrideAiDaily}
                            onChange={(e) => setOverrideAiDaily(e.target.value)}
                          />
                          <Input
                            label="User monthly shared AI tokens"
                            inputMode="numeric"
                            placeholder="Default allowance"
                            value={overrideAiMonthly}
                            onChange={(e) => setOverrideAiMonthly(e.target.value)}
                          />
                          <Input
                            label="User daily shared portal searches"
                            inputMode="numeric"
                            placeholder="Default allowance"
                            value={overridePortalDaily}
                            onChange={(e) => setOverridePortalDaily(e.target.value)}
                          />
                          <Input
                            label="User monthly shared portal searches"
                            inputMode="numeric"
                            placeholder="Default allowance"
                            value={overridePortalMonthly}
                            onChange={(e) => setOverridePortalMonthly(e.target.value)}
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button size="sm" onClick={() => handleSaveUserQuotaOverride(user.id)} disabled={pending}>
                            Save user quota override
                          </Button>
                          {user.globalQuotaOverride && (
                            <Button variant="secondary" size="sm" onClick={() => handleClearUserQuotaOverride(user.id)} disabled={pending}>
                              Reset to default
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                  </Card>
                ))}
              </div>
            </section>
          </div>
        )}

        {/* ─── TAB 2: KEYS & PORTALS ───────────────────────────────────────── */}
        {activeTab === "keys" && (
          <div className="flex flex-col gap-8">
            <section aria-labelledby="global-keys-heading" className="flex flex-col gap-3">
              <h2 id="global-keys-heading" className="font-serif text-section">
                Global keys &amp; failover policy
              </h2>
              <Card>
                <form onSubmit={handleSaveGlobal} className="flex flex-col gap-6">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Select
                      label="Global key priority"
                      value={globalKeyPref}
                      onChange={(e) => setGlobalKeyPref(e.target.value as KeyPreference)}
                    >
                      <option value={KeyPreference.USER_FIRST}>User key first (fallback to global)</option>
                      <option value={KeyPreference.GLOBAL_FIRST}>Global key first (fallback to user)</option>
                    </Select>
                    <Select
                      label="Global AI provider"
                      value={globalAiProvider}
                      onChange={(e) => setGlobalAiProvider(e.target.value as AiProvider)}
                    >
                      {PROVIDER_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.name}
                        </option>
                      ))}
                    </Select>
                    <Input
                      label="Global AI model"
                      value={globalAiModel}
                      onChange={(e) => setGlobalAiModel(e.target.value)}
                      placeholder="e.g. claude-sonnet-5"
                    />
                    <Input
                      label="Global AI server URL"
                      value={globalAiUrl}
                      onChange={(e) => setGlobalAiUrl(e.target.value)}
                    />
                    <Input
                      label="Global AI timeout (seconds)"
                      inputMode="numeric"
                      value={globalAiTimeout}
                      onChange={(e) => setGlobalAiTimeout(e.target.value)}
                      placeholder={`${AI_TIMEOUT_LIMITS.min}–${AI_TIMEOUT_LIMITS.max} (blank for default)`}
                    />
                    <Select
                      label="Global OpenRouter data policy"
                      value={globalOrDataCollection}
                      onChange={(e) => setGlobalOrDataCollection(e.target.value as OpenRouterDataCollection)}
                    >
                      {OPENROUTER_DATA_COLLECTION.map((mode) => (
                        <option key={mode} value={mode}>
                          {mode}
                        </option>
                      ))}
                    </Select>
                    <div className="flex flex-col gap-1.5 sm:col-span-2">
                      <Input
                        label="Global AI API key"
                        type="password"
                        value={globalAiKey}
                        onChange={(e) => setGlobalAiKey(e.target.value)}
                        placeholder={
                          initialGlobal.ai.keyState === "set"
                            ? "Saved · enter new key to replace"
                            : initialGlobal.ai.keyState === "env"
                              ? "From DOSSIER_AI_KEY · enter to override"
                              : "Enter global AI key"
                        }
                      />
                      <div className="flex flex-wrap items-center gap-3">
                        {(initialGlobal.ai.keyState === "set" || initialGlobal.ai.keyState === "unreadable") && (
                          <Button variant="text" size="sm" type="button" onClick={() => handleClearGlobalKey("ai")}>
                            Clear global AI key
                          </Button>
                        )}
                        <Button variant="secondary" size="sm" type="button" onClick={handleTestGlobalAi} disabled={pending}>
                          Test global AI
                        </Button>
                        {globalAiTestMsg && <span className="text-xs text-muted">{globalAiTestMsg}</span>}
                      </div>
                    </div>
                  </div>

                  {/* Global Scoring */}
                  <div className="grid grid-cols-1 gap-4 border-t border-line pt-5 sm:grid-cols-2">
                    <Select
                      label="Global scoring model"
                      value={globalScorer}
                      onChange={(e) => setGlobalScorer(e.target.value as Scorer)}
                    >
                      {SCORERS.map((id) => (
                        <option key={id} value={id}>
                          {SCORER_INFO[id].name}
                        </option>
                      ))}
                    </Select>
                    <Input
                      label="Global OpenRouter scoring model"
                      value={globalOpenrouterModel}
                      onChange={(e) => setGlobalOpenrouterModel(e.target.value)}
                      placeholder={OPENROUTER_SCORING_MODEL}
                    />
                    <Select
                      label="Global OpenRouter scoring data policy"
                      value={globalOrScoringDataCollection}
                      onChange={(e) => setGlobalOrScoringDataCollection(e.target.value as OpenRouterDataCollection)}
                    >
                      {OPENROUTER_DATA_COLLECTION.map((mode) => (
                        <option key={mode} value={mode}>
                          {mode}
                        </option>
                      ))}
                    </Select>
                    <div className="flex flex-col gap-1.5">
                      <Input
                        label="Global TypeSafe (Jev) API key"
                        type="password"
                        value={globalTypesafeKey}
                        onChange={(e) => setGlobalTypesafeKey(e.target.value)}
                        placeholder={
                          initialScoring.keys.JEV === "set"
                            ? "Saved · enter new key to replace"
                            : initialScoring.keys.JEV === "env"
                              ? "From DOSSIER_TYPESAFE_KEY · enter to override"
                              : "Enter global TypeSafe key"
                        }
                      />
                      {(initialScoring.keys.JEV === "set" || initialScoring.keys.JEV === "unreadable") && (
                        <Button variant="text" size="sm" type="button" className="self-start" onClick={() => handleClearGlobalKey("typesafe")}>
                          Clear global TypeSafe key
                        </Button>
                      )}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Input
                        label="Global OpenAI Decisions API key"
                        type="password"
                        value={globalDecisionsKey}
                        onChange={(e) => setGlobalDecisionsKey(e.target.value)}
                        placeholder={initialScoring.keys.DECISIONS === "set" ? "Saved · enter new key to replace" : "Enter global OpenAI Decisions key"}
                      />
                      {(initialScoring.keys.DECISIONS === "set" || initialScoring.keys.DECISIONS === "unreadable") && (
                        <Button variant="text" size="sm" type="button" className="self-start" onClick={() => handleClearGlobalKey("decisions")}>
                          Clear global OpenAI Decisions key
                        </Button>
                      )}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Input
                        label="Global OpenRouter scoring API key"
                        type="password"
                        value={globalOpenrouterScoringKey}
                        onChange={(e) => setGlobalOpenrouterScoringKey(e.target.value)}
                        placeholder={initialScoring.keys.OPENROUTER === "set" ? "Saved · enter new key to replace" : "Enter global OpenRouter scoring key"}
                      />
                      {(initialScoring.keys.OPENROUTER === "set" || initialScoring.keys.OPENROUTER === "unreadable") && (
                        <Button variant="text" size="sm" type="button" className="self-start" onClick={() => handleClearGlobalKey("openrouterScoring")}>
                          Clear global OpenRouter scoring key
                        </Button>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                      <Button variant="secondary" size="sm" type="button" onClick={handleTestGlobalScorer} disabled={pending}>
                        Test global scorer
                      </Button>
                      {globalScorerTestMsg && <span className="text-xs text-muted">{globalScorerTestMsg}</span>}
                    </div>
                  </div>

                  {/* Global Job Search & Multi-Portal Controls */}
                  <div className="flex flex-col gap-4 border-t border-line pt-5">
                    <h3 className="text-sm font-semibold text-ink">Global job-search portals</h3>
                    {initialPortalsList.length === 0 ? (
                      <Select
                        label="Global job search source"
                        value={globalJobSource}
                        onChange={(e) => setGlobalJobSource(e.target.value as (typeof JOB_SOURCES)[number] | "OFF")}
                      >
                        <option value="OFF">Off</option>
                        {JOB_SOURCES.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {initialPortalsList.map((portal) => (
                          <div key={portal.id} className="flex flex-col gap-2 rounded-control border border-line bg-paper p-3">
                            <Toggle
                              label={`${portal.name} (${portal.id})`}
                              checked={portalToggles[portal.id] ?? portal.on}
                              onCheckedChange={(checked) => setPortalToggles((prev) => ({ ...prev, [portal.id]: checked }))}
                            />
                            {portal.id === "ARBEITSAGENTUR" && (
                              <label className="flex items-center gap-2 text-xs text-muted">
                                <input
                                  type="checkbox"
                                  checked={globalBaAccepted}
                                  onChange={(e) => setGlobalBaAccepted(e.target.checked)}
                                />
                                <span>I understand Bundesagentur für Arbeit search terms</span>
                              </label>
                            )}
                            {!(JOB_SOURCES as readonly string[]).includes(portal.id) &&
                              portal.fields.map((field) =>
                                field.type === "secret" ? (
                                  <div key={field.name} className="flex flex-col gap-1">
                                    <Input
                                      label={`${portal.name} · ${field.label}`}
                                      type="password"
                                      value={portalSecretInputs[portal.id]?.[field.name] ?? ""}
                                      onChange={(e) =>
                                        setPortalSecretInputs((prev) => ({
                                          ...prev,
                                          [portal.id]: { ...(prev[portal.id] ?? {}), [field.name]: e.target.value },
                                        }))
                                      }
                                      placeholder={field.keyState === "set" ? "Saved · enter to replace" : `Enter ${field.label}`}
                                    />
                                    {field.keyState === "set" && (
                                      <Button
                                        variant="text"
                                        size="sm"
                                        type="button"
                                        className="self-start"
                                        onClick={() => handleClearGlobalKey("jsearch", { portalId: portal.id, fieldName: field.name })}
                                      >
                                        Clear {portal.name} {field.label}
                                      </Button>
                                    )}
                                  </div>
                                ) : (
                                  <Input
                                    key={field.name}
                                    label={`${portal.name} · ${field.label}`}
                                    value={portalFieldInputs[portal.id]?.[field.name] ?? ""}
                                    onChange={(e) =>
                                      setPortalFieldInputs((prev) => ({
                                        ...prev,
                                        [portal.id]: { ...(prev[portal.id] ?? {}), [field.name]: e.target.value },
                                      }))
                                    }
                                  />
                                ),
                              )}
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                variant="secondary"
                                size="sm"
                                type="button"
                                onClick={() => handleTestGlobalPortal(portal.id)}
                                disabled={pending}
                              >
                                Test {portal.name}
                              </Button>
                              {portalTestMsgs[portal.id] && (
                                <span className="text-xs text-muted">{portalTestMsgs[portal.id]}</span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <Select
                        label="Global JSearch host"
                        value={globalJsearchHost}
                        onChange={(e) => setGlobalJsearchHost(e.target.value as (typeof JSEARCH_HOSTS)[number])}
                      >
                        {JSEARCH_HOSTS.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </Select>
                      <div className="flex flex-col gap-1.5">
                        <Input
                          label="Global JSearch API key"
                          type="password"
                          value={globalJsearchKey}
                          onChange={(e) => setGlobalJsearchKey(e.target.value)}
                          placeholder={
                            initialGlobal.jobSearch.jsearch.keyState === "set"
                              ? "Saved · enter new key to replace"
                              : "Enter global JSearch key"
                          }
                        />
                        {(initialGlobal.jobSearch.jsearch.keyState === "set" ||
                          initialGlobal.jobSearch.jsearch.keyState === "unreadable") && (
                          <Button variant="text" size="sm" type="button" className="self-start" onClick={() => handleClearGlobalKey("jsearch")}>
                            Clear global JSearch key
                          </Button>
                        )}
                      </div>
                      <Input
                        label="Global Adzuna App ID"
                        value={globalAdzunaAppId}
                        onChange={(e) => setGlobalAdzunaAppId(e.target.value)}
                      />
                      <div className="flex flex-col gap-1.5">
                        <Input
                          label="Global Adzuna API key"
                          type="password"
                          value={globalAdzunaKey}
                          onChange={(e) => setGlobalAdzunaKey(e.target.value)}
                          placeholder={
                            initialGlobal.jobSearch.adzuna.keyState === "set"
                              ? "Saved · enter new key to replace"
                              : "Enter global Adzuna key"
                          }
                        />
                        {(initialGlobal.jobSearch.adzuna.keyState === "set" ||
                          initialGlobal.jobSearch.adzuna.keyState === "unreadable") && (
                          <Button variant="text" size="sm" type="button" className="self-start" onClick={() => handleClearGlobalKey("adzuna")}>
                            Clear global Adzuna key
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div>
                    <Button type="submit" disabled={pending}>
                      Save global key settings
                    </Button>
                  </div>
                </form>
              </Card>
            </section>

            {/* Global Pool Quotas & Shared Usage Analytics */}
            <section aria-labelledby="global-quotas-heading" className="flex flex-col gap-3">
              <h2 id="global-quotas-heading" className="font-serif text-section">
                Global pool quotas &amp; shared usage
              </h2>
              <Card className="flex flex-col gap-5">
                {initialGlobal.poolUsage && (
                  <div className="grid grid-cols-1 gap-3 rounded-control border border-line bg-paper p-4 text-meta sm:grid-cols-3">
                    <div>
                      <p className="font-medium text-ink">Global AI pool</p>
                      <p className="text-muted">
                        {fmtNum(initialGlobal.poolUsage.aiTokensDay)}
                        {initialGlobal.globalPoolQuotas?.aiDailyTokens != null ? ` / ${fmtNum(initialGlobal.globalPoolQuotas.aiDailyTokens)}` : ""} today ·{" "}
                        {fmtNum(initialGlobal.poolUsage.aiTokensMonth)}
                        {initialGlobal.globalPoolQuotas?.aiMonthlyTokens != null ? ` / ${fmtNum(initialGlobal.globalPoolQuotas.aiMonthlyTokens)}` : ""} this month
                      </p>
                    </div>
                    <div>
                      <p className="font-medium text-ink">Global scoring pool</p>
                      <p className="text-muted">
                        {fmtNum(initialGlobal.poolUsage.scoringCallsDay)}
                        {initialGlobal.globalPoolQuotas?.scoringDailyCalls != null ? ` / ${fmtNum(initialGlobal.globalPoolQuotas.scoringDailyCalls)}` : ""} today ·{" "}
                        {fmtNum(initialGlobal.poolUsage.scoringCallsMonth)} this month
                      </p>
                    </div>
                    <div>
                      <p className="font-medium text-ink">Global portal pool</p>
                      <p className="text-muted">
                        {fmtNum(initialGlobal.poolUsage.portalSearchesDay)}
                        {initialGlobal.globalPoolQuotas?.portalDailySearches != null ? ` / ${fmtNum(initialGlobal.globalPoolQuotas.portalDailySearches)}` : ""} today ·{" "}
                        {fmtNum(initialGlobal.poolUsage.portalSearchesMonth)}
                        {initialGlobal.globalPoolQuotas?.portalMonthlySearches != null ? ` / ${fmtNum(initialGlobal.globalPoolQuotas.portalMonthlySearches)}` : ""} this month
                      </p>
                    </div>
                    {initialGlobal.poolUsage.snapshots.length > 0 && (
                      <div className="border-t border-line pt-2.5 sm:col-span-3">
                        <p className="text-xs font-semibold uppercase tracking-wider text-muted">Live global upstream balances</p>
                        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink">
                          {initialGlobal.poolUsage.snapshots.map((snap) => (
                            <li key={snap.scope}>
                              <span className="font-mono font-medium">{snap.scope}</span>:{" "}
                              {snap.unit === "credits"
                                ? snap.remaining !== null && snap.limit !== null
                                  ? `${snap.remaining.toFixed(2)} / ${snap.limit.toFixed(2)} credits remaining`
                                  : `${(snap.usage ?? 0).toFixed(2)} credits used`
                                : `${snap.remaining !== null ? fmtNum(snap.remaining) : "—"}${snap.limit !== null ? ` / ${fmtNum(snap.limit)}` : ""} ${snap.unit} remaining`}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                <form onSubmit={handleSaveGlobalQuotas} className="flex flex-col gap-4">
                  <div>
                    <h3 className="text-sm font-medium text-ink">Instance-wide global pool caps</h3>
                    <p className="text-meta text-muted">Maximum combined consumption across all users sharing global keys (leave blank for unlimited).</p>
                    <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <Input
                        label="Global pool daily AI tokens"
                        inputMode="numeric"
                        placeholder="Unlimited"
                        value={poolAiDaily}
                        onChange={(e) => setPoolAiDaily(e.target.value)}
                      />
                      <Input
                        label="Global pool monthly AI tokens"
                        inputMode="numeric"
                        placeholder="Unlimited"
                        value={poolAiMonthly}
                        onChange={(e) => setPoolAiMonthly(e.target.value)}
                      />
                      <Input
                        label="Global pool daily scoring calls"
                        inputMode="numeric"
                        placeholder="Unlimited"
                        value={poolScoreDaily}
                        onChange={(e) => setPoolScoreDaily(e.target.value)}
                      />
                      <Input
                        label="Global pool daily portal searches"
                        inputMode="numeric"
                        placeholder="Unlimited"
                        value={poolPortalDaily}
                        onChange={(e) => setPoolPortalDaily(e.target.value)}
                      />
                      <Input
                        label="Global pool monthly portal searches"
                        inputMode="numeric"
                        placeholder="Unlimited"
                        value={poolPortalMonthly}
                        onChange={(e) => setPoolPortalMonthly(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="border-t border-line pt-4">
                    <h3 className="text-sm font-medium text-ink">Default per-user shared-key allowances</h3>
                    <p className="text-meta text-muted">Applied per user when using global keys unless a custom override is set on their card.</p>
                    <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <Input
                        label="Default user daily AI tokens"
                        inputMode="numeric"
                        placeholder="Unlimited"
                        value={shareAiDaily}
                        onChange={(e) => setShareAiDaily(e.target.value)}
                      />
                      <Input
                        label="Default user monthly AI tokens"
                        inputMode="numeric"
                        placeholder="Unlimited"
                        value={shareAiMonthly}
                        onChange={(e) => setShareAiMonthly(e.target.value)}
                      />
                      <Input
                        label="Default user daily scoring calls"
                        inputMode="numeric"
                        placeholder="Unlimited"
                        value={shareScoreDaily}
                        onChange={(e) => setShareScoreDaily(e.target.value)}
                      />
                      <Input
                        label="Default user daily portal searches"
                        inputMode="numeric"
                        placeholder="Unlimited"
                        value={sharePortalDaily}
                        onChange={(e) => setSharePortalDaily(e.target.value)}
                      />
                      <Input
                        label="Default user monthly portal searches"
                        inputMode="numeric"
                        placeholder="Unlimited"
                        value={sharePortalMonthly}
                        onChange={(e) => setSharePortalMonthly(e.target.value)}
                      />
                    </div>
                  </div>

                  <div>
                    <Button type="submit" disabled={pending}>
                      Save quota policies
                    </Button>
                  </div>
                </form>
              </Card>
            </section>
          </div>
        )}

        {/* ─── TAB 3: INSTANCE SETTINGS ────────────────────────────────────── */}
        {activeTab === "instance" && (
          <div className="flex flex-col gap-8">
            <section aria-labelledby="instance-settings-heading" className="flex flex-col gap-3">
              <h2 id="instance-settings-heading" className="font-serif text-section">
                Instance configuration
              </h2>
              <Card>
                <form onSubmit={handleSaveInstanceSettings} className="flex flex-col gap-6">
                  <div className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-ink">Invite &amp; password-reset SMTP</h3>
                      <span className="font-mono text-xs text-muted">
                        Source: {initialInstance.smtp.source} · Password: {initialInstance.smtp.passState}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Input
                        label="SMTP host"
                        value={smtpHost}
                        onChange={(e) => setSmtpHost(e.target.value)}
                        placeholder="smtp.fastmail.com"
                      />
                      <Input
                        label="SMTP port"
                        inputMode="numeric"
                        value={smtpPort}
                        onChange={(e) => setSmtpPort(e.target.value)}
                        placeholder="587"
                      />
                      <Input
                        label="SMTP username"
                        value={smtpUser}
                        onChange={(e) => setSmtpUser(e.target.value)}
                        placeholder="invites@example.com"
                      />
                      <div className="flex flex-col gap-1.5">
                        <Input
                          label="SMTP password"
                          type="password"
                          autoComplete="new-password"
                          value={smtpPass}
                          onChange={(e) => setSmtpPass(e.target.value)}
                          placeholder={
                            initialInstance.smtp.passState === "set"
                              ? "Saved · enter new password to replace"
                              : initialInstance.smtp.passState === "env"
                                ? "From DOSSIER_SMTP_PASS · enter to override"
                                : "Enter SMTP password"
                          }
                        />
                        {(initialInstance.smtp.passState === "set" || initialInstance.smtp.passState === "unreadable") && (
                          <Button
                            variant="text"
                            size="sm"
                            type="button"
                            className="self-start"
                            onClick={() => handleClearInstanceSecret("smtp")}
                          >
                            Clear SMTP password
                          </Button>
                        )}
                      </div>
                      <div className="sm:col-span-2">
                        <Input
                          label="SMTP From address"
                          value={smtpFrom}
                          onChange={(e) => setSmtpFrom(e.target.value)}
                          placeholder='"Dossier" <invites@example.com>'
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-end gap-2 pt-1">
                      <Input
                        label="Test recipient email"
                        value={smtpTestRecipient}
                        onChange={(e) => setSmtpTestRecipient(e.target.value)}
                        placeholder="you@example.com"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={handleTestSmtp}
                        disabled={pending || !smtpTestRecipient.trim()}
                      >
                        Send test email
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-3 border-t border-line pt-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-ink">Google OAuth client</h3>
                      <span className="font-mono text-xs text-muted">
                        Callback path: {initialInstance.googleClient.redirectPath}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Input
                        label="Google OAuth Client ID"
                        value={googleClientId}
                        onChange={(e) => setGoogleClientId(e.target.value)}
                        placeholder="123456.apps.googleusercontent.com"
                      />
                      <div className="flex flex-col gap-1.5">
                        <Input
                          label="Google OAuth Client Secret"
                          type="password"
                          autoComplete="new-password"
                          value={googleClientSecret}
                          onChange={(e) => setGoogleClientSecret(e.target.value)}
                          placeholder={
                            initialInstance.googleClient.secretState === "set"
                              ? "Saved · enter new secret to replace"
                              : initialInstance.googleClient.secretState === "env"
                                ? "From DOSSIER_GOOGLE_CLIENT_SECRET"
                                : "Enter Google OAuth Client Secret"
                          }
                        />
                        {(initialInstance.googleClient.secretState === "set" ||
                          initialInstance.googleClient.secretState === "unreadable") && (
                          <Button
                            variant="text"
                            size="sm"
                            type="button"
                            className="self-start"
                            onClick={() => handleClearInstanceSecret("google")}
                          >
                            Clear Google secret
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-4 border-t border-line pt-5">
                    <h3 className="text-sm font-semibold text-ink">Backups, retention &amp; updates</h3>
                    <Toggle
                      label="Nightly backups"
                      description={`Writes isolated per-user exports to ${initialInstance.backups.dir} (kept ${initialInstance.backups.retentionDays} days).${
                        initialInstance.backups.problem ? ` Last error: ${initialInstance.backups.problem}` : ""
                      }`}
                      checked={nightlyBackup}
                      onCheckedChange={setNightlyBackup}
                    />
                    <Select
                      label="Keep task data for"
                      value={String(jobRetentionHours)}
                      onChange={(e) => setJobRetentionHours(Number(e.target.value))}
                    >
                      {JOB_RETENTION_OPTIONS.map((opt) => (
                        <option key={opt.hours} value={String(opt.hours)}>
                          {opt.label}
                        </option>
                      ))}
                    </Select>
                    {!initialInstance.updates.disabled && (
                      <div className="flex flex-col gap-2">
                        <Toggle
                          label="Check for updates daily"
                          checked={updateCheckDaily}
                          onCheckedChange={setUpdateCheckDaily}
                        />
                        <div className="flex flex-wrap items-center gap-3">
                          <Button variant="secondary" size="sm" type="button" onClick={handleCheckUpdates} disabled={pending}>
                            Check for updates
                          </Button>
                          {updateStatusMsg && <span className="text-xs text-muted">{updateStatusMsg}</span>}
                        </div>
                      </div>
                    )}
                    <Toggle
                      label="Send daily usage ping"
                      description={
                        !initialInstance.usagePing.production
                          ? "Development servers never send telemetry."
                          : initialInstance.usagePing.source === "env"
                            ? `Controlled via DOSSIER_TELEMETRY=${initialInstance.usagePing.choice}.`
                            : `Sends a random install ID and version once per active day to ${initialInstance.usagePing.host}.`
                      }
                      checked={usagePingOn}
                      disabled={!initialInstance.usagePing.production || initialInstance.usagePing.source === "env"}
                      onCheckedChange={setUsagePingOn}
                    />
                  </div>

                  <div>
                    <Button type="submit" disabled={pending}>
                      Save instance settings
                    </Button>
                  </div>
                </form>
              </Card>
            </section>

            <section aria-labelledby="server-about-heading" className="flex flex-col gap-3">
              <h2 id="server-about-heading" className="font-serif text-section">
                Server summary
              </h2>
              <Card className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
                <div>
                  <p className="text-xs text-muted">Version</p>
                  <p className="font-mono font-medium">{initialInstance.about.version}</p>
                </div>
                <div>
                  <p className="text-xs text-muted">Database</p>
                  <p className="font-mono font-medium">
                    {initialInstance.about.databaseEngine}
                    {initialInstance.about.databaseSize ? ` · ${initialInstance.about.databaseSize}` : ""}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted">Users</p>
                  <p className="font-mono font-medium">{initialInstance.about.totalUsers}</p>
                </div>
                <div>
                  <p className="text-xs text-muted">Applications</p>
                  <p className="font-mono font-medium">{initialInstance.about.totalApplications}</p>
                </div>
              </Card>
            </section>
          </div>
        )}

        {/* ─── TAB 4: OPERATIONS & SECURITY ────────────────────────────────── */}
        {activeTab === "ops" && (
          <div className="flex flex-col gap-8">
            {/* Background Jobs */}
            <section aria-labelledby="ops-jobs-heading" className="flex flex-col gap-3">
              <h2 id="ops-jobs-heading" className="font-serif text-section">
                Background jobs ({initialOps.jobs.length})
              </h2>
              <Card className="flex flex-col gap-3">
                {initialOps.jobs.length === 0 ? (
                  <p className="text-meta text-muted">No recent background jobs.</p>
                ) : (
                  <div className="divide-y divide-line">
                    {initialOps.jobs.map((job) => (
                      <div key={job.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                        <div className="flex flex-col gap-0.5 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-medium text-ink">{job.type}</span>
                            <span className="rounded-full border border-line px-2 py-0.5 text-[11px] font-medium text-muted">
                              {job.status}
                            </span>
                            <span className="font-mono text-xs text-muted">{job.userEmail}</span>
                          </div>
                          {job.step && <p className="text-xs text-muted">Step: {job.step}</p>}
                          {job.error && <p className="text-xs text-error">{job.error}</p>}
                        </div>
                        <div className="flex items-center gap-2">
                          {(job.status === JobStatus.QUEUED || job.status === JobStatus.RUNNING) && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => handleCancelJob(job.id)}
                              disabled={pending}
                            >
                              Cancel
                            </Button>
                          )}
                          {job.status === JobStatus.FAILED && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => handleRetryJob(job.id)}
                              disabled={pending}
                            >
                              Retry
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </section>

            {/* Login Lockouts */}
            <section aria-labelledby="ops-lockouts-heading" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="ops-lockouts-heading" className="font-serif text-section">
                  Login rate limits &amp; lockouts ({initialOps.lockouts.length})
                </h2>
                {initialOps.lockouts.length > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handleUnlockThrottle({ all: true })}
                    disabled={pending}
                  >
                    Unlock all
                  </Button>
                )}
              </div>
              <Card className="flex flex-col gap-3">
                {initialOps.lockouts.length === 0 ? (
                  <p className="text-meta text-muted">No failed sign-in throttles recorded.</p>
                ) : (
                  <div className="divide-y divide-line">
                    {initialOps.lockouts.map((lock) => (
                      <div key={lock.key} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                        <div className="flex flex-col gap-0.5 text-sm">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-medium text-ink">
                              {lock.key === "*" ? "Global (*) new-browser limit" : lock.key}
                            </span>
                            {lock.active && (
                              <span className="rounded-full bg-danger-surface px-2 py-0.5 text-[11px] font-medium text-error">
                                Blocked
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-muted">
                            {lock.failures} failure{lock.failures === 1 ? "" : "s"}
                            {lock.blockedUntil ? ` · Blocked until ${lock.blockedUntil.slice(0, 19).replace("T", " ")} UTC` : ""}
                          </p>
                        </div>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleUnlockThrottle({ key: lock.key })}
                          disabled={pending}
                        >
                          Unlock
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </section>

            {/* Backups & Archive Downloads */}
            <section aria-labelledby="ops-backups-heading" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 id="ops-backups-heading" className="font-serif text-section">
                  Backups ({initialOps.backups.length})
                </h2>
                <div className="flex flex-wrap items-end gap-2">
                  <Select
                    label="Backup scope"
                    value={backupTargetUserId}
                    onChange={(e) => setBackupTargetUserId(e.target.value)}
                  >
                    <option value="all">All active users</option>
                    {initialUsers
                      .filter((u) => !u.disabled)
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.email}
                        </option>
                      ))}
                  </Select>
                  <Button variant="secondary" size="sm" onClick={handleRunBackupNow} disabled={pending}>
                    Run backup now
                  </Button>
                </div>
              </div>
              <Card className="flex flex-col gap-3">
                {initialOps.backups.length === 0 ? (
                  <p className="text-meta text-muted">No backup archives found in {initialInstance.backups.dir}.</p>
                ) : (
                  <div className="divide-y divide-line">
                    {initialOps.backups.map((item) => (
                      <div
                        key={`${item.dirSegment}/${item.file}`}
                        className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                      >
                        <div className="flex flex-col gap-0.5 text-sm">
                          <span className="font-mono text-xs font-medium text-ink">{item.file}</span>
                          <span className="text-xs text-muted">
                            {item.userLabel} · {item.modifiedAt.slice(0, 19).replace("T", " ")} UTC · {formatBytesShort(item.sizeBytes)}
                          </span>
                        </div>
                        <a
                          href={`/api/admin/backups/${encodeURIComponent(item.dirSegment)}/${encodeURIComponent(item.file)}`}
                          className={buttonClassName("secondary", "sm")}
                        >
                          Download
                        </a>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </section>
          </div>
        )}
      </div>

      {deletingUser && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setDeletingUser(null)}
          title={`Delete ${deletingUser.email}?`}
          description="This permanently deletes the user account along with their profile, applications, tailored documents, and settings."
          confirmLabel="Delete user"
          onConfirm={handleConfirmDelete}
        />
      )}
    </>
  );
}
