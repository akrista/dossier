import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UserRole } from "@/generated/prisma/enums";
import { getSession } from "@/lib/auth/session";

import { GET } from "./[userId]/[file]/route";

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const dataDir = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/env", () => ({
  env: {
    get DOSSIER_DATA_DIR() {
      return dataDir.path;
    },
  },
}));

const callGet = (userId: string, file: string) =>
  GET(new NextRequest(`http://localhost:3000/api/admin/backups/${encodeURIComponent(userId)}/${encodeURIComponent(file)}`), {
    params: Promise.resolve({ userId, file }),
  });

beforeEach(async () => {
  dataDir.path = await mkdtemp(path.join(tmpdir(), "dossier-admin-backups-"));
  await mkdir(path.join(dataDir.path, "backups", "user-123"), { recursive: true });
  await writeFile(
    path.join(dataDir.path, "backups", "user-123", "dossier-backup-nightly-2026-12-06-030000.json"),
    JSON.stringify({ format: "dossier-export", ok: true }),
  );
  await writeFile(
    path.join(dataDir.path, "backups", "dossier-backup-nightly-2026-12-05-030000.json"),
    JSON.stringify({ format: "dossier-export", root: true }),
  );
  vi.mocked(getSession).mockResolvedValue({
    persistent: false,
    issuedAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
    userId: "admin-1",
    role: UserRole.ADMIN,
  });
});

afterEach(async () => {
  if (dataDir.path) await rm(dataDir.path, { recursive: true, force: true });
});

describe("GET /api/admin/backups/[userId]/[file]", () => {
  it("refuses unauthenticated (401) and non-admin (403) requests", async () => {
    vi.mocked(getSession).mockResolvedValueOnce(null);
    const unauth = await callGet("user-123", "dossier-backup-nightly-2026-12-06-030000.json");
    expect(unauth.status).toBe(401);

    vi.mocked(getSession).mockResolvedValueOnce({
      persistent: false,
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      userId: "user-123",
      role: UserRole.USER,
    });
    const forbidden = await callGet("user-123", "dossier-backup-nightly-2026-12-06-030000.json");
    expect(forbidden.status).toBe(403);
  });

  it("rejects path traversal and non-backup filenames with 400 and missing files with 404", async () => {
    expect((await callGet("../etc", "dossier-backup-nightly-2026-12-06-030000.json")).status).toBe(400);
    expect((await callGet("user-123", "..")).status).toBe(400);
    expect((await callGet("user-123", "dossier-backup-../secret.json")).status).toBe(400);
    expect((await callGet("user-123", "not-a-backup.json")).status).toBe(400);
    expect((await callGet("user-123", "dossier-backup-nightly-2099-01-01-030000.json")).status).toBe(404);
  });

  it("streams per-user and _root backup archives to authenticated ADMIN callers", async () => {
    const userRes = await callGet("user-123", "dossier-backup-nightly-2026-12-06-030000.json");
    expect(userRes.status).toBe(200);
    expect(userRes.headers.get("content-type")).toContain("application/json");
    expect(userRes.headers.get("content-disposition")).toContain(
      'filename="dossier-backup-nightly-2026-12-06-030000.json"',
    );
    expect(JSON.parse(await userRes.text())).toEqual({ format: "dossier-export", ok: true });

    const rootRes = await callGet("_root", "dossier-backup-nightly-2026-12-05-030000.json");
    expect(rootRes.status).toBe(200);
    expect(JSON.parse(await rootRes.text())).toEqual({ format: "dossier-export", root: true });
  });
});
