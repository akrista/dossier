import "server-only";

import { KeySource } from "@/generated/prisma/enums";
import { checkQuota } from "@/lib/quotas";

import {
  credentialsChainFor,
  credentialsFor,
  enabledPortals,
  loadJobSearchConfigChain,
  requestContext,
  type JobSearchConfig,
} from "./config";
import { JobSearchError, type JobSearchProblem } from "./errors";
import { postingDetails, searchPostings } from "./index";
import { isJobSource, type FoundPosting, type JobSource, type SearchPage, type SearchProblem, type SearchQuery } from "./search";

// Asking a job source from Find jobs (E14-6): a page of postings, or what
// went wrong in words for the screen. Kept searches are in
// src/lib/posting-searches.ts.

const FAILOVER_PROBLEMS = new Set<JobSearchProblem>(["key", "quota", "unavailable"]);

export function shouldFailoverJobSearchError(error: unknown): boolean {
  return error instanceof JobSearchError && FAILOVER_PROBLEMS.has(error.problem);
}

function keySourceForPortal(config: JobSearchConfig | undefined, source: JobSource): KeySource {
  if (!config) return KeySource.USER;
  const portal = config.portals?.find((p) => p.id === source);
  if (portal?.config?.fields && !portal.config.fields.some((f) => f.type === "secret")) {
    return KeySource.USER;
  }
  if (config.keySource) return config.keySource;
  const usesEnvKey = portal?.keys ? Object.values(portal.keys).some((k) => k.state === "env") : false;
  return usesEnvKey ? KeySource.GLOBAL : KeySource.USER;
}

function resolvePortalCandidates(configs: JobSearchConfig[], source: JobSource) {
  const creds = credentialsChainFor(configs, source);
  return creds.map((fields, idx) => {
    const serialized = JSON.stringify(fields);
    const matchingConfig =
      configs.find((cfg) => {
        try {
          return JSON.stringify(credentialsFor(cfg, source)) === serialized;
        } catch {
          return false;
        }
      }) ?? configs[idx];
    return {
      fields,
      keySource: keySourceForPortal(matchingConfig, source),
    };
  });
}

/**
 * One page for `query` from `source`, the one chosen in Settings unless
 * given (a kept search goes on with the source it ran on).
 */
export async function askSource(
  query: SearchQuery,
  { source, next = null }: { source?: JobSource; next?: string | null } = {},
): Promise<({ ok: true; source: JobSource } & SearchPage) | SearchProblem> {
  const configs = await loadJobSearchConfigChain();
  const [primary] = configs;
  const from = source ?? enabledPortals(primary)[0];
  if (!from) return { ok: false, problem: "off", message: "Switch on a portal in Settings → Job search first." };
  if (!query.country) return { ok: false, problem: "no-country", message: "Choose a country to search in." };
  try {
    const candidates = resolvePortalCandidates(configs, from);
    const baseCtx = requestContext(from);
    let lastError: unknown;
    for (let i = 0; i < candidates.length; i++) {
      const leg = candidates[i];
      const quota = await checkQuota({ keySource: leg.keySource, target: { kind: "portal", portal: from } });
      if (!quota.allowed) {
        lastError = new JobSearchError("quota", quota.message);
        continue;
      }
      try {
        const page = await searchPostings(from, leg.fields, query, next, { ...baseCtx, keySource: leg.keySource });
        return { ok: true, source: from, ...page };
      } catch (error) {
        lastError = error;
        if (i < candidates.length - 1 && shouldFailoverJobSearchError(error)) {
          continue;
        }
        throw error;
      }
    }
    throw lastError ?? new JobSearchError("quota", "Search quota is exhausted.");
  } catch (error) {
    if (error instanceof JobSearchError) return { ok: false, problem: error.problem, message: error.message };
    throw error;
  }
}

/**
 * The whole text of a posting, from its own source (which may no longer be
 * the one chosen, for a saved posting); null when it can't be had.
 */
export async function fullText(posting: FoundPosting): Promise<string | null> {
  if (posting.complete) return posting.description;
  // Read first: it makes the portals the user added known (E23-3). A source that's no longer listed (#269) can't be asked.
  const configs = await loadJobSearchConfigChain();
  if (!isJobSource(posting.source)) return null;
  try {
    const candidates = resolvePortalCandidates(configs, posting.source);
    const baseCtx = requestContext(posting.source);
    for (let i = 0; i < candidates.length; i++) {
      const leg = candidates[i];
      const quota = await checkQuota({ keySource: leg.keySource, target: { kind: "portal", portal: posting.source } });
      if (!quota.allowed) continue;
      try {
        return await postingDetails(posting.source, leg.fields, posting, { ...baseCtx, keySource: leg.keySource });
      } catch (error) {
        if (i < candidates.length - 1 && shouldFailoverJobSearchError(error)) continue;
        throw error;
      }
    }
    return null;
  } catch (error) {
    if (error instanceof JobSearchError) return null;
    throw error;
  }
}
