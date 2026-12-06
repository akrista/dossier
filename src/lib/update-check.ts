import "server-only";

import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { loadGlobalSettings, saveGlobalSettings } from "@/lib/settings-data";
import type { SettingsData } from "@/lib/settings";
import { appVersion } from "@/lib/version";
import { isNewer, normalizeVersion, resolveReleasesRepository, type Release } from "@/lib/releases";

// The update check (E10-9, SET-12, PRD §11): "Check for updates" in
// Settings → About, and once on each day Dossier is used while "Check for
// updates daily" is on. All it sends is a request for the project's latest
// GitHub release. The newest release it has seen is kept in Settings, and the
// sidebar tells the user about it while it's newer than this version.

export type UpdateCheck =
  | { status: "latest"; version: string }
  | { status: "newer"; version: string; url: string }
  | { status: "unknown" };

const activeRepository = () => resolveReleasesRepository(env.DOSSIER_RELEASES_REPO);

/** A release page is only ever linked on the configured GitHub repository. */
const isReleasePage = (url: string, repository = activeRepository()) => Boolean(repository && url.startsWith(`https://github.com/${repository}/`));

/**
 * Asks GitHub for the latest release; null when it can't tell (offline,
 * slow, disabled via DOSSIER_RELEASES_REPO=off, or an answer that doesn't look like a release).
 */
export async function latestRelease(fetchImpl: typeof fetch = fetch, base = env.DOSSIER_UPDATES_TEST_BASE_URL): Promise<Release | null> {
  const repository = activeRepository();
  if (!repository) return null;
  try {
    const response = await fetchImpl(`${base ?? "https://api.github.com"}/repos/${repository}/releases/latest`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "Dossier" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!response.ok) return null;
    const release = (await response.json()) as { tag_name?: unknown; html_url?: unknown };
    if (typeof release.tag_name !== "string" || typeof release.html_url !== "string" || !isReleasePage(release.html_url, repository)) return null;
    return { version: normalizeVersion(release.tag_name), url: release.html_url };
  } catch {
    return null;
  }
}

/** What a release means for this version. */
export function updateStatus(release: Release | null, current = appVersion): UpdateCheck {
  if (!release) return { status: "unknown" };
  return isNewer(release.version, current) ? { status: "newer", ...release } : { status: "latest", version: current };
}

/** Asks for the latest release and keeps it, so the sidebar can tell the user. */
export async function checkForUpdate(fetchImpl: typeof fetch = fetch, current = appVersion): Promise<UpdateCheck> {
  const release = await latestRelease(fetchImpl);
  if (release) await saveGlobalSettings({ latestVersion: release.version, latestVersionUrl: release.url });
  return updateStatus(release, current);
}

/** The newer release this install knows of, if any. */
export function availableUpdate(
  settings: Pick<SettingsData, "latestVersion" | "latestVersionUrl">,
  current = appVersion,
): Release | null {
  const { latestVersion: version, latestVersionUrl: url } = settings;
  return version && url && isReleasePage(url) && isNewer(version, current) ? { version, url } : null;
}

/** The release the sidebar tells the user about: a newer one, unless "Not now" hid it (or a newer one still). */
export function updateNotice(
  settings: Pick<SettingsData, "latestVersion" | "latestVersionUrl" | "updateDismissed">,
  current = appVersion,
): Release | null {
  const update = availableUpdate(settings, current);
  return update && (!settings.updateDismissed || isNewer(update.version, settings.updateDismissed)) ? update : null;
}

/** Production servers check daily while the setting is on and a release repository is configured; development servers and tests never do. */
export function dailyCheckRuns(): boolean {
  return process.env.NODE_ENV === "production" && activeRepository() !== null;
}

/** The calendar day in UTC: "2026-10-18". */
const utcDay = (date: Date) => date.toISOString().slice(0, 10);

const globalForCheck = globalThis as unknown as { updateCheckDay?: string };

type DailyOptions = { now?: Date; runs?: boolean; fetchImpl?: typeof fetch };

/**
 * Checks for an update unless it has already today. Past the first page load
 * of the day, it returns without touching the database. The day is saved
 * before asking, so a check that fails isn't tried again until the next day.
 */
export async function checkIfNewDay({ now = new Date(), runs = dailyCheckRuns(), fetchImpl = fetch }: DailyOptions = {}): Promise<
  "checked" | "skipped"
> {
  if (!runs) return "skipped";
  const day = utcDay(now);
  // Set before anything async, so pages loading together don't check twice.
  if (globalForCheck.updateCheckDay === day) return "skipped";
  globalForCheck.updateCheckDay = day;

  const settings = await loadGlobalSettings();
  if (!settings.updateCheck || settings.updateCheckDay === day) return "skipped";
  await saveGlobalSettings({ updateCheckDay: day });
  await checkForUpdate(fetchImpl);
  return "checked";
}

/** Run by the signed-in layout after each page load (see after()). Never throws. */
export async function checkForUpdatesDaily(): Promise<void> {
  await checkIfNewDay().catch((error: unknown) => logServerError("update check", error));
}
