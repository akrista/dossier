"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { AiProvider, JobStatus, KeyPreference, UserRole } from "@/generated/prisma/enums";
import { ActionError, adminAction } from "@/lib/action";
import { AiError, createProvider } from "@/lib/ai";
import { applyApiKeyChange } from "@/lib/ai/api-key";
import { resolveAiConfig } from "@/lib/ai/config";
import { AI_TIMEOUT_LIMITS, OPENROUTER_DATA_COLLECTION } from "@/lib/ai/provider-options";
import { createInviteToken } from "@/lib/auth/invite";
import { loadInviteSmtpConfig, sendInviteEmail, sendTestInviteEmail } from "@/lib/auth/invite-email";
import { hashPassword } from "@/lib/auth/password-hash";
import { runUnscoped, runWithUserId } from "@/lib/auth/user-context";
import { deleteAllBackups, writeBackup } from "@/lib/backups";
import { env } from "@/lib/env";
import { disconnectGoogle } from "@/lib/google/account";
import { loadGoogleClientConfig } from "@/lib/google/oauth";
import { JobSearchError, testSource } from "@/lib/job-search";
import { credentialsFor, portalsFromLegacy, requestContext, resolveJobSearchConfig, type SavedPortals } from "@/lib/job-search/config";
import { JOB_SOURCES, JSEARCH_HOSTS, sourceIdSchema } from "@/lib/job-search/search";
import { cancelJob, retryJob } from "@/lib/jobs/runner";
import { deleteAllDownloads } from "@/lib/jobs/zip-pdfs";
import { evictUserInstalledPortals, loadInstalledPortals } from "@/lib/portals/installed";
import { prisma } from "@/lib/prisma";
import { testScorer } from "@/lib/scoring";
import { SCORERS } from "@/lib/scoring/scorers";
import { applySecretChange, DECISIONS_KEY, GOOGLE_CLIENT_SECRET, JOB_SOURCE_KEY, OPENROUTER_SCORING_KEY, SMTP_KEY, TYPESAFE_KEY } from "@/lib/secrets";
import { hasAnyQuotaCap, isJobRetention, quotaPolicySchema } from "@/lib/settings";
import { loadGlobalSettings, loadUserSettings, saveGlobalSettings, saveUserSettings } from "@/lib/settings-data";
import { checkForUpdate } from "@/lib/update-check";
import { saveUsagePingChoice } from "@/lib/usage-ping";

async function countActiveAdmins(excludeUserId?: string): Promise<number> {
  return runUnscoped(() =>
    prisma.user.count({
      where: {
        role: UserRole.ADMIN,
        disabledAt: null,
        ...(excludeUserId ? { id: { not: excludeUserId } } : {}),
      },
    }),
  );
}

/**
 * Creates a new user account with either a direct password or a one-time
 * invitation link (`/login/invite?token=...`).
 */
export const createUser = adminAction(
  z.object({
    email: z.string().trim().min(1, "Enter an email or username.").max(200),
    name: z.string().trim().max(120).optional(),
    role: z.enum(UserRole).default(UserRole.USER),
    allowGlobalKeys: z.boolean().default(false),
    keyPreference: z.enum(KeyPreference).nullable().optional(),
    password: z.string().min(8, "Use at least 8 characters.").optional(),
  }),
  async ({ email, name, role, allowGlobalKeys, keyPreference, password }) => {
    const normalizedEmail = email.trim().toLowerCase();
    const existing = await runUnscoped(() => prisma.user.findUnique({ where: { email: normalizedEmail } }));
    if (existing) throw new ActionError("A user with that email or username already exists.");

    const passwordHash = password ? await hashPassword(password) : "";
    const invite = password ? null : createInviteToken();
    const effectiveKeyPreference = allowGlobalKeys ? (keyPreference ?? KeyPreference.USER_FIRST) : null;

    const created = await runUnscoped(() =>
      prisma.user.create({
        data: {
          email: normalizedEmail,
          name: name?.trim() || normalizedEmail,
          role,
          allowGlobalKeys,
          keyPreference: effectiveKeyPreference,
          passwordHash,
          inviteTokenHash: invite?.tokenHash ?? null,
          inviteExpiresAt: invite?.expiresAt ?? null,
        },
      }),
    );

    const invitePath = invite ? `/login/invite?token=${invite.token}` : null;
    const emailDelivery =
      invitePath && invite
        ? await sendInviteEmail({
            to: created.email,
            name: created.name,
            invitePath,
            expiresAt: invite.expiresAt,
          })
        : undefined;

    revalidatePath("/admin");
    return {
      userId: created.id,
      invitePath,
      ...(emailDelivery ? { emailSent: emailDelivery.sent, emailError: emailDelivery.sent ? null : (emailDelivery.error ?? null) } : {}),
    };
  },
);

/**
 * Updates a user's role, `allowGlobalKeys`, `keyPreference`, or enabled/disabled status.
 * Refuses to disable or demote the last active `ADMIN`.
 */
