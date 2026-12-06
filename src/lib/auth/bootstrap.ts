import "server-only";

import { type PrismaClient, type User, UserRole } from "@/generated/prisma/client";
import { hashPassword, isPasswordHash } from "@/lib/auth/password-hash";
import { isStrictTenantMode, runUnscoped } from "@/lib/auth/user-context";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";

/**
 * Settings keys that belong to the instance/global scope (`userId = ""`)
 * rather than an individual user's personal preferences.
 */
export const GLOBAL_SETTING_KEYS = new Set([
  "provider",
  "baseUrl",
  "model",
  "apiKeyEnc",
  "openrouterDataCollection",
  "aiTimeoutSeconds",
  "keyPreference",
  "globalPoolQuotas",
  "defaultUserShareQuotas",
  "portals",
  "portalKeysEnc",
  "portalWithdrawalsKept",
  "jobSource",
  "jsearchKeyEnc",
  "jsearchHost",
  "adzunaAppId",
  "adzunaKeyEnc",
  "arbeitsagenturAcceptedAt",
  "scorer",
  "typesafeKeyEnc",
  "decisionsKeyEnc",
  "openrouterScoringKeyEnc",
  "openrouterScoringModel",
  "openrouterScoringDataCollection",
  "googleClientId",
  "googleClientSecretEnc",
  "smtpHost",
  "smtpPort",
  "smtpUser",
  "smtpPassEnc",
  "smtpFrom",
  "nightlyBackup",
  "backupProblem",
  "jobRetentionHours",
  "updateCheck",
  "latestVersion",
  "latestVersionUrl",
  "updateCheckDay",
  "updateDismissed",
  "announcementFeed",
  "announcementsDismissed",
  "usagePingId",
  "usagePingDay",
  "usagePingChoice",
  "usagePingChoiceAt",
  "usagePingChoiceText",
]);

/**
 * Ensures at least one `User` exists in the database. When the `User` table is
 * empty on startup, creates the initial `ADMIN` account from `DOSSIER_PASSWORD`
 * and `DOSSIER_ADMIN_EMAIL` (defaulting to `"admin"`) and claims any legacy
 * unscoped user rows (`userId = ""`) for that administrator.
 */
