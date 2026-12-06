import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInviteToken } from "@/lib/auth/invite";
import { isInviteEmailAddress, isInviteSmtpConfigured, sendInviteEmail } from "@/lib/auth/invite-email";
import { knownBrowser, rememberBrowser } from "@/lib/auth/known-browser";
import { startLoginAttempt } from "@/lib/auth/login-throttle";
import { passwordMatches, startSession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { loadProfileName } from "@/lib/profile-data";

import { acceptInvite, requestPasswordReset, signIn, signInWithForm } from "./actions";
import { loginMessages } from "./messages";

const request = vi.hoisted(() => ({ userAgent: "Mozilla/5.0 Chrome/150.0" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "10.0.0.1, 203.0.113.7", "user-agent": request.userAgent }),
}));
vi.mock("next/navigation", () => ({
  unstable_rethrow: () => {},
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(),
  passwordMatches: vi.fn(),
  startSession: vi.fn(),
}));
vi.mock("@/lib/auth/login-throttle", () => ({ startLoginAttempt: vi.fn() }));
vi.mock("@/lib/auth/known-browser", () => ({ knownBrowser: vi.fn(async () => null), rememberBrowser: vi.fn() }));
vi.mock("@/lib/auth/invite-email", () => ({
  isInviteEmailAddress: vi.fn((s: string) => s.includes("@")),
  isInviteSmtpConfigured: vi.fn(async () => true),
  isSmtpConfigured: vi.fn(() => true),
  sendInviteEmail: vi.fn(async () => ({ sent: true })),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/profile-data", () => ({ loadProfileName: vi.fn() }));

const succeeded = vi.fn();
const letThrough = () => vi.mocked(startLoginAttempt).mockResolvedValue({ allowed: true, succeeded });

describe("signIn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(passwordMatches).mockImplementation(async (candidate) => candidate === "correct horse");
    letThrough();
    vi.mocked(loadProfileName).mockResolvedValue("Jane Doe");
  });

  it("asks for a password when none was entered, without counting it as an attempt", async () => {
    await expect(signIn({ password: "", remember: false })).resolves.toEqual({
      ok: false,
      error: loginMessages.empty,
    });
    expect(startSession).not.toHaveBeenCalled();
    expect(startLoginAttempt).not.toHaveBeenCalled();
  });

  it("counts the attempt for the client's IP before checking the password, and refuses a wrong one (#329)", async () => {
    vi.mocked(passwordMatches).mockImplementation(async (candidate) => {
      expect(startLoginAttempt).toHaveBeenCalledWith(prisma, { ip: "203.0.113.7", browser: null });
      return candidate === "correct horse";
    });
    await expect(signIn({ password: "hunter2", remember: false })).resolves.toEqual({
      ok: false,
      error: loginMessages.wrong,
    });
    expect(succeeded).not.toHaveBeenCalled();
    expect(startSession).not.toHaveBeenCalled();
    expect(rememberBrowser).not.toHaveBeenCalled();
  });

  it("refuses to even check the password while the IP is blocked", async () => {
    vi.mocked(startLoginAttempt).mockResolvedValue({ allowed: false, waitMs: 29_500, limit: "client" });
    await expect(signIn({ password: "correct horse", remember: false })).resolves.toEqual({
      ok: false,
      error: "Too many attempts. Try again in 30 seconds.",
    });
    expect(passwordMatches).not.toHaveBeenCalled();
    expect(startSession).not.toHaveBeenCalled();
  });

  it("starts a session, resets the IP's counter and welcomes the user by first name", async () => {
    await expect(
      signIn({ password: "correct horse", remember: true, next: "/applications/abc" }),
    ).resolves.toEqual({
      ok: true,
      data: { redirectTo: "/applications/abc" },
      toast: "Welcome back, Jane.",
    });
    expect(succeeded).toHaveBeenCalledOnce();
    expect(startSession).toHaveBeenCalledWith({ persistent: true });
    expect(rememberBrowser).toHaveBeenCalledOnce();
  });

  it("keeps a browser's session only when asked, and the desktop app's always (#359)", async () => {
    await signIn({ password: "correct horse", remember: false });
    expect(startSession).toHaveBeenLastCalledWith({ persistent: false });
    request.userAgent = "Mozilla/5.0 Chrome/150.0 Electron/45.2.3 DossierDesktop/1.15.0";
    try {
      await signIn({ password: "correct horse", remember: false });
      expect(startSession).toHaveBeenLastCalledWith({ persistent: true });
    } finally {
      request.userAgent = "Mozilla/5.0 Chrome/150.0";
    }
  });

  it("counts a browser that signed in before for itself (#334)", async () => {
    vi.mocked(knownBrowser).mockResolvedValueOnce("b-1");
    await signIn({ password: "correct horse", remember: false });
    expect(startLoginAttempt).toHaveBeenCalledWith(prisma, { ip: "203.0.113.7", browser: "b-1" });
  });

  it("says how to get past a block on everyone that this browser didn't cause (#334)", async () => {
    vi.mocked(startLoginAttempt).mockResolvedValue({ allowed: false, waitMs: 15 * 60_000, limit: "everyone" });
    await expect(signIn({ password: "correct horse", remember: false })).resolves.toEqual({
      ok: false,
      error:
        "Too many wrong passwords were tried lately, so new browsers have to wait 15 minutes. A browser you've signed in with before can sign in now, and restarting Dossier ends the wait.",
    });
    expect(passwordMatches).not.toHaveBeenCalled();
  });

  it("says 'there' before the profile has a name, and ignores unsafe redirects", async () => {
    vi.mocked(loadProfileName).mockResolvedValue("");
    await expect(
      signIn({ password: "correct horse", remember: false, next: "https://evil.example" }),
    ).resolves.toMatchObject({ data: { redirectTo: "/" }, toast: "Welcome back, there." });
    expect(startSession).toHaveBeenCalledWith({ persistent: false });
  });

  it("records lastSignInAt when signing in a user account", async () => {
    const findUnique = vi.fn().mockResolvedValue({
      id: "user-1",
      email: "jane@example.com",
      name: "Jane Doe",
      role: "USER",
      passwordHash: "hash-1",
      disabledAt: null,
    });
    const update = vi.fn().mockResolvedValue({});
    const count = vi.fn().mockResolvedValue(1);
    (prisma as unknown as { user: unknown }).user = { findUnique, update, count };

    try {
      await expect(
        signIn({ identifier: "jane@example.com", password: "correct horse", remember: true }),
      ).resolves.toMatchObject({ ok: true });
      expect(update).toHaveBeenCalledWith({
        where: { id: "user-1" },
        data: { lastSignInAt: expect.any(Date) },
      });
    } finally {
      delete (prisma as unknown as { user?: unknown }).user;
    }
  });
});