export const updateUserAccess = adminAction(
  z.object({
    userId: z.string().min(1),
    email: z.string().trim().min(1, "Enter an email or username.").max(200).optional(),
    name: z.string().trim().max(120).optional(),
    role: z.enum(UserRole).optional(),
    allowGlobalKeys: z.boolean().optional(),
    keyPreference: z.enum(KeyPreference).nullable().optional(),
    disabled: z.boolean().optional(),
  }),
  async ({ userId, email, name, role, allowGlobalKeys, keyPreference, disabled }) => {
    const target = await runUnscoped(() => prisma.user.findUnique({ where: { id: userId } }));
    if (!target) throw new ActionError("User not found.");

    const normalizedEmail = email !== undefined ? email.trim().toLowerCase() : undefined;
    if (normalizedEmail !== undefined && normalizedEmail !== target.email) {
      const existing = await runUnscoped(() => prisma.user.findUnique({ where: { email: normalizedEmail } }));
      if (existing && existing.id !== target.id) {
        throw new ActionError("A user with that email or username already exists.");
      }
    }

    const wasActiveAdmin = target.role === UserRole.ADMIN && target.disabledAt === null;
    const willBeRole = role ?? target.role;
    const willBeDisabled = disabled !== undefined ? disabled : target.disabledAt !== null;
    const willBeActiveAdmin = willBeRole === UserRole.ADMIN && !willBeDisabled;

    if (wasActiveAdmin && !willBeActiveAdmin) {
      const otherAdmins = await countActiveAdmins(target.id);
      if (otherAdmins === 0) {
        throw new ActionError("You cannot disable or demote the last active administrator.");
      }
    }

    const effectiveEmail = normalizedEmail ?? target.email;
    const updatingKeyPolicy = allowGlobalKeys !== undefined || keyPreference !== undefined;
    const nextAllowGlobal = allowGlobalKeys !== undefined ? allowGlobalKeys : target.allowGlobalKeys;
    const nextKeyPreference = !nextAllowGlobal
      ? null
      : keyPreference !== undefined
        ? (keyPreference ?? KeyPreference.USER_FIRST)
        : (target.keyPreference ?? KeyPreference.USER_FIRST);

    await runUnscoped(() =>
      prisma.user.update({
        where: { id: userId },
        data: {
          ...(normalizedEmail !== undefined ? { email: normalizedEmail } : {}),
          ...(name !== undefined ? { name: name || effectiveEmail } : {}),
          ...(role !== undefined ? { role } : {}),
          ...(updatingKeyPolicy ? { allowGlobalKeys: nextAllowGlobal, keyPreference: nextKeyPreference } : {}),
          ...(disabled !== undefined ? { disabledAt: disabled ? new Date() : null } : {}),
        },
      }),
    );

    if (disabled === true) {
      await runWithUserId(userId, async () => {
        const unfinished = await prisma.job.findMany({
          where: { status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
          select: { id: true },
        });
        for (const job of unfinished) {
          await cancelJob(job.id);
        }
      });
    }

    revalidatePath("/admin");
    return null;
  },
);

/**
 * Resets a user's password directly, generates a fresh one-time invite link,
 * or revokes an unaccepted pending invite link.
 */
export const resetUserCredentials = adminAction(
  z.object({
    userId: z.string().min(1),
    password: z.string().min(8, "Use at least 8 characters.").optional(),
    revokeInvite: z.boolean().optional(),
  }),
  async ({ userId, password, revokeInvite }) => {
    const target = await runUnscoped(() => prisma.user.findUnique({ where: { id: userId } }));
    if (!target) throw new ActionError("User not found.");

    const passwordHash = password ? await hashPassword(password) : target.passwordHash;
    const invite = password || revokeInvite ? null : createInviteToken();

    await runUnscoped(() =>
      prisma.user.update({
        where: { id: userId },
        data: {
          passwordHash,
          inviteTokenHash: invite?.tokenHash ?? null,
          inviteExpiresAt: invite?.expiresAt ?? null,
        },
      }),
    );

    const invitePath = invite ? `/login/invite?token=${invite.token}` : null;
    const emailDelivery =
      invitePath && invite
        ? await sendInviteEmail({
            to: target.email,
            name: target.name,
            invitePath,
            expiresAt: invite.expiresAt,
          })
        : undefined;

    revalidatePath("/admin");
    return {
      invitePath,
      ...(emailDelivery ? { emailSent: emailDelivery.sent, emailError: emailDelivery.sent ? null : (emailDelivery.error ?? null) } : {}),
    };
  },
);

/**
 * Deletes a user account and all of their isolated records and settings.
 * Refuses to delete the last active `ADMIN`.
 */
export const deleteUser = adminAction(
  z.object({
    userId: z.string().min(1),
  }),
  async ({ userId }) => {
    const target = await runUnscoped(() => prisma.user.findUnique({ where: { id: userId } }));
    if (!target) throw new ActionError("User not found.");

    if (target.role === UserRole.ADMIN && target.disabledAt === null) {
      const otherAdmins = await countActiveAdmins(target.id);
      if (otherAdmins === 0) {
        throw new ActionError("You cannot delete the last active administrator.");
      }
    }

    await runWithUserId(userId, async () => {
      const unfinished = await prisma.job.findMany({
        where: { status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
        select: { id: true },
      });
      for (const job of unfinished) await cancelJob(job.id);
      await disconnectGoogle().catch(() => {});
    });

    await runUnscoped(() =>
      prisma.$transaction(async (tx) => {
        await tx.job.deleteMany({ where: { userId } });
        await tx.aiUsage.deleteMany({ where: { userId } });
        await tx.portalUsage.deleteMany({ where: { userId } });
        await tx.quotaSnapshot.deleteMany({ where: { userId } });
        await tx.posting.deleteMany({ where: { userId } });
        await tx.postingSearch.deleteMany({ where: { userId } });
        await tx.installedPortal.deleteMany({ where: { userId } });
        await tx.notificationChannel.deleteMany({ where: { userId } });
        await tx.claudePaste.deleteMany({ where: { userId } });
        await tx.agentCandidate.deleteMany({ where: { userId } });
        await tx.agentSearch.deleteMany({ where: { userId } });
        await tx.postingScore.deleteMany({ where: { userId } });
        await tx.startup.deleteMany({ where: { userId } });
        await tx.startupBlock.deleteMany({ where: { userId } });
        await tx.emailMessage.deleteMany({ where: { userId } });
        await tx.application.deleteMany({ where: { userId } });
        await tx.experience.deleteMany({ where: { userId } });
        await tx.project.deleteMany({ where: { userId } });
        await tx.skill.deleteMany({ where: { userId } });
        await tx.language.deleteMany({ where: { userId } });
        await tx.education.deleteMany({ where: { userId } });
        await tx.certification.deleteMany({ where: { userId } });
        await tx.publication.deleteMany({ where: { userId } });
        await tx.reference.deleteMany({ where: { userId } });
        await tx.customSection.deleteMany({ where: { userId } });
        await tx.profile.deleteMany({ where: { userId } });
        await tx.fact.deleteMany({ where: { userId } });
        await tx.profileField.deleteMany({ where: { userId } });
        await tx.theme.deleteMany({ where: { userId, builtIn: false } });
        await tx.setting.deleteMany({ where: { userId } });
        await tx.googleAccount.deleteMany({ where: { id: userId } });
        await tx.user.delete({ where: { id: userId } });
      }),
    );

    evictUserInstalledPortals(userId);
    await Promise.all([deleteAllBackups(userId), deleteAllDownloads(userId)]);

    revalidatePath("/admin");
    return null;
  },
);

const secretMutationSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("keep") }),
  z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
  z.object({ action: z.literal("clear") }),
]);

