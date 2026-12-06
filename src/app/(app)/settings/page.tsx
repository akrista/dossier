import type { Metadata } from "next";
import { headers } from "next/headers";

import { KeyPreference, UserRole } from "@/generated/prisma/enums";
import { loadAiConfig, loadAiSettingsView } from "@/lib/ai/config";
import { isStrictTenantMode } from "@/lib/auth/user-context";
import { verifySession } from "@/lib/auth/session";
import { agentPortal, jobSearchView, loadJobSearchConfig } from "@/lib/job-search/config";
import { portalUpdates } from "@/lib/portals/updates";
import { COUNTRIES } from "@/lib/job-search/countries";
import { isDesktopApp } from "@/lib/desktop";
import { loadSearch } from "@/lib/posting-searches";
import { agentPortals } from "@/lib/agent/run";
import { listAgentSearches } from "@/lib/agent/searches";
import { providerOption } from "@/lib/ai/provider-options";
import { lastNightlyBackup } from "@/lib/backup-schedule";
import { backupsRootDir } from "@/lib/backups";
import { mcpUrl } from "@/lib/connector/oauth";
import { exportFileName } from "@/lib/data-export";
import { isSqliteUrl } from "@/lib/database";
import { env } from "@/lib/env";
import { redirectUri } from "@/lib/google/oauth";
import { googleClientView, googleView, requestOrigin, whenRan } from "@/lib/settings-views";
import { lastKnownTimeZone, userTimeZone } from "@/lib/time-zone";
import { upgradeGuideUrlFor } from "@/lib/releases";
import { appVersion } from "@/lib/version";
import { prisma } from "@/lib/prisma";
import { loadProfileName } from "@/lib/profile-data";
import { loadUserQuotaOverview } from "@/lib/quotas/overview";
import { scoringProblem } from "@/lib/scoring";
import { loadScoringConfig, scoringView } from "@/lib/scoring/config";
import { agentCoversOf } from "@/lib/settings";
import { loadGlobalSettings, loadSettings } from "@/lib/settings-data";
import { loadSettingsStatus } from "@/lib/settings-status-data";
import { availableUpdate } from "@/lib/update-check";
import { USAGE_PING_HOST, usagePingChoice } from "@/lib/usage-ping";

import { AccountSection } from "./account-section";
import { AgentSection } from "./agent-section";
import { PortalCatalog } from "./browse-portals";
import { AiBehaviour } from "./ai-behaviour";
import { AiDataFlows } from "./ai-data-flows";
import { AiProviderSection } from "./ai-provider-section";
import { DataSection } from "./data-section";
import { DocumentsSection } from "./documents-section";
import { GoogleSection } from "./google-section";
import { GoogleNotice } from "./google-notice";
import { JobSearchSection } from "./job-search-section";
import { ScoringSection } from "./scoring-section";
import { AboutSection, type AboutFacts, type UsagePingView } from "./about-section";
import { ConnectorSection } from "./connector-section";
import { NotificationsSection } from "./notifications-section";
import { settingsSectionFromParam } from "./sections";
import { SettingsOverview } from "./settings-overview";
import { SettingsScreen } from "./settings-screen";
import { listProfiles, profileSearchDefaults } from "@/lib/profiles";
import { listChannels, listDeliveries } from "@/lib/notifications/store";

export const metadata: Metadata = { title: "Settings" };