export async function ensureInitialAdmin(
  db: PrismaClient = prisma,
  options?: { email?: string; passwordHash?: string },
): Promise<User | null> {
  return runUnscoped(async () => {
    const existingCount = await db.user.count();
    if (existingCount > 0) return null;

    const rawEmail = (options?.email ?? env.DOSSIER_ADMIN_EMAIL ?? "admin").trim().toLowerCase() || "admin";
    const rawPassword = options?.passwordHash ?? env.DOSSIER_PASSWORD;
    const passwordHash = isPasswordHash(rawPassword) ? rawPassword : await hashPassword(rawPassword);

    return db.$transaction(async (tx) => {
      const countInTx = await tx.user.count();
      if (countInTx > 0) return null;

      const admin = await tx.user.create({
        data: {
          email: rawEmail,
          name: "Admin",
          passwordHash,
          role: UserRole.ADMIN,
          disabledAt: null,
          allowGlobalKeys: true,
          keyPreference: null,
        },
      });

      const claimWhere = { userId: "" };
      const claimData = { userId: admin.id };

      await tx.profile.updateMany({ where: claimWhere, data: claimData });
      await tx.profileField.updateMany({ where: claimWhere, data: claimData });
      await tx.skill.updateMany({ where: claimWhere, data: claimData });
      await tx.language.updateMany({ where: claimWhere, data: claimData });
      await tx.experience.updateMany({ where: claimWhere, data: claimData });
      await tx.project.updateMany({ where: claimWhere, data: claimData });
      await tx.education.updateMany({ where: claimWhere, data: claimData });
      await tx.certification.updateMany({ where: claimWhere, data: claimData });
      await tx.publication.updateMany({ where: claimWhere, data: claimData });
      await tx.reference.updateMany({ where: claimWhere, data: claimData });
      await tx.customSection.updateMany({ where: claimWhere, data: claimData });
      await tx.customItem.updateMany({ where: claimWhere, data: claimData });
      await tx.fact.updateMany({ where: claimWhere, data: claimData });
      await tx.application.updateMany({ where: claimWhere, data: claimData });
      await tx.posting.updateMany({ where: claimWhere, data: claimData });
      await tx.installedPortal.updateMany({ where: claimWhere, data: claimData });
      await tx.claudePaste.updateMany({ where: claimWhere, data: claimData });
      await tx.agentSearch.updateMany({ where: claimWhere, data: claimData });
      await tx.agentCandidate.updateMany({ where: claimWhere, data: claimData });
      await tx.postingScore.updateMany({ where: claimWhere, data: claimData });
      await tx.postingSearch.updateMany({ where: claimWhere, data: claimData });
      await tx.startup.updateMany({ where: claimWhere, data: claimData });
      await tx.startupBlock.updateMany({ where: claimWhere, data: claimData });
      await tx.emailMessage.updateMany({ where: claimWhere, data: claimData });
      await tx.job.updateMany({ where: claimWhere, data: claimData });
      await tx.aiUsage.updateMany({ where: claimWhere, data: claimData });
      await tx.portalUsage.updateMany({ where: claimWhere, data: claimData });
      await tx.quotaSnapshot.updateMany({ where: claimWhere, data: claimData });
      await tx.notificationChannel.updateMany({ where: claimWhere, data: claimData });
      await tx.notificationDelivery.updateMany({ where: claimWhere, data: claimData });

      await tx.theme.updateMany({
        where: { builtIn: false, userId: "" },
        data: { userId: admin.id },
      });

      await tx.setting.updateMany({
        where: {
          userId: "",
          key: { notIn: [...GLOBAL_SETTING_KEYS] },
        },
        data: claimData,
      });

      const legacyGoogle = await tx.googleAccount.findUnique({ where: { id: "google" } });
      if (legacyGoogle) {
        await tx.googleAccount.update({
          where: { id: "google" },
          data: { id: admin.id },
        });
      }

      return admin;
    });
  });
}

/**
 * Resolves the active initial `ADMIN` account for desktop sign-in routes,
 * bootstrapping one if the `User` table is still empty.
 */
export async function resolveDesktopAdmin(
  db: PrismaClient = prisma,
): Promise<{ userId?: string; role?: UserRole; passwordHash?: string }> {
  try {
    await ensureInitialAdmin(db);
    const admin = await runUnscoped(() =>
      db.user.findFirst({
        where: { role: UserRole.ADMIN, disabledAt: null },
        orderBy: { createdAt: "asc" },
      }),
    );
    if (admin) {
      return { userId: admin.id, role: admin.role, passwordHash: admin.passwordHash };
    }
    if (isStrictTenantMode()) {
      throw new Error("No active administrator account available for desktop sign-in.");
    }
  } catch (error) {
    if (isStrictTenantMode()) throw error;
  }
  return {};
}

export type ReconcileResult = {
  targetUserId: string | null;
  reconciled: boolean;
};

/**
 * Idempotently reconciles any orphaned tenant rows left at `userId = ""` when
 * one or more `User` rows already exist (for example after upgrading a live
 * multi-user instance where unguarded routes wrote to `userId = ""`).
 *
 * Matches `ProfileField(userId = "", key = "email")` case-insensitively against
 * active `User.email`, falling back to the earliest active `ADMIN`. Deduplicates
 * against existing rows on the target user while keeping `GLOBAL_SETTING_KEYS`
 * and `builtIn: true` themes at `userId = ""`.
 */
