import "server-only";

import { JobStatus } from "@/generated/prisma/enums";
import { currentUserId, isStrictTenantMode, runUnscoped } from "@/lib/auth/user-context";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { loadGlobalSettings } from "@/lib/settings-data";

import { removeOldZips } from "./zip-pdfs";

// A finished job is only needed for a while: for a reload to find it again,
// for Undo on its toast, for a resume reading or a New application draft
// still waiting to be used. What it holds (a posting, a resume's text,
// drafts) is either in an application by then or was never used, so it's
// deleted once it's older than "Keep task data for" in Settings → Data and backups.
// A plain timer in this process, like the nightly backups.

const HOUR_MS = 60 * 60 * 1000;
const PORTAL_USAGE_RETENTION_MS = 366 * 24 * HOUR_MS;
/** How often the sweep runs. */
const EVERY_MS = 15 * 60 * 1000;

/** Deletes finished jobs older than the retention, zips nobody downloaded, expired Claude pastes (#221), and >366d portal usage rows; returns how many jobs went. */
export async function sweepFinishedJobs(now = new Date(), hours?: number): Promise<number> {
  const keep = hours ?? (await loadGlobalSettings()).jobRetentionHours;
  const cutoff = new Date(now.getTime() - keep * HOUR_MS);
  const portalUsageCutoff = new Date(now.getTime() - PORTAL_USAGE_RETENTION_MS);
  const uid = currentUserId();
  const jobWhere = {
    status: { in: [JobStatus.DONE, JobStatus.FAILED] },
    OR: [{ finishedAt: { lt: cutoff } }, { finishedAt: null, updatedAt: { lt: cutoff } }],
  };

  if (uid) {
    const { count } = await prisma.job.deleteMany({ where: jobWhere });
    await removeOldZips(now.getTime(), uid);
    await prisma.claudePaste.deleteMany({ where: { expiresAt: { lte: now } } });
    await prisma.portalUsage.deleteMany({ where: { createdAt: { lt: portalUsageCutoff } } });
    return count;
  }

  return runUnscoped(async () => {
    const { count } = await prisma.job.deleteMany({ where: jobWhere });
    await prisma.claudePaste.deleteMany({ where: { expiresAt: { lte: now } } });
    await prisma.portalUsage.deleteMany({ where: { createdAt: { lt: portalUsageCutoff } } });
    if (!isStrictTenantMode()) {
      await removeOldZips(now.getTime(), "");
    }
    if ((prisma as { user?: { findMany?: unknown } }).user) {
      const users = await prisma.user.findMany({ select: { id: true } });
      for (const user of users) {
        await removeOldZips(now.getTime(), user.id);
      }
    }
    return count;
  });
}

const globalForSweep = globalThis as unknown as { jobSweepTimer?: ReturnType<typeof setInterval> };

/** Sweeps now and every 15 minutes, once per process (dev reloads keep the timer they have). */
export function startJobSweep(): void {
  if (globalForSweep.jobSweepTimer) return;
  const sweep = () => void sweepFinishedJobs().catch((error: unknown) => logServerError("job sweep", error));
  globalForSweep.jobSweepTimer = setInterval(sweep, EVERY_MS);
  // Don't keep the process alive just for this.
  globalForSweep.jobSweepTimer.unref?.();
  sweep();
}
