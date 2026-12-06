import { mkdir, mkdtemp, readdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { runWithUserId, withStrictTenantMode } from "@/lib/auth/user-context";
import { saveGlobalSettings } from "@/lib/settings-data";
import { createTestClient, resetDatabase } from "@/test/db";

import { sweepFinishedJobs } from "./retention";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
const dataDir = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/env", () => ({ env: { get DOSSIER_DATA_DIR() { return dataDir.path; }, DOSSIER_SECRET: "s".repeat(32) } }));

const prisma = () => db.client!;
const now = new Date("2026-10-18T12:00:00Z");
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 60 * 60 * 1000);
const left = async () => (await prisma().job.findMany({ select: { id: true }, orderBy: { id: "asc" } })).map((job) => job.id);

beforeEach(async () => {
  dataDir.path = await mkdtemp(path.join(tmpdir(), "dossier-sweep-"));
  await resetDatabase(prisma());
  await prisma().job.createMany({
    data: [
      { id: "import-old", type: "import-profile", status: "DONE", finishedAt: hoursAgo(25), input: { resume: "Jane Doe, jane@example.com" } },
      { id: "read-old", type: "read-posting", status: "FAILED", finishedAt: hoursAgo(30), input: { posting: "…" } },
      { id: "write-recent", type: "write-documents", status: "DONE", finishedAt: hoursAgo(2), input: { posting: "…" } },
      { id: "queued", type: "refine", status: "QUEUED", input: {} },
      { id: "running", type: "refine", status: "RUNNING", startedAt: hoursAgo(48), input: {} },
    ],
  });
});
afterAll(() => prisma().$disconnect());

describe("sweepFinishedJobs", () => {
  it("deletes finished jobs older than the setting, 24 hours by default, and leaves unfinished ones", async () => {
    expect(await sweepFinishedJobs(now)).toBe(2);
    expect(await left()).toEqual(["queued", "running", "write-recent"]);
  });

  it("keeps them as long as the setting says", async () => {
    await saveGlobalSettings({ jobRetentionHours: 1 });
    expect(await sweepFinishedJobs(now)).toBe(3);
    expect(await left()).toEqual(["queued", "running"]);

    await prisma().job.create({ data: { id: "week", type: "read-posting", status: "DONE", finishedAt: hoursAgo(100), input: {} } });
    await saveGlobalSettings({ jobRetentionHours: 24 * 7 });
    expect(await sweepFinishedJobs(now)).toBe(0);
  });

  it("goes by the last change for a finished job without an end time", async () => {
    await prisma().job.create({ data: { id: "no-end", type: "read-posting", status: "DONE", input: {} } });
    await prisma().$executeRaw`UPDATE "Job" SET "updatedAt" = ${hoursAgo(25)} WHERE id = 'no-end'`;
    await sweepFinishedJobs(now);
    expect(await left()).not.toContain("no-end");
  });

  it("removes zips nobody downloaded", async () => {
    const downloads = path.join(dataDir.path, "downloads");
    await mkdir(downloads, { recursive: true });
    await writeFile(path.join(downloads, "old.zip"), "zip");
    await writeFile(path.join(downloads, "new.zip"), "zip");
    await utimes(path.join(downloads, "old.zip"), hoursAgo(2), hoursAgo(2));
    await utimes(path.join(downloads, "new.zip"), now, now);
    await sweepFinishedJobs(now);
    expect(await readdir(downloads)).toEqual(["new.zip"]);
  });

  it("sweeps expired task data and per-user download zips across all tenants in strict mode", async () => {
    await prisma().user.createMany({
      data: [
        { id: "u-1", email: "u1@example.com", passwordHash: "h" },
        { id: "u-2", email: "u2@example.com", passwordHash: "h" },
      ],
    });
    await runWithUserId("u-1", () =>
      prisma().job.create({ data: { id: "u1-old", type: "read-posting", status: "DONE", finishedAt: hoursAgo(30), input: {} } }),
    );
    await runWithUserId("u-2", () =>
      prisma().job.create({ data: { id: "u2-fresh", type: "read-posting", status: "DONE", finishedAt: hoursAgo(1), input: {} } }),
    );
    const u1Downloads = path.join(dataDir.path, "downloads", "u-1");
    await mkdir(u1Downloads, { recursive: true });
    await writeFile(path.join(u1Downloads, "old-u1.zip"), "zip");
    await utimes(path.join(u1Downloads, "old-u1.zip"), hoursAgo(2), hoursAgo(2));

    await withStrictTenantMode(async () => {
      // Unscoped timer sweep with userId === "" succeeds in strict mode and cleans all users' expired items:
      await sweepFinishedJobs(now);
    });
    expect(await readdir(u1Downloads)).toEqual([]);
    expect(await runWithUserId("u-1", () => prisma().job.count())).toBe(0);
    expect(await runWithUserId("u-2", () => prisma().job.count())).toBe(1);
  });
});
