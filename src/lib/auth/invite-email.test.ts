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

import { isInviteEmailAddress, isSmtpConfigured, sendInviteEmail } from "./invite-email";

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
});
