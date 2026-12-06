"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { AiProvider, JobStatus, KeyPreference, UserRole } from "@/generated/prisma/enums";
import { ActionError, adminAction } from "@/lib/action";
import { applyApiKeyChange } from "@/lib/ai/api-key";
import { createInviteToken } from "@/lib/auth/invite";
import { sendInviteEmail } from "@/lib/auth/invite-email";
import { hashPassword } from "@/lib/auth/password-hash";
import { runUnscoped, runWithUserId } from "@/lib/auth/user-context";
import { deleteAllBackups } from "@/lib/backups";
import { disconnectGoogle } from "@/lib/google/account";
import { JOB_SOURCES, JSEARCH_HOSTS } from "@/lib/job-search/search";
import { cancelJob } from "@/lib/jobs/runner";
import { deleteAllDownloads } from "@/lib/jobs/zip-pdfs";
import { evictUserInstalledPortals } from "@/lib/portals/installed";
import { prisma } from "@/lib/prisma";
import { SCORERS } from "@/lib/scoring/scorers";
import { applySecretChange, DECISIONS_KEY, JOB_SOURCE_KEY, OPENROUTER_SCORING_KEY, TYPESAFE_KEY } from "@/lib/secrets";
import { loadGlobalSettings, loadUserSettings, saveGlobalSettings, saveUserSettings } from "@/lib/settings-data";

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

/**
 * Allows an administrator to directly set or clear a specific user's BYOK AI or
 * job-search keys without exposing stored plaintext keys.
 */