/**
 * Allows an administrator to directly set or clear a specific user's BYOK AI,
 * scoring, or job-search portal keys/fields without exposing stored plaintext keys.
 */
export const setUserApiKeys = adminAction(
  z.object({
    userId: z.string().min(1),
    aiProvider: z.enum(AiProvider).nullable().optional(),
    aiBaseUrl: z.string().trim().max(500).optional(),
    aiModel: z.string().trim().max(200).optional(),
    openrouterDataCollection: z.enum(OPENROUTER_DATA_COLLECTION).nullable().optional(),
    aiKey: secretMutationSchema.optional(),
    jsearchKey: secretMutationSchema.optional(),
    adzunaAppId: z.string().trim().max(200).optional(),
    adzunaKey: secretMutationSchema.optional(),
    portalKeys: z.record(z.string().max(40), z.record(z.string().max(40), secretMutationSchema)).optional(),
    portalFields: z.record(z.string().max(40), z.record(z.string().max(40), z.string().max(5000))).optional(),
    scorer: z.enum(SCORERS).nullable().optional(),
    openrouterScoringModel: z.string().trim().max(200).optional(),
    openrouterScoringDataCollection: z.enum(OPENROUTER_DATA_COLLECTION).nullable().optional(),
    typesafeKey: secretMutationSchema.optional(),
    decisionsKey: secretMutationSchema.optional(),
    openrouterScoringKey: secretMutationSchema.optional(),
  }),
  async (input) => {
    const {
      userId,
      aiProvider,
      aiBaseUrl,
      aiModel,
      openrouterDataCollection,
      aiKey,
      jsearchKey,
      adzunaAppId,
      adzunaKey,
      portalKeys,
      portalFields,
      scorer,
      openrouterScoringModel,
      openrouterScoringDataCollection,
      typesafeKey,
      decisionsKey,
      openrouterScoringKey,
    } = input;
    const target = await runUnscoped(() => prisma.user.findUnique({ where: { id: userId } }));
    if (!target) throw new ActionError("User not found.");

    const current = await loadUserSettings(userId);
    const nextPortalKeys: Record<string, Record<string, string>> = Object.fromEntries(
      Object.entries(current.portalKeysEnc).map(([pid, map]) => [pid, { ...map }]),
    );
    let portalKeysTouched = false;

    let nextJsearchEnc: string | null | undefined;
    if (jsearchKey !== undefined) {
      nextJsearchEnc = applySecretChange(JOB_SOURCE_KEY, nextPortalKeys.JSEARCH?.key ?? current.jsearchKeyEnc, jsearchKey);
      portalKeysTouched = true;
      if (nextJsearchEnc) nextPortalKeys.JSEARCH = { ...nextPortalKeys.JSEARCH, key: nextJsearchEnc };
      else if (nextPortalKeys.JSEARCH) {
        delete nextPortalKeys.JSEARCH.key;
        if (Object.keys(nextPortalKeys.JSEARCH).length === 0) delete nextPortalKeys.JSEARCH;
      }
    }

    let nextAdzunaEnc: string | null | undefined;
    if (adzunaKey !== undefined) {
      nextAdzunaEnc = applySecretChange(JOB_SOURCE_KEY, nextPortalKeys.ADZUNA?.key ?? current.adzunaKeyEnc, adzunaKey);
      portalKeysTouched = true;
      if (nextAdzunaEnc) nextPortalKeys.ADZUNA = { ...nextPortalKeys.ADZUNA, key: nextAdzunaEnc };
      else if (nextPortalKeys.ADZUNA) {
        delete nextPortalKeys.ADZUNA.key;
        if (Object.keys(nextPortalKeys.ADZUNA).length === 0) delete nextPortalKeys.ADZUNA;
      }
    }

    if (portalKeys) {
      portalKeysTouched = true;
      for (const [pid, fields] of Object.entries(portalKeys)) {
        const existingMap = { ...(nextPortalKeys[pid] ?? {}) };
        for (const [fieldName, change] of Object.entries(fields)) {
          const fallback =
            pid === "JSEARCH" && fieldName === "key"
              ? current.jsearchKeyEnc
              : pid === "ADZUNA" && fieldName === "key"
                ? current.adzunaKeyEnc
                : null;
          const stored = applySecretChange(JOB_SOURCE_KEY, existingMap[fieldName] ?? fallback, change);
          if (stored) existingMap[fieldName] = stored;
          else delete existingMap[fieldName];
          if (pid === "JSEARCH" && fieldName === "key") nextJsearchEnc = stored;
          if (pid === "ADZUNA" && fieldName === "key") nextAdzunaEnc = stored;
        }
        if (Object.keys(existingMap).length > 0) nextPortalKeys[pid] = existingMap;
        else delete nextPortalKeys[pid];
      }
    }

    let nextPortals: SavedPortals | undefined;
    if (adzunaAppId !== undefined || portalFields !== undefined) {
      const base: SavedPortals = current.portals ? { ...current.portals } : (portalsFromLegacy(current)?.portals ?? {});
      nextPortals = { ...base };
      if (adzunaAppId !== undefined) {
        const prev = nextPortals.ADZUNA ?? { on: false, fields: {}, acceptedAt: null };
        const fields = { ...prev.fields };
        if (adzunaAppId) fields.appId = adzunaAppId;
        else delete fields.appId;
        nextPortals.ADZUNA = { ...prev, fields };
      }
      if (portalFields) {
        for (const [pid, fields] of Object.entries(portalFields)) {
          const prev = nextPortals[pid] ?? { on: false, fields: {}, acceptedAt: null };
          const merged = { ...prev.fields };
          for (const [fname, val] of Object.entries(fields)) {
            const trimmed = val.trim();
            if (trimmed) merged[fname] = trimmed;
            else delete merged[fname];
          }
          nextPortals[pid] = { ...prev, fields: merged };
        }
      }
    }

    // When setting an AI key for a user with no saved provider, infer a sensible hosted provider so BYOK works immediately.
    const inferredProvider =
      aiProvider !== undefined
        ? aiProvider
        : aiKey?.action === "set" && current.provider === null
          ? aiKey.value.startsWith("sk-ant-")
            ? AiProvider.ANTHROPIC
            : AiProvider.OPENAI
          : undefined;

    await saveUserSettings(userId, {
      ...(inferredProvider !== undefined ? { provider: inferredProvider } : {}),
      ...(aiBaseUrl !== undefined ? { baseUrl: aiBaseUrl || null } : {}),
      ...(aiModel !== undefined ? { model: aiModel || null } : {}),
      ...(openrouterDataCollection !== undefined ? { openrouterDataCollection } : {}),
      ...(aiKey !== undefined && aiKey.action !== "keep" ? { apiKeyEnc: applyApiKeyChange(current.apiKeyEnc, aiKey) } : {}),
      ...(nextJsearchEnc !== undefined ? { jsearchKeyEnc: nextJsearchEnc } : {}),
      ...(adzunaAppId !== undefined ? { adzunaAppId: adzunaAppId || null } : {}),
      ...(nextAdzunaEnc !== undefined ? { adzunaKeyEnc: nextAdzunaEnc } : {}),
      ...(portalKeysTouched ? { portalKeysEnc: nextPortalKeys } : {}),
      ...(nextPortals ? { portals: nextPortals } : {}),
      ...(scorer !== undefined ? { scorer } : {}),
      ...(openrouterScoringModel !== undefined ? { openrouterScoringModel: openrouterScoringModel || null } : {}),
      ...(openrouterScoringDataCollection !== undefined ? { openrouterScoringDataCollection } : {}),
      ...(typesafeKey !== undefined
        ? { typesafeKeyEnc: applySecretChange(TYPESAFE_KEY, current.typesafeKeyEnc, typesafeKey) }
        : {}),
      ...(decisionsKey !== undefined
        ? { decisionsKeyEnc: applySecretChange(DECISIONS_KEY, current.decisionsKeyEnc, decisionsKey) }
        : {}),
      ...(openrouterScoringKey !== undefined
        ? { openrouterScoringKeyEnc: applySecretChange(OPENROUTER_SCORING_KEY, current.openrouterScoringKeyEnc, openrouterScoringKey) }
        : {}),
    });

    revalidatePath("/admin");
    return null;
  },
);