/** Settings (PRD §6.8); the section is in `?section=` (E10-1), and without one the overview (E34-2). */
export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const session = await verifySession();
  const isAdmin = isStrictTenantMode() ? session.role === "ADMIN" : (session.role ?? "ADMIN") === "ADMIN";
  const allowGlobalKeys = session.allowGlobalKeys ?? (isStrictTenantMode() ? false : true);
  const params = await searchParams;
  const section = settingsSectionFromParam(params.section);
  const needsQuotaOverview = section === "ai" || section === "scoring" || section === "jobs";
  const [settings, globalSettings, status, aiView, quotaOverview] = await Promise.all([
    loadSettings(),
    loadGlobalSettings(),
    loadSettingsStatus(),
    section === "ai" ? loadAiSettingsView() : null,
    needsQuotaOverview ? loadUserQuotaOverview() : Promise.resolve(undefined),
  ]);
  const effectiveKeyPreference =
    section === "ai" || section === "scoring" || section === "jobs" || section === "account"
      ? (session.keyPreference ?? globalSettings.keyPreference ?? KeyPreference.USER_FIRST)
      : KeyPreference.USER_FIRST;
  const hasPersonalKey =
    section === "ai"
      ? Boolean(settings.apiKeyEnc)
      : section === "scoring"
        ? Boolean(settings.typesafeKeyEnc || settings.decisionsKeyEnc || settings.openrouterScoringKeyEnc)
        : Boolean(settings.jsearchKeyEnc || (settings.adzunaAppId && settings.adzunaKeyEnc) || Object.keys(settings.portalKeysEnc).length > 0);

  return (
    <SettingsScreen
      section={section}
      status={status}
      aside={aiView ? <AiDataFlows initial={{ provider: aiView.provider, baseUrl: aiView.baseUrl }} /> : section === "jobs" ? <PortalCatalog /> : undefined}
    >
      {(section === "ai" || section === "scoring" || section === "jobs") && (
        <p role="note" className="rounded-card border border-line-card bg-card px-4 py-3 text-meta text-muted">
          {!allowGlobalKeys
            ? `Your account requires your own API key (BYOK). Add your personal key below to use ${section === "ai" ? "AI features" : section === "scoring" ? "dedicated scoring models" : "job search sources that require a key"}.`
            : effectiveKeyPreference === KeyPreference.GLOBAL_FIRST
              ? `Key policy: Global key first (${KeyPreference.GLOBAL_FIRST}). Requests use the server's global key first${hasPersonalKey ? " and automatically fail over to your personal key if the global key fails." : ". You can optionally add a personal fallback key below."}`
              : `Key policy: Personal key first (${KeyPreference.USER_FIRST}). ${hasPersonalKey ? "Requests use your personal key first and automatically fail over to the server's global key on error." : "No personal key saved — requests currently use the server's global key when configured."}`}
        </p>
      )}
      {section === "overview" ? (
        <SettingsOverview status={status} />
      ) : aiView ? (
        <>
          <AiProviderSection initial={aiView} quotaOverview={quotaOverview} />
          <AiBehaviour initial={{ creativity: settings.creativity, strict: settings.strict, showDiff: settings.showDiff, dailyNoteAi: settings.dailyNoteAi }} />
        </>
      ) : section === "jobs" ? (
        <JobSearchSection initial={await jobSearchViewWithUpdates()} archiveDays={settings.archiveAfterDays} quotaOverview={quotaOverview} />
      ) : section === "scoring" ? (
        <ScoringSection initial={scoringView(await loadScoringConfig())} quotaOverview={quotaOverview} />
      ) : section === "agent" ? (
        <AgentSection
          initial={{
            enabled: settings.agentEnabled,
            hour: settings.agentHour,
            covers: agentCoversOf(settings),
            maxScores: settings.agentMaxScores,
            maxDrafts: settings.agentMaxDrafts,
            autoDraft: settings.agentAutoDraft,
          }}
          searches={await listAgentSearches()}
          suggestedQuery={(await loadSearch())?.query}
          profiles={await Promise.all((await listProfiles()).map(async (profile) => ({ ...profile, defaults: await profileSearchDefaults(profile.id) })))}
          source={agentPortal(await loadJobSearchConfig())}
          sources={agentPortals(await loadJobSearchConfig())}
          scoring={await scoringReadiness()}
          countries={COUNTRIES}
          timeZone={await lastKnownTimeZone()}
          onlyWhileOpen={isDesktopApp()}
        />
      ) : section === "notifications" ? (
        <NotificationsSection initial={{ channels: await listChannels(), log: await listDeliveries() }} />
      ) : section === "google" ? (
        <>
          <GoogleNotice outcome={typeof params.google === "string" ? params.google : null} />
          <GoogleSection
            connection={await googleView()}
            client={await googleClientView()}
            browserTimeZone={(await userTimeZone()) ?? null}
            redirectUri={redirectUri(await requestOrigin())}
            isAdmin={isAdmin}
            inDesktopApp={isDesktopApp()}
            initial={{
              gmailRead: settings.gmailRead,
              gmailScope: settings.gmailScope,
              gmailInterval: settings.gmailInterval,
              calendarAvailability: settings.calendarAvailability,
              calendarEvents: settings.calendarEvents,
              calendarId: settings.calendarId,
              workDays: settings.workDays,
              workStart: settings.workStart,
              workEnd: settings.workEnd,
              workTimeZone: settings.workTimeZone,
              slotMinutes: settings.slotMinutes,
              bufferMinutes: settings.bufferMinutes,
            }}
          />
        </>
      ) : section === "connector" ? (
        <ConnectorSection
          initial={{ on: settings.connectorEnabledAt !== null, redirects: settings.connectorRedirects }}
          address={mcpUrl(env.DOSSIER_PUBLIC_URL ?? (await requestOrigin()))}
          inDesktopApp={isDesktopApp()}
        />
      ) : section === "account" ? (
        <AccountSection
          initial={{
            email: session.userEmail ?? "admin",
            name: session.userName ?? "",
            role: session.role ?? UserRole.ADMIN,
            allowGlobalKeys,
            effectiveKeyPreference,
          }}
        />
      ) : section === "data" ? (
        <DataSection
          hasApiKey={
            [
              settings.apiKeyEnc,
              settings.jsearchKeyEnc,
              settings.adzunaKeyEnc,
              settings.typesafeKeyEnc,
              settings.decisionsKeyEnc,
              settings.openrouterScoringKeyEnc,
            ].some((key) => key !== null) || Object.keys(settings.portalKeysEnc).length > 0
          }
          exportName={exportFileName()}
          backups={{
            on: isAdmin ? globalSettings.nightlyBackup : false,
            retentionDays: env.DOSSIER_BACKUP_RETENTION_DAYS,
            dir: isAdmin ? backupsRootDir() : "",
            lastRun: isAdmin ? whenRan(await lastNightlyBackup()) : null,
            problem: isAdmin ? globalSettings.backupProblem : null,
            onlyWhileOpen: isDesktopApp(),
          }}
          jobRetentionHours={globalSettings.jobRetentionHours}
          isAdmin={isAdmin}
        />
      ) : section === "documents" ? (
        <DocumentsSection
          // Only these fields: the settings also hold the encrypted API key, which never leaves the server.
          initial={{
            paper: settings.paper,
            dateFormat: settings.dateFormat,
            defaultTone: settings.defaultTone,
            docLanguage: settings.docLanguage,
            customLanguages: settings.customLanguages,
            fileNamePattern: settings.fileNamePattern,
            includeRefs: settings.includeRefs,
            documentsToWrite: settings.documentsToWrite,
          }}
          preview={await filePreview()}
        />
      ) : (
        <AboutSection
          facts={await aboutFacts(session, isAdmin)}
          usagePing={isAdmin ? usagePingView(globalSettings) : { host: USAGE_PING_HOST, choice: null, source: null, id: null, production: false }}
          updates={{
            daily: isAdmin ? globalSettings.updateCheck : false,
            available: isAdmin ? availableUpdate(globalSettings) : null,
            disabled: env.DOSSIER_RELEASES_REPO === "off",
            upgradeGuideUrl: upgradeGuideUrlFor(env.DOSSIER_RELEASES_REPO),
          }}
          isAdmin={isAdmin}
        />
      )}
    </SettingsScreen>
  );
}