export const setUserApiKeys = adminAction(
  z.object({
    userId: z.string().min(1),
    aiProvider: z.enum(AiProvider).optional(),
    aiKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
    jsearchKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
    adzunaAppId: z.string().trim().max(200).optional(),
    adzunaKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
    scorer: z.enum(SCORERS).nullable().optional(),
    openrouterScoringModel: z.string().trim().max(200).optional(),
    typesafeKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
    decisionsKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
    openrouterScoringKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
  }),
  async ({ userId, aiProvider, aiKey, jsearchKey, adzunaAppId, adzunaKey, scorer, openrouterScoringModel, typesafeKey, decisionsKey, openrouterScoringKey }) => {
    const target = await runUnscoped(() => prisma.user.findUnique({ where: { id: userId } }));
    if (!target) throw new ActionError("User not found.");

    const current = await loadUserSettings(userId);
    const nextJsearchEnc =
      jsearchKey !== undefined ? applySecretChange(JOB_SOURCE_KEY, current.portalKeysEnc.JSEARCH?.key ?? current.jsearchKeyEnc, jsearchKey) : undefined;
    const nextAdzunaEnc =
      adzunaKey !== undefined ? applySecretChange(JOB_SOURCE_KEY, current.portalKeysEnc.ADZUNA?.key ?? current.adzunaKeyEnc, adzunaKey) : undefined;
    const nextPortalKeys = { ...current.portalKeysEnc };
    if (nextJsearchEnc !== undefined) {
      if (nextJsearchEnc) nextPortalKeys.JSEARCH = { ...nextPortalKeys.JSEARCH, key: nextJsearchEnc };
      else delete nextPortalKeys.JSEARCH;
    }
    if (nextAdzunaEnc !== undefined) {
      if (nextAdzunaEnc) nextPortalKeys.ADZUNA = { ...nextPortalKeys.ADZUNA, key: nextAdzunaEnc };
      else delete nextPortalKeys.ADZUNA;
    }
    const nextPortals =
      current.portals && adzunaAppId !== undefined
        ? {
            ...current.portals,
            ADZUNA: {
              ...(current.portals.ADZUNA ?? { on: false, fields: {}, acceptedAt: null }),
              fields: { ...(current.portals.ADZUNA?.fields ?? {}), ...(adzunaAppId ? { appId: adzunaAppId } : { appId: "" }) },
            },
          }
        : undefined;

    await saveUserSettings(userId, {
      ...(aiProvider !== undefined ? { provider: aiProvider } : {}),
      ...(aiKey !== undefined ? { apiKeyEnc: applyApiKeyChange(current.apiKeyEnc, aiKey) } : {}),
      ...(nextJsearchEnc !== undefined ? { jsearchKeyEnc: nextJsearchEnc } : {}),
      ...(adzunaAppId !== undefined ? { adzunaAppId: adzunaAppId || null } : {}),
      ...(nextAdzunaEnc !== undefined ? { adzunaKeyEnc: nextAdzunaEnc } : {}),
      ...(nextJsearchEnc !== undefined || nextAdzunaEnc !== undefined ? { portalKeysEnc: nextPortalKeys } : {}),
      ...(nextPortals ? { portals: nextPortals } : {}),
      ...(scorer !== undefined ? { scorer } : {}),
      ...(openrouterScoringModel !== undefined ? { openrouterScoringModel: openrouterScoringModel || null } : {}),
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
 * Updates the instance-wide global AI configuration, global job-search keys,
 * and default `keyPreference` (`USER_FIRST` vs `GLOBAL_FIRST`).
 */
export const saveGlobalKeySettings = adminAction(
  z.object({
    keyPreference: z.enum(KeyPreference).optional(),
    aiProvider: z.enum(AiProvider).optional(),
    aiBaseUrl: z.string().trim().max(500).optional(),
    aiModel: z.string().trim().max(200).optional(),
    aiKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
    jobSource: z.enum([...JOB_SOURCES, "OFF"]).optional(),
    jsearchHost: z.enum(JSEARCH_HOSTS).optional(),
    jsearchKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
    adzunaAppId: z.string().trim().max(200).optional(),
    adzunaKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
    scorer: z.enum(SCORERS).nullable().optional(),
    openrouterScoringModel: z.string().trim().max(200).optional(),
    typesafeKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
    decisionsKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
    openrouterScoringKey: z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("set"), value: z.string().trim().min(1).max(1000) }),
        z.object({ action: z.literal("clear") }),
      ])
      .optional(),
  }),
  async (input) => {
    const current = await loadGlobalSettings();
    const nextJsearchEnc =
      input.jsearchKey !== undefined ? applySecretChange(JOB_SOURCE_KEY, current.portalKeysEnc.JSEARCH?.key ?? current.jsearchKeyEnc, input.jsearchKey) : undefined;
    const nextAdzunaEnc =
      input.adzunaKey !== undefined ? applySecretChange(JOB_SOURCE_KEY, current.portalKeysEnc.ADZUNA?.key ?? current.adzunaKeyEnc, input.adzunaKey) : undefined;
    const nextPortalKeys = { ...current.portalKeysEnc };
    if (nextJsearchEnc !== undefined) {
      if (nextJsearchEnc) nextPortalKeys.JSEARCH = { ...nextPortalKeys.JSEARCH, key: nextJsearchEnc };
      else delete nextPortalKeys.JSEARCH;
    }
    if (nextAdzunaEnc !== undefined) {
      if (nextAdzunaEnc) nextPortalKeys.ADZUNA = { ...nextPortalKeys.ADZUNA, key: nextAdzunaEnc };
      else delete nextPortalKeys.ADZUNA;
    }
    const nextPortals =
      current.portals && (input.jobSource !== undefined || input.jsearchHost !== undefined || input.adzunaAppId !== undefined)
        ? Object.fromEntries(
            JOB_SOURCES.map((id) => {
              const existing = current.portals?.[id] ?? { on: false, fields: {}, acceptedAt: null };
              const fields = { ...existing.fields };
              if (id === "JSEARCH" && input.jsearchHost !== undefined) fields.host = input.jsearchHost;
              if (id === "ADZUNA" && input.adzunaAppId !== undefined) {
                if (input.adzunaAppId) fields.appId = input.adzunaAppId;
                else delete fields.appId;
              }
              return [id, { ...existing, on: input.jobSource !== undefined ? input.jobSource === id : existing.on, fields }];
            }),
          )
        : undefined;

    await saveGlobalSettings({
      ...(input.keyPreference !== undefined ? { keyPreference: input.keyPreference } : {}),
      ...(input.aiProvider !== undefined ? { provider: input.aiProvider } : {}),
      ...(input.aiBaseUrl !== undefined ? { baseUrl: input.aiBaseUrl || null } : {}),
      ...(input.aiModel !== undefined ? { model: input.aiModel || null } : {}),
      ...(input.aiKey !== undefined ? { apiKeyEnc: applyApiKeyChange(current.apiKeyEnc, input.aiKey) } : {}),
      ...(input.jobSource !== undefined ? { jobSource: input.jobSource } : {}),
      ...(input.jsearchHost !== undefined ? { jsearchHost: input.jsearchHost } : {}),
      ...(nextJsearchEnc !== undefined ? { jsearchKeyEnc: nextJsearchEnc } : {}),
      ...(input.adzunaAppId !== undefined ? { adzunaAppId: input.adzunaAppId || null } : {}),
      ...(nextAdzunaEnc !== undefined ? { adzunaKeyEnc: nextAdzunaEnc } : {}),
      ...(nextJsearchEnc !== undefined || nextAdzunaEnc !== undefined ? { portalKeysEnc: nextPortalKeys } : {}),
      ...(nextPortals ? { portals: nextPortals } : {}),
      ...(input.scorer !== undefined ? { scorer: input.scorer } : {}),
      ...(input.openrouterScoringModel !== undefined ? { openrouterScoringModel: input.openrouterScoringModel || null } : {}),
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
    return null;
  },
);
