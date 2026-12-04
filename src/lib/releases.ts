// Where Dossier's releases are published, for the update check and its
// notice (update-check.ts, the sidebar). Safe to use in the browser.

export const RELEASES_REPOSITORY = "akrista/dossier";
/** The repository's page, for credits and support (the sidebar). */
export const REPOSITORY_URL = `https://github.com/${RELEASES_REPOSITORY}`;
/** The maintainer's Buy Me a Coffee page, for donations (the sidebar). */
export const COFFEE_URL = "https://buymeacoffee.com/aientech";
/** The invite to Dossier's Discord server, where job seekers help each other (the sidebar). */
export const DISCORD_URL = "https://discord.gg/4pfxADVSf9";
/** How to update, in the wiki. */
export const UPGRADE_GUIDE_URL = `${REPOSITORY_URL}/wiki/Upgrading`;

/** Resolves DOSSIER_RELEASES_REPO: null when disabled ("off"), else owner/repo. */
export function resolveReleasesRepository(configured?: string): string | null {
  if (configured?.toLowerCase() === "off") return null;
  return configured?.trim() || RELEASES_REPOSITORY;
}

export function repositoryUrlFor(configured?: string): string {
  const repo = resolveReleasesRepository(configured) ?? RELEASES_REPOSITORY;
  return `https://github.com/${repo}`;
}

export function upgradeGuideUrlFor(configured?: string): string {
  return `${repositoryUrlFor(configured)}/wiki/Upgrading`;
}

/** Strips "v" or a fork tag prefix ("v0.2.0" or "akrista-v0.2.0" -> "0.2.0"). */
export function normalizeVersion(version: string): string {
  return version.trim().replace(/^(?:[a-z0-9_.-]+-)?v(?=\d)/i, "");
}

/** A published release: its version, without the tag prefix, and its page on GitHub. */
export type Release = { version: string; url: string };

/** 1.10.0 is newer than 1.9.2; anything after "-" (a pre-release) is ignored. */
export function isNewer(candidate: string, current: string): boolean {
  const parts = (version: string) => normalizeVersion(version).split("-")[0].split(".").map((part) => Number(part) || 0);
  const [a, b] = [parts(candidate), parts(current)];
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}
