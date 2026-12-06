import "server-only";

import { createHash } from "node:crypto";

import { Client } from "pg";

import { currentUserId } from "@/lib/auth/user-context";
import { isSqliteUrl, usesSqlite } from "@/lib/database";
import { env } from "@/lib/env";
import { logServerError } from "@/lib/log";
import { prisma } from "@/lib/prisma";

export const AGENT_SCAN_LOCK_ID = 621746003;

/** Deterministic positive 31-bit advisory lock ID per user so one user's scan never blocks another's. */
export function agentScanLockIdFor(userId = currentUserId()): number {
  if (!userId) return AGENT_SCAN_LOCK_ID;
  const hash = createHash("sha256").update(`agent-scan:${userId}`).digest();
  return (hash.readUInt32BE(0) & 0x7fffffff) || 1;
}

/** Read-only screen status. Never acquire the execution lock just to render:
 * a Server Action refresh can race the scan job it has just queued. */
export async function isAgentScanRunning(): Promise<boolean> {
  const uid = currentUserId();
  if (usesSqlite()) return scanSet().has(uid);
  const lockId = agentScanLockIdFor(uid);
  const [row] = await prisma.$queryRaw<{ running: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = 0
    AND objid = ${lockId}::oid AND objsubid = 1 AND granted
    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
  ) AS running`;
  return row.running;
}

/** A dedicated session lock, not an idle Prisma transaction with a timeout.
 * It spans provider calls and evaluation, and dies with the connection on a
 * process restart. A slow model must not outlive a transaction timeout and
 * silently lose the scan lock. The optional URL also isolates database tests.
 * This serializes scans only, not imports/wipes or independent draft jobs.
 */
export async function withAgentScanLock<T>(work: (signal: AbortSignal) => Promise<T>, connectionString = env.DATABASE_URL): Promise<T | null> {
  const uid = currentUserId();
  if (isSqliteUrl(connectionString)) return withProcessScanLock(uid, work);
  const lockId = agentScanLockIdFor(uid);
  const client = new Client({ connectionString });
  const controller = new AbortController();
  client.on("error", () => controller.abort());
  try {
    await client.connect();
    const result = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1::bigint) AS locked", [lockId]);
    if (!result.rows[0].locked) return null;
    // Closing this dedicated connection in finally releases the session lock.
    return await work(controller.signal);
  } finally {
    // Also clean up a failed connect, and never mask the useful work/connect
    // error with a secondary connection-close failure.
    await client.end().catch((error: unknown) => logServerError("job agent scan lock cleanup", error));
  }
}

// On SQLite, Dossier is one process on one file (the desktop app, or one
// container), so the scan lock is held per user in that process.
const globalForScan = globalThis as unknown as { agentScanRunningUsers?: Set<string> };
const scanSet = () => (globalForScan.agentScanRunningUsers ??= new Set());

async function withProcessScanLock<T>(uid: string, work: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const active = scanSet();
  if (active.has(uid)) return null;
  active.add(uid);
  try {
    return await work(new AbortController().signal);
  } finally {
    active.delete(uid);
  }
}
