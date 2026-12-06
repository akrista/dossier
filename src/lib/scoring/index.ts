import "server-only";

import { AiError, type AiErrorKind } from "@/lib/ai/errors";
import { fitFromAnswers, type PostingFit } from "@/lib/fit";

import { loadScoringConfigChain, type ScoringConfig } from "./config";
import { SCORING_MODELS } from "./models";
import type { ScoringPosting, ScoringProfile } from "./questions";
import type { Scorer } from "./scorers";

export { loadScoringProfile } from "./profile";

// Scoring a posting against a profile (#208, #274, E25): the scoring model
// Settings → Scoring chose answers the engine's questions, and Dossier adds
// the answers up with the weights and caps (factors.ts). Positions' Score,
// New application's score and the job agent all come here.

const FAILOVER_ERROR_KINDS = new Set<AiErrorKind>([
  "auth",
  "rate-limited",
  "busy",
  "unreachable",
  "provider",
  "timeout",
]);

function shouldFailover(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false;
  return error instanceof AiError && FAILOVER_ERROR_KINDS.has(error.kind);
}

/** Scores one posting against one profile; `scoredWith` is kept with the score (PostingScore). */
export type PostingScorer = (posting: ScoringPosting, profile: ScoringProfile, signal: AbortSignal) => Promise<{ data: PostingFit; scoredWith: string }>;

/** Why postings can't be scored, in words, or null when the chosen scoring model is set up. */
export async function scoringProblem(config?: ScoringConfig): Promise<string | null> {
  if (config) {
    return SCORING_MODELS[config.scorer].problem(config);
  }
  const chain = await loadScoringConfigChain();
  let firstProblem: string | null = null;
  for (const leg of chain) {
    const problem = await SCORING_MODELS[leg.scorer].problem(leg);
    if (!problem) return null;
    firstProblem ??= problem;
  }
  return firstProblem;
}

/**
 * The scoring model Settings → Scoring chose, set up once for any number of
 * postings, with single-retry failover when both BYOK and global keys exist.
 * Fails as an AiError when it isn't set up.
 */
export async function loadPostingScorer(): Promise<PostingScorer> {
  const chain = await loadScoringConfigChain();
  const loaded: Array<Awaited<ReturnType<ScoringModelLoader>>> = [];
  let firstError: unknown;
  for (const config of chain) {
    try {
      loaded.push(await SCORING_MODELS[config.scorer].load(config));
    } catch (error) {
      firstError ??= error;
    }
  }
  if (loaded.length === 0) throw firstError;
  const [primary, secondary] = loaded;
  return async (posting, profile, signal) => {
    let result: Awaited<ReturnType<typeof primary>>;
    try {
      result = await primary(posting, profile, signal);
    } catch (error) {
      if (!secondary || !shouldFailover(error, signal)) throw error;
      result = await secondary(posting, profile, signal);
    }
    return { data: fitFromAnswers(result.answers), scoredWith: result.scoredWith };
  };
}

type ScoringModelLoader = (typeof SCORING_MODELS)[Scorer]["load"];

/** "Test connection" for a scoring model (E25-2): one short question, timed. */
export async function testScorer(scorer: Scorer, timeoutMs: number): Promise<{ connected: true; model: string; seconds: number } | { connected: false; message: string }> {
  const chain = await loadScoringConfigChain(scorer);
  const ready: ScoringConfig[] = [];
  let firstProblem: string | null = null;
  for (const leg of chain) {
    const problem = await SCORING_MODELS[scorer].problem(leg);
    if (!problem) {
      ready.push(leg);
    } else {
      firstProblem ??= problem;
    }
  }
  if (ready.length === 0) return { connected: false, message: firstProblem ?? "Scoring model is not configured." };
  const started = performance.now();
  try {
    let model: string;
    try {
      ({ model } = await SCORING_MODELS[scorer].test(ready[0], timeoutMs));
    } catch (error) {
      if (!ready[1] || !shouldFailover(error)) throw error;
      ({ model } = await SCORING_MODELS[scorer].test(ready[1], timeoutMs));
    }
    return { connected: true, model, seconds: Math.round((performance.now() - started) / 100) / 10 };
  } catch (error) {
    if (error instanceof AiError) return { connected: false, message: error.message };
    throw error;
  }
}