describe("signInWithForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(passwordMatches).mockImplementation(async (candidate) => candidate === "correct horse");
    letThrough();
    vi.mocked(loadProfileName).mockResolvedValue("Jane Doe");
  });

  function form(fields: Record<string, string>): FormData {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  }

  it("returns the error for the page to show", async () => {
    await expect(signInWithForm(null, form({ password: "hunter2" }))).resolves.toEqual({ error: loginMessages.wrong });
    await expect(signInWithForm(null, form({}))).resolves.toEqual({ error: loginMessages.empty });
    expect(startSession).not.toHaveBeenCalled();
  });

  it("signs in and goes on to the next page", async () => {
    await expect(
      signInWithForm(null, form({ password: "correct horse", remember: "on", next: "/profile" })),
    ).rejects.toThrow("redirect /profile");
    expect(startSession).toHaveBeenCalledWith({ persistent: true });
  });

  it("goes to the dashboard when there's no next page, and remembers only when ticked", async () => {
    await expect(signInWithForm({ error: loginMessages.wrong }, form({ password: "correct horse" }))).rejects.toThrow(
      /^redirect \/$/,
    );
    expect(startSession).toHaveBeenCalledWith({ persistent: false });
  });
});

describe("acceptInvite", () => {
  it("accepts a valid invite token, hashes the new password, and starts a session", async () => {
    const invite = createInviteToken();
    const findUnique = vi.fn().mockResolvedValue({
      id: "user-1",
      email: "alice@example.com",
      name: "Alice",
      role: "USER",
      disabledAt: null,
      inviteExpiresAt: invite.expiresAt,
    });
    const update = vi.fn().mockImplementation(async ({ data }) => ({
      id: "user-1",
      email: "alice@example.com",
      name: data.name ?? "Alice",
      role: "USER",
      passwordHash: data.passwordHash,
    }));
    (prisma as unknown as { user: unknown }).user = { findUnique, update };

    try {
      const res = await acceptInvite({ token: invite.token, name: "Alice Smith", password: "new-password-123" });
      expect(res).toEqual({
        ok: true,
        data: { redirectTo: "/" },
        toast: "Welcome, Alice.",
      });
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "user-1" },
          data: expect.objectContaining({
            inviteTokenHash: null,
            inviteExpiresAt: null,
            resetTokenHash: null,
            resetExpiresAt: null,
            lastSignInAt: expect.any(Date),
            name: "Alice Smith",
          }),
        }),
      );
      expect(startSession).toHaveBeenCalledWith(
        expect.objectContaining({
          persistent: true,
          userId: "user-1",
          role: "USER",
        }),
      );
    } finally {
      delete (prisma as unknown as { user?: unknown }).user;
    }
  });

  it("accepts a valid password-reset token stored on resetTokenHash and clears both invite and reset fields", async () => {
    const reset = createInviteToken();
    const findUnique = vi.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
      if ("inviteTokenHash" in where) return null;
      if ("resetTokenHash" in where) {
        return {
          id: "user-2",
          email: "bob@example.com",
          name: "Bob",
          role: "USER",
          disabledAt: null,
          inviteTokenHash: "admin-7day-invite",
          inviteExpiresAt: new Date(Date.now() + 86_400_000),
          resetTokenHash: reset.tokenHash,
          resetExpiresAt: reset.expiresAt,
        };
      }
      return null;
    });
    const update = vi.fn().mockImplementation(async ({ data }) => ({
      id: "user-2",
      email: "bob@example.com",
      name: "Bob",
      role: "USER",
      passwordHash: data.passwordHash,
    }));
    (prisma as unknown as { user: unknown }).user = { findUnique, update };

    try {
      const res = await acceptInvite({ token: reset.token, password: "reset-password-123" });
      expect(res).toMatchObject({ ok: true, data: { redirectTo: "/" } });
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "user-2" },
          data: expect.objectContaining({
            inviteTokenHash: null,
            inviteExpiresAt: null,
            resetTokenHash: null,
            resetExpiresAt: null,
          }),
        }),
      );
    } finally {
      delete (prisma as unknown as { user?: unknown }).user;
    }
  });
});