/**
 * Updates the instance-wide global AI configuration, OpenRouter privacy options,
 * multi-portal job-search configuration/keys, scoring configuration/keys, and
 * default `keyPreference` (`USER_FIRST` vs `GLOBAL_FIRST`).
 */
export const saveGlobalKeySettings = adminAction(
  z.object({
    keyPreference: z.enum(KeyPreference).optional(),
    aiProvider: z.enum(AiProvider).optional(),
    aiBaseUrl: z.string().trim().max(500).optional(),
    aiModel: z.string().trim().max(200).optional(),
    aiTimeoutSeconds: z.number().int().min(AI_TIMEOUT_LIMITS.min).max(AI_TIMEOUT_LIMITS.max).nullable().optional(),
    openrouterDataCollection: z.enum(OPENROUTER_DATA_COLLECTION).optional(),
    aiKey: secretMutationSchema.optional(),
    jobSource: z.enum([...JOB_SOURCES, "OFF"]).optional(),
    jsearchHost: z.enum(JSEARCH_HOSTS).optional(),
    jsearchKey: secretMutationSchema.optional(),
    adzunaAppId: z.string().trim().max(200).optional(),
    adzunaKey: secretMutationSchema.optional(),
    arbeitsagenturAccepted: z.boolean().optional(),
    portals: z
      .record(
        z.string().max(40),
        z.object({
          on: z.boolean().optional(),
          fields: z.record(z.string().max(40), z.string().max(5000)).optional(),
          acceptConsent: z.boolean().optional(),
        }),
      )
      .optional(),
    portalKeys: z.record(z.string().max(40), z.record(z.string().max(40), secretMutationSchema)).optional(),
    scorer: z.enum(SCORERS).nullable().optional(),
    openrouterScoringModel: z.string().trim().max(200).optional(),
    openrouterScoringDataCollection: z.enum(OPENROUTER_DATA_COLLECTION).optional(),
    typesafeKey: secretMutationSchema.optional(),
    decisionsKey: secretMutationSchema.optional(),
    openrouterScoringKey: secretMutationSchema.optional(),
  }),
  async (input) => {
    const current = await loadGlobalSettings();
    const nextPortalKeys: Record<string, Record<string, string>> = Object.fromEntries(
      Object.entries(current.portalKeysEnc).map(([pid, map]) => [pid, { ...map }]),
    );
    let portalKeysTouched = false;

    let nextJsearchEnc: string | null | undefined;
    if (input.jsearchKey !== undefined) {
      nextJsearchEnc = applySecretChange(JOB_SOURCE_KEY, nextPortalKeys.JSEARCH?.key ?? current.jsearchKeyEnc, input.jsearchKey);
      portalKeysTouched = true;
      if (nextJsearchEnc) nextPortalKeys.JSEARCH = { ...nextPortalKeys.JSEARCH, key: nextJsearchEnc };
      else if (nextPortalKeys.JSEARCH) {
        delete nextPortalKeys.JSEARCH.key;
        if (Object.keys(nextPortalKeys.JSEARCH).length === 0) delete nextPortalKeys.JSEARCH;
      }
    }

    let nextAdzunaEnc: string | null | undefined;
    if (input.adzunaKey !== undefined) {
      nextAdzunaEnc = applySecretChange(JOB_SOURCE_KEY, nextPortalKeys.ADZUNA?.key ?? current.adzunaKeyEnc, input.adzunaKey);
      portalKeysTouched = true;
      if (nextAdzunaEnc) nextPortalKeys.ADZUNA = { ...nextPortalKeys.ADZUNA, key: nextAdzunaEnc };
      else if (nextPortalKeys.ADZUNA) {
        delete nextPortalKeys.ADZUNA.key;
        if (Object.keys(nextPortalKeys.ADZUNA).length === 0) delete nextPortalKeys.ADZUNA;
      }
    }

    if (input.portalKeys) {
      portalKeysTouched = true;
      for (const [pid, fields] of Object.entries(input.portalKeys)) {
        const existingMap = { ...(nextPortalKeys[pid] ?? {}) };
        for (const [fieldName, change] of Object.entries(fields)) {
          const fallback =
            pid === "JSEARCH" && fieldName === "key"
              ? current.jsearchKeyEnc
              : pid === "ADZUNA" && fieldName === "key"
                ? current.adzunaKeyEnc
                : null;
          const stored = applySecretChange(JOB_SOURCE_KEY, existingMap[fieldName] ?? fallback, change);
          if (stored) existingMap[fieldName] = stored;
          else delete existingMap[fieldName];
          if (pid === "JSEARCH" && fieldName === "key") nextJsearchEnc = stored;
          if (pid === "ADZUNA" && fieldName === "key") nextAdzunaEnc = stored;
        }
        if (Object.keys(existingMap).length > 0) nextPortalKeys[pid] = existingMap;
        else delete nextPortalKeys[pid];
      }
    }

    const portalsInputGiven =
      input.portals !== undefined ||
      input.arbeitsagenturAccepted !== undefined ||
      (current.portals !== null && (input.jobSource !== undefined || input.jsearchHost !== undefined || input.adzunaAppId !== undefined));

    let nextPortals: SavedPortals | undefined;
    let nextBaAcceptedAt: string | null | undefined;

    if (portalsInputGiven) {
      const base: SavedPortals = current.portals
        ? Object.fromEntries(Object.entries(current.portals).map(([id, p]) => [id, { ...p, fields: { ...p.fields } }]))
        : (portalsFromLegacy(current)?.portals ?? {
            JSEARCH: { on: false, fields: { host: current.jsearchHost }, acceptedAt: null },
            ADZUNA: { on: false, fields: current.adzunaAppId ? { appId: current.adzunaAppId } : {}, acceptedAt: null },
            FREEHIRE: { on: false, fields: {}, acceptedAt: null },
            ARBEITSAGENTUR: { on: false, fields: {}, acceptedAt: current.arbeitsagenturAcceptedAt },
          });

      if (input.jobSource !== undefined && input.portals === undefined) {
        for (const id of JOB_SOURCES) {
          const prev = base[id] ?? { on: false, fields: {}, acceptedAt: null };
          base[id] = { ...prev, on: input.jobSource === id };
        }
      }

      if (input.jsearchHost !== undefined) {
        const prev = base.JSEARCH ?? { on: false, fields: {}, acceptedAt: null };
        base.JSEARCH = { ...prev, fields: { ...prev.fields, host: input.jsearchHost } };
      }

      if (input.adzunaAppId !== undefined) {
        const prev = base.ADZUNA ?? { on: false, fields: {}, acceptedAt: null };
        const fields = { ...prev.fields };
        if (input.adzunaAppId) fields.appId = input.adzunaAppId;
        else delete fields.appId;
        base.ADZUNA = { ...prev, fields };
      }

      if (input.arbeitsagenturAccepted !== undefined) {
        const prev = base.ARBEITSAGENTUR ?? { on: false, fields: {}, acceptedAt: null };
        const acceptedAt = input.arbeitsagenturAccepted ? (prev.acceptedAt ?? new Date().toISOString()) : null;
        base.ARBEITSAGENTUR = { ...prev, acceptedAt, on: input.arbeitsagenturAccepted ? prev.on : false };
        nextBaAcceptedAt = acceptedAt;
      }

      if (input.portals) {
        for (const [id, patch] of Object.entries(input.portals)) {
          const prev = base[id] ?? { on: false, fields: {}, acceptedAt: null };
          const fields = { ...prev.fields };
          if (patch.fields) {
            for (const [fname, fval] of Object.entries(patch.fields)) {
              const trimmed = fval.trim();
              if (trimmed) fields[fname] = trimmed;
              else delete fields[fname];
            }
          }
          const acceptedAt =
            patch.acceptConsent === true
              ? (prev.acceptedAt ?? new Date().toISOString())
              : patch.acceptConsent === false
                ? null
                : prev.acceptedAt;
          const nextOn = patch.on !== undefined ? patch.on : prev.on;
          if (id === "ARBEITSAGENTUR" && nextOn && !acceptedAt) {
            throw new ActionError("Tick “I understand” under the Bundesagentur für Arbeit note before enabling it.");
          }
          base[id] = { on: nextOn, fields, acceptedAt };
          if (id === "ARBEITSAGENTUR") nextBaAcceptedAt = acceptedAt;
        }
      }

      nextPortals = base;
    }

    await saveGlobalSettings({
      ...(input.keyPreference !== undefined ? { keyPreference: input.keyPreference } : {}),
      ...(input.aiProvider !== undefined ? { provider: input.aiProvider } : {}),
      ...(input.aiBaseUrl !== undefined ? { baseUrl: input.aiBaseUrl || null } : {}),
      ...(input.aiModel !== undefined ? { model: input.aiModel || null } : {}),
      ...(input.aiTimeoutSeconds !== undefined ? { aiTimeoutSeconds: input.aiTimeoutSeconds } : {}),
      ...(input.openrouterDataCollection !== undefined ? { openrouterDataCollection: input.openrouterDataCollection } : {}),
      ...(input.aiKey !== undefined && input.aiKey.action !== "keep" ? { apiKeyEnc: applyApiKeyChange(current.apiKeyEnc, input.aiKey) } : {}),
      ...(input.jobSource !== undefined ? { jobSource: input.jobSource } : {}),
      ...(input.jsearchHost !== undefined ? { jsearchHost: input.jsearchHost } : {}),
      ...(nextJsearchEnc !== undefined ? { jsearchKeyEnc: nextJsearchEnc } : {}),
      ...(input.adzunaAppId !== undefined ? { adzunaAppId: input.adzunaAppId || null } : {}),
      ...(nextAdzunaEnc !== undefined ? { adzunaKeyEnc: nextAdzunaEnc } : {}),
      ...(nextBaAcceptedAt !== undefined ? { arbeitsagenturAcceptedAt: nextBaAcceptedAt } : {}),
      ...(portalKeysTouched ? { portalKeysEnc: nextPortalKeys } : {}),
      ...(nextPortals ? { portals: nextPortals } : {}),
      ...(input.scorer !== undefined ? { scorer: input.scorer } : {}),
      ...(input.openrouterScoringModel !== undefined ? { openrouterScoringModel: input.openrouterScoringModel || null } : {}),
      ...(input.openrouterScoringDataCollection !== undefined ? { openrouterScoringDataCollection: input.openrouterScoringDataCollection } : {}),
      ...(input.typesafeKey !== undefined
        ? { typesafeKeyEnc: applySecretChange(TYPESAFE_KEY, current.typesafeKeyEnc, input.typesafeKey) }
        : {}),
      ...(input.decisionsKey !== undefined
        ? { decisionsKeyEnc: applySecretChange(DECISIONS_KEY, current.decisionsKeyEnc, input.decisionsKey) }
        : {}),
      ...(input.openrouterScoringKey !== undefined
        ? { openrouterScoringKeyEnc: applySecretChange(OPENROUTER_SCORING_KEY, current.openrouterScoringKeyEnc, input.openrouterScoringKey) }
        : {}),
    });

    revalidatePath("/admin");
    revalidatePath("/settings");
    return null;
  },
);

