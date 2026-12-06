import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { UserRole } from "@/generated/prisma/enums";
import { createTestClient, resetDatabase } from "@/test/db";

import { saveNotificationChannel } from "./notifications-actions";

const db = vi.hoisted(() => ({ client: undefined as ReturnType<typeof createTestClient> | undefined }));
const sessionState = vi.hoisted(() => ({
  userId: "user-1",
  role: "USER" as UserRole,
}));

vi.mock("@/lib/prisma", async () => {
  const { createTestClient } = await import("@/test/db");
  db.client = createTestClient();
  return { prisma: db.client };
});
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({
    persistent: false,
    issuedAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
    userId: sessionState.userId,
    role: sessionState.role,
    allowGlobalKeys: false,
    keyPreference: null,
  }),
}));
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "a".repeat(32) } }));

const prisma = () => db.client!;

beforeEach(async () => {
  await resetDatabase(prisma());
  sessionState.userId = "user-1";
  sessionState.role = UserRole.USER;
});
afterAll(() => prisma().$disconnect());

describe("saveNotificationChannel SSRF guard", () => {
  it("rejects private, loopback, metadata, and internal hosts for standard USER accounts", async () => {
    const webhookRes = await saveNotificationChannel({
      type: "WEBHOOK",
      name: "Internal Webhook",
      config: { url: "http://127.0.0.1:5678/webhook" },
      secret: { action: "keep" },
    });
    expect(webhookRes).toEqual({
      ok: false,
      error: "Notification targets for standard users cannot point to local, private, or internal network addresses.",
    });

    const ntfyRes = await saveNotificationChannel({
      type: "NTFY",
      name: "Metadata Probe",
      config: { server: "http://169.254.169.254", topic: "dossier" },
      secret: { action: "clear" },
    });
    expect(ntfyRes.ok).toBe(false);

    const smtpRes = await saveNotificationChannel({
      type: "EMAIL",
      name: "Internal Mail",
      config: { host: "mail.internal", port: 25, user: "", from: "a@example.com", to: "b@example.com" },
      secret: { action: "clear" },
    });
    expect(smtpRes.ok).toBe(false);
  });

  it("allows ADMIN accounts to configure local/private notification targets and USER accounts to configure public targets", async () => {
    const userPublic = await saveNotificationChannel({
      type: "NTFY",
      name: "Public ntfy",
      config: { server: "https://ntfy.sh", topic: "dossier-topic" },
      secret: { action: "clear" },
    });
    expect(userPublic.ok).toBe(true);

    sessionState.userId = "admin-1";
    sessionState.role = UserRole.ADMIN;
    const adminLocal = await saveNotificationChannel({
      type: "WEBHOOK",
      name: "Self-hosted n8n",
      config: { url: "http://n8n.local:5678/webhook/dossier" },
      secret: { action: "keep" },
    });
    expect(adminLocal.ok).toBe(true);
  });
});