/** What scores the job agent's postings, and whether it's set up (#274). */
async function scoringReadiness() {
  const config = await loadScoringConfig();
  return { scorer: config.scorer, ready: (await scoringProblem(config)) === null };
}




/** The file name preview uses your name and your latest application, or sample values (SET-8). */
async function filePreview() {
  const [name, latest] = await Promise.all([
    loadProfileName(),
    prisma.application.findFirst({ where: { awaitingReview: false }, orderBy: { createdAt: "desc" }, select: { company: true, role: true } }),
  ]);
  return {
    name: name.trim() || "Jane Doe",
    company: latest?.company.trim() || "Ledgerly",
    role: latest?.role.trim() || "Senior Product Designer",
  };
}


/** "12.4 MB" */
function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

/** The About rows (SET-12). */
async function aboutFacts(session: { userEmail?: string; role?: UserRole }, isAdmin: boolean): Promise<AboutFacts> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host")?.split(",")[0]?.trim() || requestHeaders.get("host") || "Unknown";
  const sqlite = isSqliteUrl(env.DATABASE_URL);
  const [databaseRows, ai, applications] = await Promise.all([
    isAdmin
      ? sqlite
        ? prisma.$queryRaw<{ size: bigint }[]>`SELECT page_count * page_size AS size FROM pragma_page_count(), pragma_page_size()`
        : prisma.$queryRaw<{ size: bigint }[]>`SELECT pg_database_size(current_database()) AS size`
      : Promise.resolve(null),
    loadAiConfig(),
    prisma.application.count({ where: { awaitingReview: false } }),
  ]);
  const signInFact = session.userEmail
    ? `${session.userEmail} · ${isAdmin ? "Administrator" : "User"}`
    : "set via DOSSIER_PASSWORD";
  const dbEngine = sqlite ? "SQLite" : "PostgreSQL";
  return [
    { label: "Version", value: appVersion },
    { label: "Server", value: host },
    { label: "Database", value: databaseRows?.[0] ? `${dbEngine} · ${formatBytes(Number(databaseRows[0].size))}` : dbEngine },
    { label: "Sign-in", value: isDesktopApp() ? "none, on this computer" : signInFact },
    { label: "AI", value: [providerOption(ai.provider).name, ai.model].filter(Boolean).join(" · ") },
    { label: "Applications", value: String(applications) },
  ];
}

/** The usage ping's switch in About (#172): the answer in effect, who gave it, and the install ID. */
function usagePingView(globalSettings: Awaited<ReturnType<typeof loadGlobalSettings>>): UsagePingView {
  return { host: USAGE_PING_HOST, ...usagePingChoice(globalSettings), id: globalSettings.usagePingId, production: process.env.NODE_ENV === "production" };
}

/** Settings → Job search's portals, each with its update from the catalog (E23-5). */
async function jobSearchViewWithUpdates() {
  const config = await loadJobSearchConfig();
  return jobSearchView(config, await portalUpdates(config));
}