const ADMIN_TEST_TIMEOUT_MS = 60_000;

/** Tests the instance-wide global AI provider (`userId = ""`) and records `aiTest` globally. */
export const testGlobalAiConnection = adminAction(z.object({}), async () => {
  const globalSaved = await loadGlobalSettings();
  const resolved = resolveAiConfig(globalSaved, env);
  const tested = {
    at: new Date().toISOString(),
    provider: resolved.provider,
    baseUrl: resolved.baseUrl,
    model: resolved.model ?? "",
  };
  try {
    const provider = createProvider({ ...resolved, timeoutMs: Math.min(resolved.timeoutMs, ADMIN_TEST_TIMEOUT_MS) });
    const { model, latencyMs } = await provider.test();
    const seconds = Math.round(latencyMs / 100) / 10;
    await saveGlobalSettings({ aiTest: { ...tested, ok: true, seconds, error: null } });
    revalidatePath("/admin");
    return { connected: true as const, model, seconds, at: tested.at };
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    await saveGlobalSettings({ aiTest: { ...tested, ok: false, seconds: null, error: error.message } });
    revalidatePath("/admin");
    return { connected: false as const, message: error.message, at: tested.at };
  }
});

/** Tests a global scoring model (`userId = ""`). */
export const testGlobalScoringModel = adminAction(z.object({ scorer: z.enum(SCORERS) }), async ({ scorer }) =>
  runUnscoped(() => testScorer(scorer, ADMIN_TEST_TIMEOUT_MS)),
);

