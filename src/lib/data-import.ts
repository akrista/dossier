import "server-only";

import { randomUUID } from "node:crypto";

import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { encryptApiKey } from "@/lib/ai/api-key";
import { ActionError } from "@/lib/action";
import { agentSearchInputSchema, legacyAgentQuery, MAX_AGENT_SEARCHES } from "@/lib/agent/search";
import { lockAgentSearches } from "@/lib/agent/searches";
import { currentUserId, runUnscoped } from "@/lib/auth/user-context";
import { EXPORT_FORMAT, EXPORT_SCHEMA_VERSION, EXPORT_SCHEMA_VERSIONS, exportSchema, INSTALL_SETTINGS, SECRET_SETTINGS, type DossierExport } from "@/lib/data-export";
import { moveJobSettings } from "@/lib/job-search/config";
import { moveAgentFinds } from "@/lib/agent/move-in";
import { builtInPortal } from "@/lib/portals/built-in";
import { parsePortalConfig } from "@/lib/portals/format";
import { loadInstalledPortals } from "@/lib/portals/installed";
import { fillMatchKeys, movePastSearches } from "@/lib/library";
import { isOwnBasic } from "@/lib/profile";
import { PROFILE_SETTING_KEYS } from "@/lib/profile-settings";
import { DEFAULT_PROFILE_NAME } from "@/lib/profiles";
import { encryptSecret, JOB_SOURCE_KEY, NOTIFICATION_SECRET } from "@/lib/secrets";
import { newWebhookSecret } from "@/lib/notifications/store";

// Restoring from an export file (E10-6, SET-10): everything is replaced in
// one transaction, so a failure changes nothing. The caller backs up the
// current data first.

export type ImportSummary = { applications: number; roles: number; skills: number; themes: number; notes: number };

/** Reads an export file, or says in plain words why it can't be used. */
export function parseExport(text: string): { ok: true; data: DossierExport } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: "That file isn't a Dossier export: it isn't JSON." };
  }
  const header = json as { format?: unknown; schemaVersion?: unknown };
  if (typeof json !== "object" || json === null || header.format !== EXPORT_FORMAT) {
    return { ok: false, error: "That file isn't a Dossier export." };
  }
  if (typeof header.schemaVersion !== "number") return { ok: false, error: "That export has no schema version, so it can't be read." };
  if (header.schemaVersion > EXPORT_SCHEMA_VERSION) {
    return { ok: false, error: `That export comes from a newer version of Dossier (schema ${header.schemaVersion}). Update this server first.` };
  }
  if (!EXPORT_SCHEMA_VERSIONS.includes(header.schemaVersion)) {
    return { ok: false, error: `That export's schema version (${header.schemaVersion}) isn't one this version of Dossier can read.` };
  }
  const parsed = exportSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `That export is damaged or incomplete (${issue.path.join(".") || "the file"}: ${issue.message}).` };
  }
  return { ok: true, data: parsed.data };
}

/** What a file holds, for "replace this with that". */
export function summarizeExport(data: DossierExport): ImportSummary {
  return {
    applications: data.applications.length,
    roles: data.profile.experience.length,
    skills: data.profile.skills.length,
    themes: data.themes.length,
    notes: data.applications.reduce((count, application) => count + application.notes.length, 0),
  };
}

/** What the database holds now, the same way. */
export async function currentSummary(db: PrismaClient): Promise<ImportSummary> {
  const userId = currentUserId();
  const [applications, roles, skills, themes, notes] = await Promise.all([
    db.application.count(),
    db.experience.count(),
    db.skill.count(),
    db.theme.count({ where: { builtIn: false } }),
    db.note.count({ where: { application: { userId } } }),
  ]);
  return { applications, roles, skills, themes, notes };
}

/** A copy of `value` without `keys`. */
function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key as K))) as Omit<T, K>;
}

const json = (value: unknown) => (value === null || value === undefined ? Prisma.DbNull : (value as Prisma.InputJsonValue));
/** A JSON list for a column that can't be null (#222): anything else reads as empty. */
const jsonList = (value: unknown) => (Array.isArray(value) ? value : []) as Prisma.InputJsonValue;

