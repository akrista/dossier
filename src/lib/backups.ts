import "server-only";

import { chmod, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { currentUserId, isStrictTenantMode } from "@/lib/auth/user-context";
import { buildExport } from "@/lib/data-export";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";

// Backups (E10-6, E10-7): per-user exports written to DOSSIER_DATA_DIR/backups/<userId>.
// They never hold the API key in plain text.

export type BackupReason = "before-import" | "nightly" | "manual";

export function isSafeBackupSegment(segment: string): boolean {
  return segment === "_root" || /^[a-zA-Z0-9_-]{1,128}$/.test(segment);
}

export function isSafeBackupFileName(name: string): boolean {
  return /^dossier-backup-[a-zA-Z0-9._-]+\.json$/.test(name) && !name.includes("..");
}

function safeUserSegment(userId: string): string {
  if (!userId) {
    if (isStrictTenantMode()) throw new Error("Refusing backup path access without an authenticated userId.");
    return "";
  }
  const clean = userId.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!clean) throw new Error("Invalid userId for backup directory.");
  return clean;
}

export const backupsRootDir = () => path.join(env.DOSSIER_DATA_DIR, "backups");

export const backupsDir = (userId = currentUserId()): string => {
  const segment = safeUserSegment(userId);
  return segment ? path.join(backupsRootDir(), segment) : backupsRootDir();
};

const pad = (value: number) => String(value).padStart(2, "0");

/** "dossier-backup-nightly-2026-09-28-030000.json", in the server's time zone. */
function backupFileName(reason: BackupReason, now: Date): string {
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `dossier-backup-${reason}-${day}-${time}.json`;
}

/** Writes an export of the active user's data to their backups folder; returns the file's name. */
export async function writeBackup(reason: BackupReason, now = new Date(), userId = currentUserId()): Promise<string> {
  const root = backupsRootDir();
  const dir = backupsDir(userId);
  const data = await buildExport(prisma, { now });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  if (dir !== root) await chmod(dir, 0o700);
  const name = backupFileName(reason, now);
  const filePath = path.join(dir, name);
  await writeFile(filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
  await chmod(filePath, 0o600);
  return name;
}

/** The backup files for `userId`, newest first. */
export async function listBackups(userId = currentUserId()): Promise<{ name: string; modified: Date }[]> {
  const dir = backupsDir(userId);
  const names = (await readdir(dir).catch(() => [])).filter((name) => /^dossier-backup-.*\.json$/.test(name));
  const files = await Promise.all(names.map(async (name) => ({ name, modified: (await stat(path.join(dir, name))).mtime })));
  return files.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

/** Lists nightly backup files across the root and all per-user backup directories, newest first. */
export async function listAllNightlyBackups(): Promise<{ filePath: string; name: string; modified: Date }[]> {
  const root = backupsRootDir();
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const results: { filePath: string; name: string; modified: Date }[] = [];
  for (const entry of entries) {
    if (entry.isFile() && entry.name.startsWith("dossier-backup-nightly-") && entry.name.endsWith(".json")) {
      const filePath = path.join(root, entry.name);
      const info = await stat(filePath).catch(() => null);
      if (info) results.push({ filePath, name: entry.name, modified: info.mtime });
    } else if (entry.isDirectory()) {
      const subDir = path.join(root, entry.name);
      const subFiles = (await readdir(subDir).catch(() => [])).filter(
        (name) => name.startsWith("dossier-backup-nightly-") && name.endsWith(".json"),
      );
      for (const name of subFiles) {
        const filePath = path.join(subDir, name);
        const info = await stat(filePath).catch(() => null);
        if (info) results.push({ filePath, name, modified: info.mtime });
      }
    }
  }
  return results.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

/** Lists all backup files (`nightly`, `before-import`, `manual`) across `_root` and per-user folders, newest first. */
export async function listAllBackups(): Promise<{ dirSegment: string; name: string; modified: Date; sizeBytes: number }[]> {
  const root = backupsRootDir();
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const results: { dirSegment: string; name: string; modified: Date; sizeBytes: number }[] = [];
  for (const entry of entries) {
    if (entry.isFile() && isSafeBackupFileName(entry.name)) {
      const filePath = path.join(root, entry.name);
      const info = await stat(filePath).catch(() => null);
      if (info?.isFile()) results.push({ dirSegment: "_root", name: entry.name, modified: info.mtime, sizeBytes: info.size });
    } else if (entry.isDirectory() && isSafeBackupSegment(entry.name) && entry.name !== "_root") {
      const subDir = path.join(root, entry.name);
      const subFiles = (await readdir(subDir).catch(() => [])).filter(isSafeBackupFileName);
      for (const name of subFiles) {
        const filePath = path.join(subDir, name);
        const info = await stat(filePath).catch(() => null);
        if (info?.isFile()) results.push({ dirSegment: entry.name, name, modified: info.mtime, sizeBytes: info.size });
      }
    }
  }
  return results.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

/** Deletes every backup file belonging to `userId` (Delete everything, E10-8, or deleteUser). */
export async function deleteAllBackups(userId = currentUserId()): Promise<void> {
  await rm(backupsDir(userId), { recursive: true, force: true });
}