/** Tests a global job-search portal (`userId = ""`). */
export const testGlobalPortal = adminAction(z.object({ portal: sourceIdSchema }), async ({ portal }) => {
  const [globalSaved, globalInstalled] = await runUnscoped(() =>
    Promise.all([loadGlobalSettings(), loadInstalledPortals()]),
  );
  const config = resolveJobSearchConfig(globalSaved, env, undefined, globalInstalled);
  const started = performance.now();
  try {
    await testSource(portal, credentialsFor(config, portal), requestContext(portal));
    return { connected: true as const, seconds: Math.round((performance.now() - started) / 100) / 10 };
  } catch (error) {
    if (error instanceof JobSearchError) return { connected: false as const, message: error.message };
    throw error;
  }
});

/** Triggers an immediate GitHub release check from `/admin`. */
export const checkAdminUpdates = adminAction(z.object({}), async () => {
  const result = await checkForUpdate();
  revalidatePath("/admin");
  revalidatePath("/", "layout");
  return result.status === "newer" ? result : { status: result.status };
});

const quotaPatchSchema = z.object({
  aiDailyTokens: z.number().int().min(1).max(1_000_000_000).nullable().optional(),
  aiMonthlyTokens: z.number().int().min(1).max(1_000_000_000).nullable().optional(),
  scoringDailyCalls: z.number().int().min(1).max(1_000_000_000).nullable().optional(),
  scoringMonthlyCalls: z.number().int().min(1).max(1_000_000_000).nullable().optional(),
  portalDailySearches: z.number().int().min(1).max(1_000_000_000).nullable().optional(),
  portalMonthlySearches: z.number().int().min(1).max(1_000_000_000).nullable().optional(),
});