/**
 * Replaces all user data with the export's, in one transaction. Each saved
 * key (the AI provider's, the job sources') stays as it is unless the file
 * carries one, which is then encrypted with this server's secret; the
 * TypeSafe key, which exports never carry, always stays. The install's own
 * settings (the usage ping's) stay as they are.
 */
export async function importExport(db: PrismaClient, data: DossierExport): Promise<void> {
  const { profile, themes, settings, applications, postings, searches, agentCandidates, startups, startupBlocks, apiKey, jobSourceKeys, portalKeys } = data;
  const portalKeysEnc = Object.fromEntries(
    Object.entries(portalKeys ?? {}).map(([portal, fields]) => [portal, Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, encryptSecret(JOB_SOURCE_KEY, value)]))]),
  );
  const fromFile: Record<string, string | null> = {
    apiKeyEnc: apiKey ? encryptApiKey(apiKey) : null,
    // Before version 12, one key per source: moved into the portals' shape below (moveJobSettings).
    jsearchKeyEnc: jobSourceKeys?.jsearch ? encryptSecret(JOB_SOURCE_KEY, jobSourceKeys.jsearch) : null,
    adzunaKeyEnc: jobSourceKeys?.adzuna ? encryptSecret(JOB_SOURCE_KEY, jobSourceKeys.adzuna) : null,
    portalKeysEnc: Object.keys(portalKeysEnc).length > 0 ? JSON.stringify(portalKeysEnc) : null,
  };
  const keptKeys = [...SECRET_SETTINGS.filter((key) => !fromFile[key]), ...INSTALL_SETTINGS];
  // Also validate direct callers, before deleting anything. Files before
  // version 11 (public PR 61) had one agentQuery; from 11 it's never brought back.
  let agentSearches = data.agentSearches ?? [];
  if (data.schemaVersion <= 10 && agentSearches.length === 0) {
    const query = legacyAgentQuery(settings.find((setting) => setting.key === "agentQuery")?.value ?? "null");
    if (query) agentSearches = [{ id: "agent-search-legacy", name: "My search", query, enabled: true, sort: 0, profileId: null, allProfiles: false, createdAt: data.exportedAt, updatedAt: data.exportedAt }];
  }
  if (agentSearches.length > MAX_AGENT_SEARCHES) throw new ActionError("Keep at most three Agent searches.");
  agentSearches = agentSearches.map((search) => {
    const parsed = agentSearchInputSchema.safeParse(search);
    if (!parsed.success) throw new ActionError(`That export has an invalid Agent search: ${parsed.error.issues[0].message}`);
    return { ...search, ...parsed.data };
  });
  await db.$transaction(
    async (tx) => {
      await lockAgentSearches(tx);
      // Out with the old. Applications take their history, documents, chat,
      // notes and jobs along; the other jobs (a resume import, postings read
      // for applications never created) hold the old data too.
      await tx.job.deleteMany();
      await tx.posting.deleteMany();
      await tx.postingSearch.deleteMany();
      await tx.agentCandidate.deleteMany();
      await tx.agentSearch.deleteMany();
      await tx.installedPortal.deleteMany();
      // Notification channels: a secret stays with the channel it belongs to, by its id; it's never in a file (E26-2).
      const secrets = new Map((await tx.notificationChannel.findMany({ select: { id: true, type: true, secretEnc: true } })).map((channel) => [channel.id, channel]));
      await tx.notificationChannel.deleteMany();
      await tx.startup.deleteMany();
      await tx.startupBlock.deleteMany();
      // Scores of postings (#208) belong to the profile being replaced; they're left out of exports, since they can be made again.
      await tx.postingScore.deleteMany();
      // Mail from Gmail belongs to the applications being replaced; the next check fetches what's still relevant.
      await tx.emailMessage.deleteMany();
      await tx.application.deleteMany();
      // Every profile, and with it its own rows (E24-1).
      await tx.profile.deleteMany();
      await tx.experience.deleteMany();
      await tx.project.deleteMany();
      await tx.skill.deleteMany();
      await Promise.all([
        tx.profileField.deleteMany(),
        tx.language.deleteMany(),
        tx.education.deleteMany(),
        tx.certification.deleteMany(),
        tx.customSection.deleteMany(),
        tx.publication.deleteMany(),
        tx.reference.deleteMany(),
        tx.fact.deleteMany(),
        tx.theme.deleteMany({ where: { builtIn: false } }),
        tx.setting.deleteMany({ where: { key: { notIn: keptKeys } } }),
      ]);

      // In with the new. Remap any incoming primary keys that already belong to
      // another user (or built-in themes) so cross-user imports never collide,
      // while keeping single-user round-trips byte-for-byte identical.
      const rawProfiles = data.profiles?.length ? data.profiles : [legacyProfile(data)];
      const remap = await buildCrossTenantRemap(tx, {
        profiles: rawProfiles,
        profile,
        themes,
        applications,
        postings,
        searches,
        postingFinds: data.postingFinds,
        agentCandidates,
        agentSearches,
        agentCandidateSearches: data.agentCandidateSearches ?? [],
        startups,
        notificationChannels: data.notificationChannels,
      });
      const idOf = (id: string) => remap.get(id) ?? id;
      const remapUnitId = (unitId: string) => {
        const colon = unitId.indexOf(":");
        if (colon < 0) return unitId;
        const prefix = unitId.slice(0, colon);
        const rest = unitId.slice(colon + 1);
        return remap.has(rest) ? `${prefix}:${remap.get(rest)!}` : unitId;
      };
      const remapUnits = (units: unknown) =>
        Array.isArray(units)
          ? units.map((u) => (u && typeof u === "object" && typeof (u as { id?: unknown }).id === "string" ? { ...u, id: remapUnitId((u as { id: string }).id) } : u))
          : units;
      const remapOrderJson = (raw: string | undefined) => {
        if (!raw) return raw;
        try {
          const parsed = JSON.parse(raw);
          return Array.isArray(parsed) ? JSON.stringify(parsed.map((item) => (typeof item === "string" ? idOf(item) : item))) : raw;
        } catch {
          return raw;
        }
      };

      const profiles = rawProfiles.map((entry) => {
        const mappedSettings =
          entry.settings && typeof entry.settings === "object" && !Array.isArray(entry.settings)
            ? Object.fromEntries(
                Object.entries(entry.settings as Record<string, string>).map(([k, v]) =>
                  k.endsWith("Order") ? [k, remapOrderJson(v) ?? v] : [k, v],
                ),
              )
            : entry.settings;
        return { ...entry, id: idOf(entry.id), settings: mappedSettings };
      });
      await tx.profile.createMany({ data: profiles });
      const known = new Set(profiles.map((entry) => entry.id));
      const first = [...profiles].sort((a, b) => a.sort - b.sort || a.createdAt.getTime() - b.createdAt.getTime())[0].id;
      const own = <T extends { profileId?: string }>(row: T) => {
        const mappedProfileId = row.profileId ? idOf(row.profileId) : undefined;
        return { ...row, profileId: mappedProfileId && known.has(mappedProfileId) ? mappedProfileId : first };
      };

      await tx.profileField.createMany({ data: profile.fields.filter((field) => !isOwnBasic(field.key)) });
      const mappedSkills = profile.skills.map((skill) => own({ ...skill, id: idOf(skill.id) }));
      const knownSkillIds = new Set(mappedSkills.map((skill) => skill.id));
      await tx.skill.createMany({ data: mappedSkills });
      await tx.language.createMany({ data: profile.languages.map((lang) => ({ ...lang, id: idOf(lang.id) })) });
      await tx.experience.createMany({ data: profile.experience.map((entry) => own({ ...omit(entry, "skillIds"), id: idOf(entry.id) })) });
      await tx.experienceSkill.createMany({
        data: profile.experience.flatMap((entry) =>
          [...new Set(entry.skillIds.map(idOf))].filter((skillId) => knownSkillIds.has(skillId)).map((skillId) => ({ experienceId: idOf(entry.id), skillId })),
        ),
      });
      await tx.project.createMany({ data: profile.projects.map((entry) => own({ ...omit(entry, "skillIds"), id: idOf(entry.id) })) });
      await tx.projectSkill.createMany({
        data: profile.projects.flatMap((entry) =>
          [...new Set(entry.skillIds.map(idOf))].filter((skillId) => knownSkillIds.has(skillId)).map((skillId) => ({ projectId: idOf(entry.id), skillId })),
        ),
      });
      await tx.education.createMany({ data: profile.education.map((entry) => own({ ...entry, id: idOf(entry.id) })) });
      await tx.certification.createMany({ data: profile.certifications.map((entry) => own({ ...entry, id: idOf(entry.id) })) });
      await tx.customSection.createMany({ data: profile.customSections.map((section) => own({ ...omit(section, "items"), id: idOf(section.id) })) });
      await tx.customItem.createMany({
        data: profile.customSections.flatMap((section) => section.items.map((item) => ({ ...item, id: idOf(item.id), sectionId: idOf(section.id) }))),
      });
      await tx.publication.createMany({ data: profile.publications.map((entry) => own({ ...entry, id: idOf(entry.id) })) });
      await tx.reference.createMany({ data: profile.references.map((entry) => own({ ...entry, id: idOf(entry.id) })) });
      await tx.fact.createMany({ data: profile.facts.map((fact) => ({ ...fact, id: idOf(fact.id) })) });
      await tx.theme.createMany({ data: themes.map((theme) => ({ ...theme, id: idOf(theme.id), builtIn: false })) });
      await tx.setting.createMany({
        data: settings
          .filter((setting) => setting.key !== "agentQuery" && !SECRET_SETTINGS.includes(setting.key) && !INSTALL_SETTINGS.includes(setting.key) && !isProfileSetting(setting.key))
          .map((setting) => (setting.key === "openProfileId" ? { ...setting, value: idOf(setting.value) } : setting)),
      });
      for (const [key, value] of Object.entries(fromFile)) if (value) await tx.setting.create({ data: { key, value } });
      // A file from before version 12 has one job source and a key per source: into the portals' shape, once.
      await moveJobSettings(tx);

      const themeIds = new Set((await tx.theme.findMany({ select: { id: true } })).map((theme) => theme.id));
      await tx.application.createMany({
        data: applications.map((application) => {
          const mappedProfileId = application.profileId ? idOf(application.profileId) : null;
          return {
            ...omit(application, "events", "documents", "messages", "notes", "facts", "knownGaps", "interviews", "offer", "userNote"),
            id: idOf(application.id),
            // Its profile is one of the file's, or the first (E24-6).
            profileId: mappedProfileId && known.has(mappedProfileId) ? mappedProfileId : null,
            extracted: json(application.extracted),
            match: json(application.match),
            sections: json(application.sections),
            frozen: json(application.frozen),
            resumeFit: json(application.resumeFit),
            messageDraft: json(application.messageDraft),
          };
        }),
      });
      await tx.statusEvent.createMany({
        data: applications.flatMap((application) =>
          application.events.map((event) => ({ ...event, id: idOf(event.id), applicationId: idOf(application.id) })),
        ),
      });
      await tx.document.createMany({
        data: applications.flatMap((application) =>
          application.documents.map((document) => {
            const candidateThemeId = document.themeId ? idOf(document.themeId) : null;
            return {
              ...omit(document, "versions"),
              id: idOf(document.id),
              applicationId: idOf(application.id),
              units: remapUnits(document.units ?? []) as Prisma.InputJsonValue,
              trimmed: json(document.trimmed),
              // A theme that isn't here falls back to the base theme.
              themeId: candidateThemeId && themeIds.has(candidateThemeId) ? candidateThemeId : null,
            };
          }),
        ),
      });
      await tx.documentVersion.createMany({
        data: applications.flatMap((application) =>
          application.documents.flatMap((document) =>
            (document.versions ?? []).map((version) => ({
              ...version,
              id: idOf(version.id),
              documentId: idOf(document.id),
              units: remapUnits(version.units) as Prisma.InputJsonValue,
            })),
          ),
        ),
      });
      await tx.chatMessage.createMany({
        data: applications.flatMap((application) =>
          application.messages.map((message) => ({ ...message, id: idOf(message.id), applicationId: idOf(application.id), edits: json(message.edits) })),
        ),
      });
      await tx.note.createMany({
        data: applications.flatMap((application) =>
          application.notes.map((note) => ({ ...note, id: idOf(note.id), applicationId: idOf(application.id) })),
        ),
      });
      // An older file's "Anything I should know?" becomes the application's first fact, as on upgrading (APP-15).
      await tx.fact.createMany({
        data: applications.flatMap((application) => [
          ...(application.facts.length === 0 && application.userNote?.trim()
            ? [{ text: application.userNote.trim(), createdAt: application.createdAt, updatedAt: application.createdAt }]
            : []),
          ...application.facts.map((fact) => ({ ...fact, id: idOf(fact.id) })),
        ].map((fact) => ({ ...fact, applicationId: idOf(application.id) }))),
      });
      await tx.offer.createMany({
        data: applications.flatMap((application) =>
          application.offer ? [{ ...application.offer, id: idOf(application.offer.id), applicationId: idOf(application.id) }] : [],
        ),
      });
      await tx.interview.createMany({
        data: applications.flatMap((application) =>
          application.interviews.map((round) => ({ ...round, id: idOf(round.id), applicationId: idOf(application.id), prep: json(round.prep) })),
        ),
      });
      await tx.knownGap.createMany({
        data: applications.flatMap((application) =>
          application.knownGaps.map((gap) => ({ ...gap, id: idOf(gap.id), applicationId: idOf(application.id) })),
        ),
      });
      // A posting's application that isn't in the file leaves it unlinked.
      const applicationIds = new Set(applications.map((application) => idOf(application.id)));
      await tx.posting.createMany({
        data: postings.map((posting) => {
          const mappedAppId = posting.applicationId ? idOf(posting.applicationId) : null;
          return {
            ...posting,
            id: idOf(posting.id),
            applicationId: mappedAppId && applicationIds.has(mappedAppId) ? mappedAppId : null,
            // Before version 12, a file held kept postings only: seen, and last found when kept.
            lastFoundAt: posting.lastFoundAt ?? posting.createdAt,
            seenAt: posting.seenAt === undefined ? posting.updatedAt : posting.seenAt,
            mergedIntoId: null,
          };
        }),
      });
      // The same job on another portal (E22-6), once every posting is there to point to.
      const postingIds = new Set(postings.map((posting) => idOf(posting.id)));
      for (const posting of postings) {
        const mappedId = idOf(posting.id);
        const mappedMerged = posting.mergedIntoId ? idOf(posting.mergedIntoId) : null;
        if (mappedMerged && mappedMerged !== mappedId && postingIds.has(mappedMerged)) {
          await tx.posting.update({ where: { id: mappedId }, data: { mergedIntoId: mappedMerged } });
        }
      }
      await fillMatchKeys(tx);
      // The agent's searches first: its runs are searches that point to them (E22-8).
      // A search's profile is one of the file's, or the first (E24-6).
      await tx.agentSearch.createMany({
        data: agentSearches.map((search) => {
          const mappedProfileId = search.profileId ? idOf(search.profileId) : null;
          return { ...search, id: idOf(search.id), profileId: mappedProfileId && known.has(mappedProfileId) ? mappedProfileId : null };
        }),
      });
      const searchIds = new Set(agentSearches.map((search) => idOf(search.id)));
      await tx.postingSearch.createMany({
        data: searches.map((search) => {
          const mappedAgentSearchId = search.agentSearchId ? idOf(search.agentSearchId) : null;
          return {
            ...search,
            id: idOf(search.id),
            query: (search.query ?? {}) as Prisma.InputJsonValue,
            postings: (search.postings ?? []) as Prisma.InputJsonValue,
            portals: (search.portals ?? []) as Prisma.InputJsonValue,
            agentSearchId: mappedAgentSearchId && searchIds.has(mappedAgentSearchId) ? mappedAgentSearchId : null,
          };
        }),
      });
      const searchIdsKept = new Set(searches.map((search) => idOf(search.id)));
      await tx.postingFind.createMany({
        data: data.postingFinds
          .map((find) => ({ ...find, id: idOf(find.id), postingId: idOf(find.postingId), searchId: idOf(find.searchId) }))
          .filter((find) => postingIds.has(find.postingId) && searchIdsKept.has(find.searchId)),
      });
      // A file from before version 12 kept what each search found as JSON: into the library, once.
      await movePastSearches(tx);
      // The job agent's candidates (E16), so what it saw stays seen; a draft that isn't in the file leaves it unlinked.
      await tx.agentCandidate.createMany({
        data: agentCandidates.map((candidate) => {
          const mappedAppId = candidate.applicationId ? idOf(candidate.applicationId) : null;
          return {
            ...candidate,
            id: idOf(candidate.id),
            reasons: json(candidate.reasons),
            redFlags: json(candidate.redFlags),
            applicationId: mappedAppId && applicationIds.has(mappedAppId) ? mappedAppId : null,
          };
        }),
      });
      const candidateIds = new Set(agentCandidates.filter((candidate) => candidate.status !== "DISMISSED").map((candidate) => idOf(candidate.id)));
      await tx.agentCandidateSearch.createMany({
        data: (data.agentCandidateSearches ?? [])
          .map((link) => {
            const mappedSearchId = link.searchId ? idOf(link.searchId) : null;
            return {
              ...link,
              id: idOf(link.id),
              candidateId: idOf(link.candidateId),
              searchId: mappedSearchId && searchIds.has(mappedSearchId) ? mappedSearchId : null,
            };
          })
          .filter((link) => candidateIds.has(link.candidateId)),
      });
      // A file from before E22-8 kept what the agent found apart from Positions: into the library, once.
      await moveAgentFinds(tx);
      // Startups (#222) with what the user did with them; an application that isn't in the file leaves one unlinked.
      await tx.startup.createMany({
        data: startups.map((startup) => {
          const mappedAppId = startup.applicationId ? idOf(startup.applicationId) : null;
          const mappedProfileId = startup.profileId ? idOf(startup.profileId) : null;
          return {
            ...startup,
            id: idOf(startup.id),
            roles: jsonList(startup.roles),
            emails: jsonList(startup.emails),
            links: jsonList(startup.links),
            reasons: jsonList(startup.reasons),
            applicationId: mappedAppId && applicationIds.has(mappedAppId) ? mappedAppId : null,
            // Scored again on the next refresh when its profile isn't in the file (E24-6).
            profileId: mappedProfileId && known.has(mappedProfileId) ? mappedProfileId : null,
          };
        }),
      });
      await tx.startupBlock.createMany({ data: [...new Map(startupBlocks.map((block) => [block.hash, block])).values()] });
      // The channels, each keeping the secret it had here; a new webhook gets one of its own.
      await tx.notificationChannel.createMany({
        data: data.notificationChannels.map((channel) => {
          const own = secrets.get(channel.id);
          const secretEnc = own && own.type === channel.type ? own.secretEnc : channel.type === "WEBHOOK" ? encryptSecret(NOTIFICATION_SECRET, newWebhookSecret()) : null;
          return { ...channel, id: idOf(channel.id), config: channel.config as Prisma.InputJsonValue, events: channel.events, secretEnc };
        }),
      });
      // The portals the user added (E23-3), as installed; one that no longer reads, or takes a built-in's id, stays out.
      await tx.installedPortal.createMany({
        data: data.installedPortals.flatMap((portal) => {
          const parsed = parsePortalConfig(portal.config);
          if (!parsed.ok || parsed.config.id !== portal.id || builtInPortal(portal.id)) return [];
          return [{ ...portal, config: portal.config as Prisma.InputJsonValue }];
        }),
      });
    },
    // A big export takes longer than the default five seconds.
    { timeout: 120_000, maxWait: 10_000 },
  );
  // The portals the file brings, known from now on.
  await loadInstalledPortals(db);
}