export async function reconcileOrphanedRootData(db: PrismaClient = prisma): Promise<ReconcileResult> {
  return runUnscoped(async () => {
    const users = await db.user.findMany({
      where: { disabledAt: null },
      orderBy: { createdAt: "asc" },
    });
    if (users.length === 0) {
      return { targetUserId: null, reconciled: false };
    }

    const globalKeys = [...GLOBAL_SETTING_KEYS];
    const orphanCounts = await Promise.all([
      db.profile.count({ where: { userId: "" } }),
      db.profileField.count({ where: { userId: "" } }),
      db.skill.count({ where: { userId: "" } }),
      db.language.count({ where: { userId: "" } }),
      db.experience.count({ where: { userId: "" } }),
      db.project.count({ where: { userId: "" } }),
      db.education.count({ where: { userId: "" } }),
      db.certification.count({ where: { userId: "" } }),
      db.publication.count({ where: { userId: "" } }),
      db.reference.count({ where: { userId: "" } }),
      db.customSection.count({ where: { userId: "" } }),
      db.customItem.count({ where: { userId: "" } }),
      db.fact.count({ where: { userId: "" } }),
      db.application.count({ where: { userId: "" } }),
      db.posting.count({ where: { userId: "" } }),
      db.installedPortal.count({ where: { userId: "" } }),
      db.claudePaste.count({ where: { userId: "" } }),
      db.agentSearch.count({ where: { userId: "" } }),
      db.agentCandidate.count({ where: { userId: "" } }),
      db.postingScore.count({ where: { userId: "" } }),
      db.postingSearch.count({ where: { userId: "" } }),
      db.startup.count({ where: { userId: "" } }),
      db.startupBlock.count({ where: { userId: "" } }),
      db.emailMessage.count({ where: { userId: "" } }),
      db.job.count({ where: { userId: "" } }),
      db.aiUsage.count({ where: { userId: "" } }),
      db.portalUsage.count({ where: { userId: "" } }),
      db.notificationChannel.count({ where: { userId: "" } }),
      db.notificationDelivery.count({ where: { userId: "" } }),
      db.theme.count({ where: { userId: "", builtIn: false } }),
      db.setting.count({ where: { userId: "", key: { notIn: globalKeys } } }),
    ]);

    if (orphanCounts.every((c) => c === 0)) {
      return { targetUserId: null, reconciled: false };
    }

    const orphanEmailField = await db.profileField.findUnique({
      where: { userId_key: { userId: "", key: "email" } },
    });
    const orphanEmail = orphanEmailField?.value.trim().toLowerCase() ?? "";
    const matchedByEmail = orphanEmail ? users.find((u) => u.email.trim().toLowerCase() === orphanEmail) : undefined;
    const fallbackAdmin = users.find((u) => u.role === UserRole.ADMIN) ?? users[0];
    const targetUser = matchedByEmail ?? fallbackAdmin;
    const targetUserId = targetUser.id;

    await db.$transaction(async (tx) => {
      // 1. Ensure target user has a primary Profile, and merge any orphan Profile(s) into it.
      let targetProfile = await tx.profile.findFirst({
        where: { userId: targetUserId },
        orderBy: [{ sort: "asc" }, { createdAt: "asc" }],
      });
      const orphanProfiles = await tx.profile.findMany({
        where: { userId: "" },
        orderBy: [{ sort: "asc" }, { createdAt: "asc" }],
      });

      if (!targetProfile && orphanProfiles.length > 0) {
        const [firstOrphan, ...restOrphans] = orphanProfiles;
        targetProfile = await tx.profile.update({
          where: { id: firstOrphan.id },
          data: { userId: targetUserId },
        });
        orphanProfiles.splice(0, orphanProfiles.length, ...restOrphans);
      } else if (!targetProfile) {
        targetProfile = await tx.profile.create({
          data: { userId: targetUserId, name: "My profile" },
        });
      }

      const targetProfileId = targetProfile.id;

      for (const orphanProfile of orphanProfiles) {
        const currentTarget = targetProfile;
        const targetSettings: Record<string, unknown> =
          currentTarget.settings && typeof currentTarget.settings === "object" && !Array.isArray(currentTarget.settings)
            ? (currentTarget.settings as Record<string, unknown>)
            : {};
        const orphanSettings: Record<string, unknown> =
          orphanProfile.settings && typeof orphanProfile.settings === "object" && !Array.isArray(orphanProfile.settings)
            ? (orphanProfile.settings as Record<string, unknown>)
            : {};
        const mergedSettings: Record<string, unknown> = { ...orphanSettings, ...targetSettings };
        const nextHeadline: string = currentTarget.headline.trim() || orphanProfile.headline;
        const nextSummary: string = currentTarget.summary.trim() || orphanProfile.summary;
        const nextName: string =
          currentTarget.name === "My profile" && orphanProfile.name.trim() && orphanProfile.name !== "My profile"
            ? orphanProfile.name
            : currentTarget.name;

        targetProfile = await tx.profile.update({
          where: { id: targetProfileId },
          data: {
            name: nextName,
            headline: nextHeadline,
            summary: nextSummary,
            settings: mergedSettings as never,
          },
        });

        await tx.application.updateMany({ where: { profileId: orphanProfile.id }, data: { profileId: targetProfileId } });
        await tx.agentSearch.updateMany({ where: { profileId: orphanProfile.id }, data: { profileId: targetProfileId } });
        await tx.startup.updateMany({ where: { profileId: orphanProfile.id }, data: { profileId: targetProfileId } });
      }

      // 2. ProfileField: merge missing or empty keys onto targetUserId, then delete userId = "".
      const [orphanFields, targetFields] = await Promise.all([
        tx.profileField.findMany({ where: { userId: "" } }),
        tx.profileField.findMany({ where: { userId: targetUserId } }),
      ]);
      const targetFieldMap = new Map(targetFields.map((f) => [f.key, f.value]));
      for (const field of orphanFields) {
        const existingVal = targetFieldMap.get(field.key);
        if (existingVal === undefined || (!existingVal.trim() && field.value.trim())) {
          await tx.profileField.upsert({
            where: { userId_key: { userId: targetUserId, key: field.key } },
            create: { userId: targetUserId, key: field.key, value: field.value },
            update: { value: field.value },
          });
        }
      }
      await tx.profileField.deleteMany({ where: { userId: "" } });

      // 3. Skill: deduplicate case-insensitively by (profileId, name) while preserving ExperienceSkill / ProjectSkill links.
      const [orphanSkills, targetSkills] = await Promise.all([
        tx.skill.findMany({ where: { OR: [{ userId: "" }, { profileId: { in: orphanProfiles.map((p) => p.id) } }] } }),
        tx.skill.findMany({ where: { profileId: targetProfileId } }),
      ]);
      const targetSkillByLower = new Map(targetSkills.map((s) => [s.name.trim().toLowerCase(), s]));
      for (const orphanSkill of orphanSkills) {
        if (orphanSkill.profileId === targetProfileId && orphanSkill.userId === targetUserId) continue;
        const dup = targetSkillByLower.get(orphanSkill.name.trim().toLowerCase());
        if (dup && dup.id !== orphanSkill.id) {
          const [expLinks, projLinks] = await Promise.all([
            tx.experienceSkill.findMany({ where: { skillId: orphanSkill.id } }),
            tx.projectSkill.findMany({ where: { skillId: orphanSkill.id } }),
          ]);
          for (const link of expLinks) {
            const exists = await tx.experienceSkill.findUnique({
              where: { experienceId_skillId: { experienceId: link.experienceId, skillId: dup.id } },
            });
            if (!exists) {
              await tx.experienceSkill.create({ data: { experienceId: link.experienceId, skillId: dup.id } });
            }
          }
          for (const link of projLinks) {
            const exists = await tx.projectSkill.findUnique({
              where: { projectId_skillId: { projectId: link.projectId, skillId: dup.id } },
            });
            if (!exists) {
              await tx.projectSkill.create({ data: { projectId: link.projectId, skillId: dup.id } });
            }
          }
          await tx.skill.delete({ where: { id: orphanSkill.id } });
        } else {
          const moved = await tx.skill.update({
            where: { id: orphanSkill.id },
            data: { userId: targetUserId, profileId: targetProfileId },
          });
          targetSkillByLower.set(moved.name.trim().toLowerCase(), moved);
        }
      }

      // 4. Language: deduplicate case-insensitively by (userId, name).
      const [orphanLangs, targetLangs] = await Promise.all([
        tx.language.findMany({ where: { userId: "" } }),
        tx.language.findMany({ where: { userId: targetUserId } }),
      ]);
      const targetLangNames = new Set(targetLangs.map((l) => l.name.trim().toLowerCase()));
      for (const lang of orphanLangs) {
        const lower = lang.name.trim().toLowerCase();
        if (targetLangNames.has(lower)) {
          await tx.language.delete({ where: { id: lang.id } });
        } else {
          await tx.language.update({ where: { id: lang.id }, data: { userId: targetUserId } });
          targetLangNames.add(lower);
        }
      }

      // 5. Experience & Education: deduplicate identical entries on targetProfile, reassign unique ones.
      const orphanProfileIds = orphanProfiles.map((p) => p.id);
      const [orphanExps, targetExps] = await Promise.all([
        tx.experience.findMany({
          where: { OR: [{ userId: "" }, ...(orphanProfileIds.length ? [{ profileId: { in: orphanProfileIds } }] : [])] },
          include: { skills: true },
        }),
        tx.experience.findMany({ where: { profileId: targetProfileId } }),
      ]);
      const expSig = (e: { role: string; company: string; startYear: number | null; startMonth: number | null }) =>
        `${e.role.trim().toLowerCase()}|${e.company.trim().toLowerCase()}|${e.startYear ?? ""}|${e.startMonth ?? ""}`;
      const targetExpBySig = new Map(targetExps.map((e) => [expSig(e), e]));
      for (const exp of orphanExps) {
        if (exp.profileId === targetProfileId && exp.userId === targetUserId) continue;
        const dup = targetExpBySig.get(expSig(exp));
        if (dup && dup.id !== exp.id) {
          for (const link of exp.skills) {
            const exists = await tx.experienceSkill.findUnique({
              where: { experienceId_skillId: { experienceId: dup.id, skillId: link.skillId } },
            });
            if (!exists) {
              await tx.experienceSkill.create({ data: { experienceId: dup.id, skillId: link.skillId } });
            }
          }
          await tx.experience.delete({ where: { id: exp.id } });
        } else {
          const moved = await tx.experience.update({
            where: { id: exp.id },
            data: { userId: targetUserId, profileId: targetProfileId },
          });
          targetExpBySig.set(expSig(moved), moved);
        }
      }

      const [orphanEdus, targetEdus] = await Promise.all([
        tx.education.findMany({
          where: { OR: [{ userId: "" }, ...(orphanProfileIds.length ? [{ profileId: { in: orphanProfileIds } }] : [])] },
        }),
        tx.education.findMany({ where: { profileId: targetProfileId } }),
      ]);
      const eduSig = (e: { degree: string; school: string; startYear: number | null }) =>
        `${e.degree.trim().toLowerCase()}|${e.school.trim().toLowerCase()}|${e.startYear ?? ""}`;
      const targetEduSigs = new Set(targetEdus.map(eduSig));
      for (const edu of orphanEdus) {
        if (edu.profileId === targetProfileId && edu.userId === targetUserId) continue;
        const sig = eduSig(edu);
        if (targetEduSigs.has(sig)) {
          await tx.education.delete({ where: { id: edu.id } });
        } else {
          await tx.education.update({
            where: { id: edu.id },
            data: { userId: targetUserId, profileId: targetProfileId },
          });
          targetEduSigs.add(sig);
        }
      }

      // 6. Remaining profile child sections.
      const profileSectionWhere = {
        OR: [{ userId: "" }, ...(orphanProfileIds.length ? [{ profileId: { in: orphanProfileIds } }] : [])],
      };
      await tx.project.updateMany({ where: profileSectionWhere, data: { userId: targetUserId, profileId: targetProfileId } });
      await tx.certification.updateMany({ where: profileSectionWhere, data: { userId: targetUserId, profileId: targetProfileId } });
      await tx.publication.updateMany({ where: profileSectionWhere, data: { userId: targetUserId, profileId: targetProfileId } });
      await tx.reference.updateMany({ where: profileSectionWhere, data: { userId: targetUserId, profileId: targetProfileId } });
      await tx.customSection.updateMany({ where: profileSectionWhere, data: { userId: targetUserId, profileId: targetProfileId } });
      await tx.customItem.updateMany({ where: { userId: "" }, data: { userId: targetUserId } });

      // 7. PostingScore: composite PK (userId, source, externalId, profileId).
      const orphanScores = await tx.postingScore.findMany({
        where: { OR: [{ userId: "" }, ...(orphanProfileIds.length ? [{ profileId: { in: orphanProfileIds } }] : [])] },
      });
      for (const score of orphanScores) {
        if (score.userId === targetUserId && score.profileId === targetProfileId) continue;
        const exists = await tx.postingScore.findUnique({
          where: {
            userId_source_externalId_profileId: {
              userId: targetUserId,
              source: score.source,
              externalId: score.externalId,
              profileId: targetProfileId,
            },
          },
        });
        await tx.postingScore.delete({
          where: {
            userId_source_externalId_profileId: {
              userId: score.userId,
              source: score.source,
              externalId: score.externalId,
              profileId: score.profileId,
            },
          },
        });
        if (!exists) {
          await tx.postingScore.create({
            data: {
              ...score,
              userId: targetUserId,
              profileId: targetProfileId,
              reasons: score.reasons as never,
              redFlags: score.redFlags as never,
              breakdown: score.breakdown as never,
            },
          });
        }
      }

      // Delete merged orphan Profile rows now that all children are detached.
      if (orphanProfileIds.length > 0) {
        await tx.profile.deleteMany({ where: { id: { in: orphanProfileIds } } });
      }

      // 8. Reassign Applications, Searches, Facts, Pastes, Jobs, Usage, Notifications.
      await tx.application.updateMany({ where: { userId: "" }, data: { userId: targetUserId } });
      await tx.fact.updateMany({ where: { userId: "" }, data: { userId: targetUserId } });
      await tx.claudePaste.updateMany({ where: { userId: "" }, data: { userId: targetUserId } });
      await tx.agentSearch.updateMany({ where: { userId: "" }, data: { userId: targetUserId } });
      await tx.postingSearch.updateMany({ where: { userId: "" }, data: { userId: targetUserId } });
      await tx.job.updateMany({ where: { userId: "" }, data: { userId: targetUserId } });
      await tx.aiUsage.updateMany({ where: { userId: "" }, data: { userId: targetUserId } });
      await tx.portalUsage.updateMany({ where: { userId: "" }, data: { userId: targetUserId } });
      // QuotaSnapshot rows at userId = "" belong to shared global keys and remain at userId = "".
      await tx.notificationChannel.updateMany({ where: { userId: "" }, data: { userId: targetUserId } });
      await tx.notificationDelivery.updateMany({ where: { userId: "" }, data: { userId: targetUserId } });

      // 9. Unique-keyed tenant models: Posting, AgentCandidate, Startup, StartupBlock, InstalledPortal, EmailMessage.
      const orphanPostings = await tx.posting.findMany({ where: { userId: "" } });
      for (const posting of orphanPostings) {
        const dup = await tx.posting.findUnique({
          where: { userId_source_externalId: { userId: targetUserId, source: posting.source, externalId: posting.externalId } },
        });
        if (dup) {
          const finds = await tx.postingFind.findMany({ where: { postingId: posting.id } });
          for (const find of finds) {
            const findExists = await tx.postingFind.findUnique({
              where: { postingId_searchId: { postingId: dup.id, searchId: find.searchId } },
            });
            if (!findExists) {
              await tx.postingFind.update({ where: { id: find.id }, data: { postingId: dup.id } });
            }
          }
          await tx.posting.delete({ where: { id: posting.id } });
        } else {
          await tx.posting.update({ where: { id: posting.id }, data: { userId: targetUserId } });
        }
      }

      const orphanCandidates = await tx.agentCandidate.findMany({ where: { userId: "" } });
      for (const candidate of orphanCandidates) {
        const dup = await tx.agentCandidate.findFirst({
          where: {
            userId: targetUserId,
            OR: [{ source: candidate.source, externalId: candidate.externalId }, { dedupeKey: candidate.dedupeKey }],
          },
        });
        if (dup) {
          await tx.agentCandidate.delete({ where: { id: candidate.id } });
        } else {
          await tx.agentCandidate.update({ where: { id: candidate.id }, data: { userId: targetUserId } });
        }
      }

      const orphanStartups = await tx.startup.findMany({ where: { userId: "" } });
      for (const startup of orphanStartups) {
        const dup = await tx.startup.findUnique({
          where: { userId_source_externalId: { userId: targetUserId, source: startup.source, externalId: startup.externalId } },
        });
        if (dup) {
          await tx.startup.delete({ where: { id: startup.id } });
        } else {
          await tx.startup.update({ where: { id: startup.id }, data: { userId: targetUserId } });
        }
      }

      const orphanBlocks = await tx.startupBlock.findMany({ where: { userId: "" } });
      for (const block of orphanBlocks) {
        const dup = await tx.startupBlock.findUnique({
          where: { userId_hash: { userId: targetUserId, hash: block.hash } },
        });
        await tx.startupBlock.delete({ where: { userId_hash: { userId: "", hash: block.hash } } });
        if (!dup) {
          await tx.startupBlock.create({ data: { userId: targetUserId, hash: block.hash, createdAt: block.createdAt } });
        }
      }

      const orphanPortals = await tx.installedPortal.findMany({ where: { userId: "" } });
      for (const portal of orphanPortals) {
        const dup = await tx.installedPortal.findUnique({
          where: { userId_id: { userId: targetUserId, id: portal.id } },
        });
        await tx.installedPortal.delete({ where: { userId_id: { userId: "", id: portal.id } } });
        if (!dup) {
          await tx.installedPortal.create({
            data: { ...portal, userId: targetUserId, config: portal.config as never },
          });
        }
      }

      const orphanEmails = await tx.emailMessage.findMany({ where: { userId: "" } });
      for (const email of orphanEmails) {
        const dup = await tx.emailMessage.findUnique({
          where: { userId_gmailId: { userId: targetUserId, gmailId: email.gmailId } },
        });
        if (dup) {
          await tx.emailMessage.delete({ where: { id: email.id } });
        } else {
          await tx.emailMessage.update({ where: { id: email.id }, data: { userId: targetUserId } });
        }
      }

      // 10. Custom themes only (builtIn: true stays at userId = "").
      await tx.theme.updateMany({ where: { userId: "", builtIn: false }, data: { userId: targetUserId } });

      // 11. Personal settings only (GLOBAL_SETTING_KEYS stay at userId = "").
      const orphanSettings = await tx.setting.findMany({
        where: { userId: "", key: { notIn: globalKeys } },
      });
      for (const setting of orphanSettings) {
        const dup = await tx.setting.findUnique({
          where: { userId_key: { userId: targetUserId, key: setting.key } },
        });
        await tx.setting.delete({ where: { userId_key: { userId: "", key: setting.key } } });
        if (!dup) {
          await tx.setting.create({ data: { userId: targetUserId, key: setting.key, value: setting.value } });
        }
      }
    });

    return { targetUserId, reconciled: true };
  });
}