/**
 * Updates global server pool caps (`globalPoolQuotas`) and default per-user
 * shared-key allowances (`defaultUserShareQuotas`) in global settings (`userId = ""`).
 */
export const saveGlobalQuotaPolicies = adminAction(
  z.object({
    globalPoolQuotas: quotaPatchSchema.nullable().optional(),
    defaultUserShareQuotas: quotaPatchSchema.nullable().optional(),
  }),
  async ({ globalPoolQuotas, defaultUserShareQuotas }) => {
    const current = await loadGlobalSettings();
    const nextPool =
      globalPoolQuotas === undefined
        ? current.globalPoolQuotas
        : globalPoolQuotas === null
          ? null
          : quotaPolicySchema.parse({ ...(current.globalPoolQuotas ?? {}), ...globalPoolQuotas });
    const nextShare =
      defaultUserShareQuotas === undefined
        ? current.defaultUserShareQuotas
        : defaultUserShareQuotas === null
          ? null
          : quotaPolicySchema.parse({ ...(current.defaultUserShareQuotas ?? {}), ...defaultUserShareQuotas });

    await saveGlobalSettings({
      globalPoolQuotas: hasAnyQuotaCap(nextPool) ? nextPool : null,
      defaultUserShareQuotas: hasAnyQuotaCap(nextShare) ? nextShare : null,
    });

    revalidatePath("/admin");
    revalidatePath("/usage");
    revalidatePath("/settings");
    return null;
  },
);

/**
 * Sets or clears a custom per-user shared-key quota override (`User.globalQuotaOverride`).
 * When cleared or when all fields are null, the user inherits `defaultUserShareQuotas`.
 */
export const setUserQuotaOverride = adminAction(
  z.object({
    userId: z.string().min(1),
    override: quotaPatchSchema.nullable(),
  }),
  async ({ userId, override }) => {
    const target = await runUnscoped(() => prisma.user.findUnique({ where: { id: userId } }));
    if (!target) throw new ActionError("User not found.");

    const parsed = override ? quotaPolicySchema.parse(override) : null;
    await runUnscoped(() =>
      prisma.user.update({
        where: { id: userId },
        data: {
          globalQuotaOverride: hasAnyQuotaCap(parsed) ? (parsed as Prisma.InputJsonValue) : Prisma.DbNull,
        },
      }),
    );

    revalidatePath("/admin");
    revalidatePath("/usage");
    revalidatePath("/settings");
    return null;
  },
);

const secretInputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("keep") }),
  z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
  z.object({ action: z.literal("clear") }),
]);

/**
 * Updates centralized instance settings (`userId = ""`): Google OAuth client,
 * encrypted invite/password-reset SMTP, nightly backups, job retention, update
 * checks, and usage telemetry. Secret values never return to the browser.
 */
export const saveAdminInstanceSettings = adminAction(
  z.object({
    googleClientId: z.string().trim().max(300).optional(),
    googleClientSecret: secretInputSchema.optional(),
    smtpHost: z.string().trim().max(255).optional(),
    smtpPort: z.number().int().min(1).max(65535).nullable().optional(),
    smtpUser: z.string().trim().max(255).optional(),
    smtpPass: secretInputSchema.optional(),
    smtpFrom: z.string().trim().max(320).optional(),
    nightlyBackup: z.boolean().optional(),
    jobRetentionHours: z.number().refine(isJobRetention, "Choose a supported retention period.").optional(),
    updateCheck: z.boolean().optional(),
    usagePingChoice: z.enum(["on", "off"]).optional(),
  }),
  async (input) => {
    if (input.usagePingChoice !== undefined && env.DOSSIER_TELEMETRY) {
      throw new ActionError(`DOSSIER_TELEMETRY=${env.DOSSIER_TELEMETRY} is set on the server, so it decides. Change it there.`);
    }

    const current = await loadGlobalSettings();
    const beforeGoogle = await loadGoogleClientConfig();

    await saveGlobalSettings({
      ...(input.googleClientId !== undefined ? { googleClientId: input.googleClientId || null } : {}),
      ...(input.googleClientSecret !== undefined
        ? { googleClientSecretEnc: applySecretChange(GOOGLE_CLIENT_SECRET, current.googleClientSecretEnc, input.googleClientSecret) }
        : {}),
      ...(input.smtpHost !== undefined ? { smtpHost: input.smtpHost || null } : {}),
      ...(input.smtpPort !== undefined ? { smtpPort: input.smtpPort } : {}),
      ...(input.smtpUser !== undefined ? { smtpUser: input.smtpUser || null } : {}),
      ...(input.smtpPass !== undefined
        ? { smtpPassEnc: applySecretChange(SMTP_KEY, current.smtpPassEnc, input.smtpPass) }
        : {}),
      ...(input.smtpFrom !== undefined ? { smtpFrom: input.smtpFrom || null } : {}),
      ...(input.nightlyBackup !== undefined ? { nightlyBackup: input.nightlyBackup } : {}),
      ...(input.jobRetentionHours !== undefined ? { jobRetentionHours: input.jobRetentionHours } : {}),
      ...(input.updateCheck !== undefined ? { updateCheck: input.updateCheck } : {}),
    });

    if (input.usagePingChoice !== undefined) {
      await saveUsagePingChoice(input.usagePingChoice);
    }

    const afterGoogle = await loadGoogleClientConfig();
    if (beforeGoogle.id && beforeGoogle.id !== afterGoogle.id) {
      await disconnectGoogle().catch(() => {});
    }

    const smtp = (await loadInviteSmtpConfig()).view;
    revalidatePath("/admin");
    revalidatePath("/settings");
    revalidatePath("/login");
    revalidatePath("/", "layout");
    return {
      googleClient: { id: afterGoogle.id, idState: afterGoogle.idState, secretState: afterGoogle.secretState },
      smtp,
    };
  },
);

