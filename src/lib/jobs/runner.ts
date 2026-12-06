import "server-only";

import type { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { AiProvider, JobStatus } from "@/generated/prisma/enums";
import { loadAiConfig } from "@/lib/ai/config";
import { AiError } from "@/lib/ai/errors";
import { providerOption } from "@/lib/ai/provider-options";
import { currentUserId, isStrictTenantMode, runUnscoped, runWithUserId } from "@/lib/auth/user-context";
import { logServerError, logServerWarning } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { loadGlobalSettings } from "@/lib/settings-data";
import { withoutNul } from "@/lib/without-nul";

// Long AI tasks run as background jobs (E6-7): the request that starts one
// returns at once with its id, the work goes on in this process, and the
// page follows its named steps (/api/jobs/[id]/events). Progress lives in
// the Job table, so a reloaded page can pick the job up again. Dossier runs
// as a single instance, so an in-process queue is enough.

export type JobContext = {
  /** The job's own id, e.g. to link it to the application it makes. */
  id: string;
  /** Names the step now in progress, e.g. "Reading the posting". */
  step: (name: string) => Promise<void>;
  /** Aborts when the job is cancelled; pass it on to AI calls. */
  signal: AbortSignal;
};

export type JobDefinition<I, R> = {
  type: string;
  input: z.ZodType<I>;
  result: z.ZodType<R>;
  /**
   * Does the work. It may run again on Retry with the same input, so it must
   * write its data idempotently (upsert, or replace in one transaction).
   */
  run: (input: I, context: JobContext) => Promise<R>;
  /**
   * Runs beside the other jobs, outside their limit, because it asks no AI
   * provider: a search across portals (E22-4) shouldn't wait for a letter.
   */
  beside?: boolean;
};

/** What a page learns about a job. */
export type JobView<R = unknown> = {
  id: string;
  type: string;
  status: JobStatus;
  step: string | null;
  error: string | null;
  result: R | null;
};

const JOB_MESSAGES = {
  failed: "Something went wrong while working on this. Try again.",
  interrupted: "Dossier restarted before this finished. Try again.",
  cancelled: "Cancelled.",
} as const;

/** Jobs at once: local models do best with one request at a time (PRD §11). */
const LOCAL_CONCURRENCY = 1;
const HOSTED_CONCURRENCY = 3;

type Listener = (job: JobView) => void;

type RunnerState = {
  definitions: Map<string, JobDefinition<unknown, unknown>>;
  queue: string[];
  /** Jobs that run beside the others, outside the limit (JobDefinition.beside). */
  beside?: Set<string>;
  /** Owning `userId` per queued or running job ID, for fair multi-user scheduling. */
  jobUsers?: Map<string, string>;
  /** Last `userId` dispatched from the shared queue, for round-robin tie-breaking. */
  lastUser?: string;
  running: Map<string, AbortController>;
  listeners: Map<string, Set<Listener>>;
  pumping: boolean;
  repump?: boolean;
};

// On globalThis, so the dev server's hot reloads keep one queue.
const globalForJobs = globalThis as unknown as { jobRunner?: RunnerState };
const state: RunnerState = (globalForJobs.jobRunner ??= {
  definitions: new Map(),
  queue: [],
  running: new Map(),
  listeners: new Map(),
  pumping: false,
});

/** Registers a job type; call at module level where the job is defined. */
export function defineJob<I, R>(definition: JobDefinition<I, R>): JobDefinition<I, R> {
  state.definitions.set(definition.type, definition as JobDefinition<unknown, unknown>);
  return definition;
}

const VIEW_FIELDS = { id: true, type: true, status: true, step: true, error: true, result: true } as const;

export async function getJob(id: string): Promise<JobView | null> {
  return prisma.job.findUnique({ where: { id }, select: VIEW_FIELDS });
}

/** The newest job for something on screen, e.g. "application:<id>", to reattach after a reload. */
export async function findLatestJob(key: string): Promise<JobView | null> {
  return prisma.job.findFirst({ where: { key }, orderBy: { createdAt: "desc" }, select: VIEW_FIELDS });
}

/** Jobs for something on screen that are still queued or running, oldest first, with their input. */
export async function findUnfinishedJobs(key: string): Promise<{ id: string; type: string; input: unknown }[]> {
  return prisma.job.findMany({
    where: { key, status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
    orderBy: { createdAt: "asc" },
    select: { id: true, type: true, input: true },
  });
}

export function isFinished(job: Pick<JobView, "status">): boolean {
  return job.status === JobStatus.DONE || job.status === JobStatus.FAILED;
}

/**
 * Queues a job and returns its id right away. A job that works on an
 * application names it, so deleting the application deletes the job too.
 */
export async function startJob<I, R>(
  definition: JobDefinition<I, R>,
  input: NoInfer<I>,
  options: { key?: string; applicationId?: string } = {},
): Promise<string> {
  defineJob(definition);
  const uid = currentUserId();
  const job = await prisma.job.create({
    data: {
      type: definition.type,
      key: options.key,
      applicationId: options.applicationId,
      input: definition.input.parse(input) as Prisma.InputJsonValue,
    },
    select: { id: true },
  });
  jobUsers().set(job.id, uid);
  if (definition.beside) besideJobs().add(job.id);
  enqueue(job.id);
  return job.id;
}

/** The jobs outside the limit; kept with the queue, so dev reloads keep it. */
const besideJobs = () => (state.beside ??= new Set());
/** Owning `userId` per active job ID; kept with the queue across hot reloads. */
const jobUsers = () => (state.jobUsers ??= new Map());

/** Runs a failed job again, as the same job with the same input. */
export async function retryJob(id: string): Promise<boolean> {
  const uid = currentUserId();
  const { count } = await prisma.job.updateMany({
    where: { id, status: JobStatus.FAILED },
    data: { status: JobStatus.QUEUED, step: null, error: null, result: Prisma.DbNull, startedAt: null, finishedAt: null },
  });
  if (count === 0) return false;
  jobUsers().set(id, uid);
  await notify(id);
  enqueue(id);
  return true;
}

/** Stops a queued or running job owned by the active user; it ends as failed with "Cancelled.". */
export async function cancelJob(id: string): Promise<void> {
  const owned = await prisma.job.findUnique({ where: { id }, select: { id: true, status: true } });
  if (!owned) return;
  const queued = state.queue.indexOf(id);
  if (queued >= 0) {
    state.queue.splice(queued, 1);
    jobUsers().delete(id);
    await finish(id, { status: JobStatus.FAILED, error: JOB_MESSAGES.cancelled });
    return;
  }
  const controller = state.running.get(id);
  if (controller) {
    controller.abort();
    return;
  }
  if (owned.status === JobStatus.QUEUED || owned.status === JobStatus.RUNNING) {
    await finish(id, { status: JobStatus.FAILED, error: JOB_MESSAGES.cancelled });
  }
}

/** Stops every queued or running job that works on an application, e.g. before it's deleted. */
export async function cancelApplicationJobs(applicationId: string): Promise<void> {
  const unfinished = await prisma.job.findMany({
    where: { applicationId, status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
    select: { id: true },
  });
  for (const job of unfinished) await cancelJob(job.id);
}

/** Calls `listener` with the job's state after every change; returns how to stop. */
export function subscribeJob(id: string, listener: Listener): () => void {
  const listeners = state.listeners.get(id) ?? new Set();
  listeners.add(listener);
  state.listeners.set(id, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) state.listeners.delete(id);
  };
}

async function notify(id: string): Promise<void> {
  const listeners = state.listeners.get(id);
  if (!listeners?.size) return;
  const job = await getJob(id);
  if (job) for (const listener of listeners) listener(job);
}

/** Records how a job ended; one deleted meanwhile (its application, a discarded import) just ends. */
async function finish(
  id: string,
  data: { status: JobStatus; result?: Prisma.InputJsonValue; error?: string },
): Promise<void> {
  const { count } = await prisma.job.updateMany({ where: { id }, data: { ...data, finishedAt: new Date() } });
  if (count > 0) await notify(id);
}

function enqueue(id: string): void {
  if (!state.queue.includes(id)) state.queue.push(id);
  void pump();
}

async function loadUserOpts(userId: string): Promise<Parameters<typeof runWithUserId>[2]> {
  if (!userId || !(prisma as { user?: unknown }).user) return {};
  try {
    const user = await runUnscoped(() =>
      prisma.user.findUnique({
        where: { id: userId },
        select: { role: true, allowGlobalKeys: true, keyPreference: true },
      }),
    );
    return user ?? {};
  } catch {
    return {};
  }
}

async function concurrencyForUser(userId: string): Promise<number> {
  try {
    let provider: AiProvider;
    if (userId) {
      const opts = await loadUserOpts(userId);
      provider = (await runWithUserId(userId, () => loadAiConfig(), opts)).provider;
    } else if (isStrictTenantMode()) {
      provider = (await loadGlobalSettings()).provider ?? AiProvider.LOCAL;
    } else {
      provider = (await loadAiConfig()).provider;
    }
    return providerOption(provider).local ? LOCAL_CONCURRENCY : HOSTED_CONCURRENCY;
  } catch {
    return LOCAL_CONCURRENCY;
  }
}

function pickNextFairJobIndex(
  queue: readonly string[],
  beside: ReadonlySet<string>,
  owners: ReadonlyMap<string, string>,
  runningByUser: ReadonlyMap<string, number>,
  limitByUser: ReadonlyMap<string, number>,
  counted: number,
  lastUser: string | undefined,
): number {
  const firstIndexByUser = new Map<string, number>();
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (beside.has(id)) continue;
    const uid = owners.get(id) ?? "";
    const limit = limitByUser.get(uid) ?? LOCAL_CONCURRENCY;
    if (counted >= limit) continue;
    if (!firstIndexByUser.has(uid)) firstIndexByUser.set(uid, i);
  }
  if (firstIndexByUser.size === 0) return -1;

  const users = [...firstIndexByUser.keys()];
  const lastIdx = lastUser !== undefined ? users.indexOf(lastUser) : -1;
  const orderedUsers = lastIdx >= 0 ? [...users.slice(lastIdx + 1), ...users.slice(0, lastIdx + 1)] : users;

  let chosenUser = orderedUsers[0];
  let chosenRunning = runningByUser.get(chosenUser) ?? 0;
  for (let i = 1; i < orderedUsers.length; i++) {
    const candidate = orderedUsers[i];
    const running = runningByUser.get(candidate) ?? 0;
    if (running < chosenRunning) {
      chosenUser = candidate;
      chosenRunning = running;
    }
  }
  return firstIndexByUser.get(chosenUser) ?? -1;
}

function launchJob(id: string): void {
  const beside = besideJobs();
  const owners = jobUsers();
  const controller = new AbortController();
  state.running.set(id, controller);
  void execute(id, controller).finally(() => {
    state.running.delete(id);
    beside.delete(id);
    owners.delete(id);
    void pump();
  });
}

async function pump(): Promise<void> {
  if (state.pumping) {
    state.repump = true;
    return;
  }
  state.pumping = true;
  try {
    do {
      state.repump = false;
      const beside = besideJobs();
      const owners = jobUsers();

      // Jobs marked `beside` start immediately outside AI concurrency limits.
      for (const id of [...state.queue]) {
        if (!beside.has(id)) continue;
        const idx = state.queue.indexOf(id);
        if (idx >= 0) {
          state.queue.splice(idx, 1);
          launchJob(id);
        }
      }

      if (state.queue.length === 0) continue;

      const distinctUsers = [...new Set(state.queue.map((id) => owners.get(id) ?? ""))];
      const limitByUser = new Map<string, number>();
      await Promise.all(
        distinctUsers.map(async (uid) => {
          limitByUser.set(uid, await concurrencyForUser(uid));
        }),
      );

      const runningByUser = new Map<string, number>();
      let counted = 0;
      for (const id of state.running.keys()) {
        if (beside.has(id)) continue;
        counted++;
        const uid = owners.get(id) ?? "";
        runningByUser.set(uid, (runningByUser.get(uid) ?? 0) + 1);
      }

      for (;;) {
        const nextIdx = pickNextFairJobIndex(
          state.queue,
          beside,
          owners,
          runningByUser,
          limitByUser,
          counted,
          state.lastUser,
        );
        if (nextIdx < 0) break;
        const [id] = state.queue.splice(nextIdx, 1);
        const uid = owners.get(id) ?? "";
        state.lastUser = uid;
        counted++;
        runningByUser.set(uid, (runningByUser.get(uid) ?? 0) + 1);
        launchJob(id);
      }
    } while (state.repump);
  } finally {
    state.pumping = false;
  }
}

async function execute(id: string, controller: AbortController): Promise<void> {
  let jobUserId = "";
  let userOpts: Parameters<typeof runWithUserId>[2] = {};
  let type: string | undefined;
  try {
    const job = await runUnscoped(() =>
      prisma.job.update({
        where: { id },
        data: { status: JobStatus.RUNNING, startedAt: new Date() },
        select: { userId: true, type: true, input: true },
      }),
    );
    type = job.type;
    jobUserId = job.userId ?? "";
    if (jobUserId && (prisma as { user?: unknown }).user) {
      const user = await runUnscoped(() =>
        prisma.user.findUnique({
          where: { id: jobUserId },
          select: { role: true, allowGlobalKeys: true, keyPreference: true },
        }),
      );
      if (user) userOpts = user;
    }

    await runWithUserId(
      jobUserId,
      async () => {
        await notify(id);
        // Job types register when their module loads; make sure they all have.
        if (!state.definitions.has(job.type)) await import("./definitions");
        const definition = state.definitions.get(job.type);
        if (!definition) throw new Error(`No job type "${job.type}" is defined.`);

        const result = await definition.run(definition.input.parse(job.input), {
          id,
          signal: controller.signal,
          step: async (name) => {
            // Deleted meanwhile: there's no one left to do it for.
            const { count } = await prisma.job.updateMany({ where: { id }, data: { step: name } });
            if (count === 0) controller.abort();
            else await notify(id);
          },
        });
        // A NUL character can't be saved; the schema checks the result without them, as it will be saved.
        await finish(id, { status: JobStatus.DONE, result: definition.result.parse(withoutNul(result)) as Prisma.InputJsonValue });
      },
      userOpts,
    );
  } catch (error) {
    // AI failures already say what to do; anything else is logged and kept vague.
    const message = controller.signal.aborted
      ? JOB_MESSAGES.cancelled
      : error instanceof AiError
        ? error.message
        : JOB_MESSAGES.failed;
    if (!(error instanceof AiError) && !controller.signal.aborted) logServerError(`job ${id}`, error);
    // What kind of AI failure, and the server's status and error type, never its message (public issue 128).
    if (error instanceof AiError && !controller.signal.aborted) {
      logServerWarning(`job ${id}`, `${type ?? "job"} failed: AI ${error.kind}${error.detail ? ` (${error.detail})` : ""}`);
    }
    await runWithUserId(jobUserId, () => finish(id, { status: JobStatus.FAILED, error: message }), userOpts).catch(
      (cause: unknown) => logServerError(`job ${id}`, cause),
    );
  }
}

/**
 * Called once at startup: jobs a previous process left queued or running
 * can't finish, so they're marked failed and the page offers Retry.
 */
export async function recoverInterruptedJobs(): Promise<number> {
  const { count } = await runUnscoped(() =>
    prisma.job.updateMany({
      where: { status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
      data: { status: JobStatus.FAILED, error: JOB_MESSAGES.interrupted, finishedAt: new Date() },
    }),
  );
  return count;
}
