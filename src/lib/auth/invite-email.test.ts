import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  DOSSIER_PUBLIC_URL: "https://dossier.notakrista.com" as string | undefined,
  DOSSIER_SMTP_HOST: "smtp.purelymail.com" as string | undefined,
  DOSSIER_SMTP_PORT: 465 as number | undefined,
  DOSSIER_SMTP_USER: "info@notakrista.com" as string | undefined,
  DOSSIER_SMTP_PASS: "smtp-secret" as string | undefined,
  DOSSIER_SMTP_FROM: '"Dossier" <info@notakrista.com>' as string | undefined,
}));

vi.mock("@/lib/env", () => ({ env }));
vi.mock("@/lib/settings-views", () => ({ requestOrigin: async () => "http://localhost:3000" }));
vi.spyOn(console, "error").mockImplementation(() => {});

import { encryptSecret, SMTP_KEY } from "@/lib/secrets";
import { isInviteEmailAddress, isSmtpConfigured, resolveInviteSmtp, sendInviteEmail, sendTestInviteEmail } from "./invite-email";

beforeEach(() => {
  env.DOSSIER_PUBLIC_URL = "https://dossier.notakrista.com";
  env.DOSSIER_SMTP_HOST = "smtp.purelymail.com";
  env.DOSSIER_SMTP_PORT = 465;
  env.DOSSIER_SMTP_USER = "info@notakrista.com";
  env.DOSSIER_SMTP_PASS = "smtp-secret";
  env.DOSSIER_SMTP_FROM = '"Dossier" <info@notakrista.com>';
});

describe("sendInviteEmail", () => {
  it("recognizes valid email addresses vs plain usernames", () => {
    expect(isInviteEmailAddress("carlosandersonnaranjo@gmail.com")).toBe(true);
    expect(isInviteEmailAddress("admin")).toBe(false);
    expect(isSmtpConfigured()).toBe(true);
  });

  it("sends a TLS invitation email with the full one-time invite URL when SMTP is configured", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "1" });
    const close = vi.fn();
    const transportFactory = vi.fn().mockReturnValue({ sendMail, close }) as never;

    const result = await sendInviteEmail({
      to: "carlosandersonnaranjo@gmail.com",
      name: "Carlos Anderson",
      invitePath: "/login/invite?token=tok123",
      expiresAt: new Date("2026-12-11T00:00:00.000Z"),
      transportFactory,
    });

    expect(result).toEqual({ sent: true });
    expect(transportFactory).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp.purelymail.com",
        port: 465,
        secure: true,
        auth: { user: "info@notakrista.com", pass: "smtp-secret" },
      }),
    );
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: '"Dossier" <info@notakrista.com>',
        to: "carlosandersonnaranjo@gmail.com",
        subject: "Your Dossier invitation",
        text: expect.stringContaining("https://dossier.notakrista.com/login/invite?token=tok123"),
        html: expect.stringContaining("https://dossier.notakrista.com/login/invite?token=tok123"),
      }),
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it("skips plain usernames and unconfigured servers, and falls back gracefully on SMTP errors", async () => {
    expect(
      await sendInviteEmail({
        to: "admin",
        invitePath: "/login/invite?token=tok",
        expiresAt: new Date("2026-12-11T00:00:00.000Z"),
      }),
    ).toEqual({ sent: false, reason: "not-email" });

    env.DOSSIER_SMTP_HOST = undefined;
    expect(
      await sendInviteEmail({
        to: "carlos@example.com",
        invitePath: "/login/invite?token=tok",
        expiresAt: new Date("2026-12-11T00:00:00.000Z"),
      }),
    ).toEqual({ sent: false, reason: "not-configured" });

    env.DOSSIER_SMTP_HOST = "smtp.purelymail.com";
    const close = vi.fn();
    const failingFactory = vi.fn().mockReturnValue({
      sendMail: vi.fn().mockRejectedValue(Object.assign(new Error("auth failed"), { code: "EAUTH" })),
      close,
    }) as never;
    const failed = await sendInviteEmail({
      to: "carlos@example.com",
      invitePath: "/login/invite?token=tok",
      expiresAt: new Date("2026-12-11T00:00:00.000Z"),
      transportFactory: failingFactory,
    });
    expect(failed).toEqual({
      sent: false,
      reason: "failed",
      error: "The SMTP server rejected the configured username or password.",
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it("prefers saved global SMTP settings encrypted with SMTP_KEY over DOSSIER_SMTP_* and marks rotated secrets unreadable", async () => {
    const secret = "s".repeat(40);
    const enc = encryptSecret(SMTP_KEY, "ui-smtp-pass", secret);
    const resolved = resolveInviteSmtp(
      {
        smtpHost: "smtp.fastmail.com",
        smtpPort: 587,
        smtpUser: "ops@example.com",
        smtpPassEnc: enc,
        smtpFrom: '"Ops" <ops@example.com>',
      },
      env,
      secret,
    );
    expect(resolved).toEqual({
      config: {
        host: "smtp.fastmail.com",
        port: 587,
        user: "ops@example.com",
        pass: "ui-smtp-pass",
        from: '"Ops" <ops@example.com>',
      },
      view: {
        host: "smtp.fastmail.com",
        port: 587,
        user: "ops@example.com",
        from: '"Ops" <ops@example.com>',
        source: "app",
        passState: "set",
      },
    });

    const unreadable = resolveInviteSmtp(
      {
        smtpHost: "smtp.fastmail.com",
        smtpPort: 587,
        smtpUser: "ops@example.com",
        smtpPassEnc: enc,
        smtpFrom: '"Ops" <ops@example.com>',
      },
      env,
      "x".repeat(40),
    );
    expect(unreadable.config).toBeNull();
    expect(unreadable.view.passState).toBe("unreadable");

    // sendTestInviteEmail uses active SMTP transport cleanly
    const sendMail = vi.fn().mockResolvedValue({ messageId: "test-1" });
    const close = vi.fn();
    const testResult = await sendTestInviteEmail({
      to: "ops@example.com",
      transportFactory: vi.fn().mockReturnValue({ sendMail, close }) as never,
    });
    expect(testResult).toEqual({ sent: true });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ subject: "Dossier SMTP test", to: "ops@example.com" }));
  });
});