const isProfileSetting = (key: string) => (PROFILE_SETTING_KEYS as readonly string[]).includes(key);

/**
 * The one profile of a file before version 13 (E24-1), as the upgrade makes
 * it: named after the headline, with the headline, the summary and the Base
 * resume's settings, which were global then.
 */
function legacyProfile(data: DossierExport) {
  const field = (key: string) => data.profile.fields.find((entry) => entry.key === key)?.value ?? "";
  const headline = field("headline");
  return {
    id: "first",
    name: headline.trim().slice(0, 80) || DEFAULT_PROFILE_NAME,
    sort: 0,
    headline,
    summary: field("summary"),
    settings: Object.fromEntries(data.settings.filter((setting) => isProfileSetting(setting.key)).map((setting) => [setting.key, setting.value])),
    createdAt: data.exportedAt,
    updatedAt: data.exportedAt,
  };
}

async function buildCrossTenantRemap(
  tx: Prisma.TransactionClient,
  incoming: {
    profiles: readonly { id: string }[];
    profile: DossierExport["profile"];
    themes: DossierExport["themes"];
    applications: DossierExport["applications"];
    postings: DossierExport["postings"];
    searches: DossierExport["searches"];
    postingFinds: DossierExport["postingFinds"];
    agentCandidates: DossierExport["agentCandidates"];
    agentSearches: DossierExport["agentSearches"];
    agentCandidateSearches: DossierExport["agentCandidateSearches"];
    startups: DossierExport["startups"];
    notificationChannels: DossierExport["notificationChannels"];
  },
): Promise<Map<string, string>> {
  const remap = new Map<string, string>();
  const check = async (ids: readonly string[], findExisting: (uniqueIds: string[]) => Promise<{ id: string }[]>) => {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (uniqueIds.length === 0) return;
    const taken = await findExisting(uniqueIds);
    for (const { id } of taken) {
      if (!remap.has(id)) remap.set(id, randomUUID().replace(/-/g, "").slice(0, 25));
    }
  };

  await runUnscoped(async () => {
    await Promise.all([
      check(incoming.profiles.map((x) => x.id), (ids) => tx.profile.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.profile.skills.map((x) => x.id), (ids) => tx.skill.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.profile.languages.map((x) => x.id), (ids) => tx.language.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.profile.experience.map((x) => x.id), (ids) => tx.experience.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.profile.projects.map((x) => x.id), (ids) => tx.project.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.profile.education.map((x) => x.id), (ids) => tx.education.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.profile.certifications.map((x) => x.id), (ids) => tx.certification.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.profile.customSections.map((x) => x.id), (ids) => tx.customSection.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(
        incoming.profile.customSections.flatMap((s) => s.items.map((x) => x.id)),
        (ids) => tx.customItem.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      ),
      check(incoming.profile.publications.map((x) => x.id), (ids) => tx.publication.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.profile.references.map((x) => x.id), (ids) => tx.reference.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(
        [...incoming.profile.facts.map((x) => x.id), ...incoming.applications.flatMap((a) => a.facts.map((x) => x.id))],
        (ids) => tx.fact.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      ),
      check(incoming.themes.map((x) => x.id), (ids) => tx.theme.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.applications.map((x) => x.id), (ids) => tx.application.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(
        incoming.applications.flatMap((a) => a.events.map((x) => x.id)),
        (ids) => tx.statusEvent.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      ),
      check(
        incoming.applications.flatMap((a) => a.documents.map((x) => x.id)),
        (ids) => tx.document.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      ),
      check(
        incoming.applications.flatMap((a) => a.documents.flatMap((d) => (d.versions ?? []).map((x) => x.id))),
        (ids) => tx.documentVersion.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      ),
      check(
        incoming.applications.flatMap((a) => a.messages.map((x) => x.id)),
        (ids) => tx.chatMessage.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      ),
      check(
        incoming.applications.flatMap((a) => a.notes.map((x) => x.id)),
        (ids) => tx.note.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      ),
      check(
        incoming.applications.flatMap((a) => (a.offer ? [a.offer.id] : [])),
        (ids) => tx.offer.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      ),
      check(
        incoming.applications.flatMap((a) => a.interviews.map((x) => x.id)),
        (ids) => tx.interview.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      ),
      check(
        incoming.applications.flatMap((a) => a.knownGaps.map((x) => x.id)),
        (ids) => tx.knownGap.findMany({ where: { id: { in: ids } }, select: { id: true } }),
      ),
      check(incoming.postings.map((x) => x.id), (ids) => tx.posting.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.searches.map((x) => x.id), (ids) => tx.postingSearch.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.postingFinds.map((x) => x.id), (ids) => tx.postingFind.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.agentCandidates.map((x) => x.id), (ids) => tx.agentCandidate.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.agentSearches.map((x) => x.id), (ids) => tx.agentSearch.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.agentCandidateSearches.map((x) => x.id), (ids) => tx.agentCandidateSearch.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.startups.map((x) => x.id), (ids) => tx.startup.findMany({ where: { id: { in: ids } }, select: { id: true } })),
      check(incoming.notificationChannels.map((x) => x.id), (ids) => tx.notificationChannel.findMany({ where: { id: { in: ids } }, select: { id: true } })),
    ]);
  });

  return remap;
}