/** Sends a test email using the active invite/password-reset SMTP configuration. */
export const testInviteSmtp = adminAction(
  z.object({
    to: z.string().trim().email("Enter a valid recipient email address."),
  }),
  async ({ to }) => {
    const result = await sendTestInviteEmail({ to });
    if (!result.sent) {
      throw new ActionError(
        result.error ??
          (result.reason === "not-configured"
            ? "Save an SMTP host and sender address first."
            : "Couldn't send the test email."),
      );
    }
    return { sent: true as const, to: to.trim() };
  },
);

/**
 * Increments `User.sessionVersion` to immediately invalidate all active browser
 * sessions, print tokens, and MCP OAuth tokens for `userId` without changing their password.
 */
export const revokeUserSessions = adminAction(
  z.object({
    userId: z.string().min(1),
  }),
  async ({ userId }) => {
    const target = await runUnscoped(() => prisma.user.findUnique({ where: { id: userId }, select: { id: true } }));
    if (!target) throw new ActionError("User not found.");

    const updated = await runUnscoped(() =>
      prisma.user.update({
        where: { id: userId },
        data: { sessionVersion: { increment: 1 } },
        select: { sessionVersion: true },
      }),
    );

    revalidatePath("/admin");
    return { sessionVersion: updated.sessionVersion };
  },
);

/** Cancels a queued or running background job across any user's scope. */
export const adminCancelJob = adminAction(
  z.object({
    jobId: z.string().min(1),
  }),
  async ({ jobId }) => {
    const job = await runUnscoped(() =>
      prisma.job.findUnique({ where: { id: jobId }, select: { id: true, userId: true } }),
    );
    if (!job) throw new ActionError("Job not found.");

    await runWithUserId(job.userId, () => cancelJob(job.id));
    revalidatePath("/admin");
    return null;
  },
);

/** Retries a failed background job across any user's scope. */
export const adminRetryJob = adminAction(
  z.object({
    jobId: z.string().min(1),
  }),
  async ({ jobId }) => {
    const job = await runUnscoped(() =>
      prisma.job.findUnique({ where: { id: jobId }, select: { id: true, userId: true } }),
    );
    if (!job) throw new ActionError("Job not found.");

    const retried = await runWithUserId(job.userId, () => retryJob(job.id));
    if (!retried) throw new ActionError("Only a failed job can be retried.");
    revalidatePath("/admin");
    return null;
  },
);

/** Clears a specific IP/global login throttle entry or all throttle entries. */
export const clearLoginThrottle = adminAction(
  z.object({
    key: z.string().min(1).optional(),
    all: z.boolean().optional(),
  }),
  async ({ key, all }) => {
    if (!all && !key) throw new ActionError("Choose a lockout entry to clear.");
    const { count } = await runUnscoped(() =>
      all ? prisma.loginThrottle.deleteMany() : prisma.loginThrottle.deleteMany({ where: { key } }),
    );
    revalidatePath("/admin");
    return { cleared: count };
  },
);

/** Triggers an immediate manual backup for one user or all active users. */
export const runBackupNow = adminAction(
  z.object({
    userId: z.string().min(1).optional(),
  }),
  async ({ userId }) => {
    const now = new Date();
    if (userId) {
      const target = await runUnscoped(() =>
        prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, role: true, allowGlobalKeys: true, keyPreference: true },
        }),
      );
      if (!target) throw new ActionError("User not found.");
      const file = await runWithUserId(
        target.id,
        () => writeBackup("manual", now, target.id),
        { role: target.role, allowGlobalKeys: target.allowGlobalKeys, keyPreference: target.keyPreference },
      );
      revalidatePath("/admin");
      return { written: 1, files: [{ userId: target.id, file }] };
    }

    const activeUsers = await runUnscoped(() =>
      prisma.user.findMany({
        where: { disabledAt: null },
        select: { id: true, role: true, allowGlobalKeys: true, keyPreference: true },
      }),
    );
    const files: Array<{ userId: string; file: string }> = [];
    for (const u of activeUsers) {
      const file = await runWithUserId(
        u.id,
        () => writeBackup("manual", now, u.id),
        { role: u.role, allowGlobalKeys: u.allowGlobalKeys, keyPreference: u.keyPreference },
      );
      files.push({ userId: u.id, file });
    }
    revalidatePath("/admin");
    return { written: files.length, files };
  },
);