describe("requestPasswordReset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    letThrough();
    vi.mocked(isInviteSmtpConfigured).mockResolvedValue(true);
    vi.mocked(isInviteEmailAddress).mockImplementation((s) => s.includes("@"));
  });

  it("sends a 1-hour reset link for active email users and returns the same message for unknown emails", async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce({ id: "u-carlos", email: "carlos@example.com", name: "Carlos", disabledAt: null })
      .mockResolvedValueOnce(null);
    const update = vi.fn().mockResolvedValue({});
    (prisma as unknown as { user: unknown }).user = { findUnique, update };

    try {
      const existing = await requestPasswordReset({ email: "Carlos@Example.com" });
      expect(existing).toEqual({
        ok: true,
        data: { message: "If an active account matches that email address, a one-time password reset link is on its way." },
      });
      expect(update).toHaveBeenCalledOnce();
      expect(update).toHaveBeenCalledWith({
        where: { id: "u-carlos" },
        data: {
          resetTokenHash: expect.any(String),
          resetExpiresAt: expect.any(Date),
        },
      });
      expect(update.mock.calls[0][0].data).not.toHaveProperty("inviteTokenHash");
      expect(sendInviteEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "carlos@example.com",
          name: "Carlos",
          kind: "reset",
          invitePath: expect.stringMatching(/^\/login\/invite\?token=/),
        }),
      );

      // Unknown email returns identical response without enumerating accounts:
      const unknown = await requestPasswordReset({ email: "nobody@example.com" });
      expect(unknown).toEqual(existing);
      expect(sendInviteEmail).toHaveBeenCalledOnce();
    } finally {
      delete (prisma as unknown as { user?: unknown }).user;
    }
  });

  it("does not overwrite resetTokenHash or touch inviteTokenHash when SMTP delivery fails", async () => {
    vi.mocked(sendInviteEmail).mockResolvedValueOnce({ sent: false, reason: "failed", error: "SMTP down" });
    const findUnique = vi.fn().mockResolvedValueOnce({
      id: "u-pending",
      email: "pending@example.com",
      name: "Pending",
      disabledAt: null,
      inviteTokenHash: "keep-admin-invite",
    });
    const update = vi.fn().mockResolvedValue({});
    (prisma as unknown as { user: unknown }).user = { findUnique, update };

    try {
      const res = await requestPasswordReset({ email: "pending@example.com" });
      expect(res.ok).toBe(true);
      expect(update).not.toHaveBeenCalled();
    } finally {
      delete (prisma as unknown as { user?: unknown }).user;
    }
  });
});
