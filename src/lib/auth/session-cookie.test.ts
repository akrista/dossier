import { beforeEach, describe, expect, it, vi } from "vitest";

import { endSession, encodeSession, getSession, SESSION_COOKIE, SESSION_LIFETIME, sessionTokenOptions, startSession, verifySession } from "./session";

const jar = vi.hoisted(() => ({
  values: new Map<string, string>(),
  set: vi.fn(),
  remove: vi.fn(),
  proto: null as string | null,
  headers: new Map<string, string>(),
  dbUser: null as null | {
    id: string;
    email: string;
    name: string;
    passwordHash: string;
    role: "USER" | "ADMIN";
    allowGlobalKeys: boolean;
    keyPreference: null;
    disabledAt: Date | null;
    sessionVersion: number;
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.values.has(name) ? { name, value: jar.values.get(name)! } : undefined),
    set: (name: string, value: string, options: object) => {
      jar.values.set(name, value);
      jar.set(name, value, options);
    },
    delete: (name: string) => {
      jar.values.delete(name);
      jar.remove(name);
    },
  }),
  headers: async () => {
    const h = new Headers(jar.proto ? { "x-forwarded-proto": jar.proto } : {});
    for (const [k, v] of jar.headers) h.set(k, v);
    return h;
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    get user() {
      if (!jar.dbUser) return undefined;
      return {
        findUnique: async ({ where }: { where: { id: string } }) => (jar.dbUser?.id === where.id ? jar.dbUser : null),
        findFirst: async () => jar.dbUser,
      };
    },
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("@/lib/env", () => ({ env: { DOSSIER_SECRET: "s".repeat(32), DOSSIER_PASSWORD: "correct horse" } }));
// React's per-request cache would keep the first answer across tests.
vi.mock("react", async (importOriginal) => ({ ...(await importOriginal<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

beforeEach(() => {
  jar.values.clear();
  jar.headers.clear();
  jar.set.mockClear();
  jar.remove.mockClear();
  jar.proto = null;
  jar.dbUser = null;
});

describe("the session cookie (E3-1)", () => {
  it("starts a browser session: an HTTP-only, same-site cookie without an expiry", async () => {
    await startSession({ persistent: false });
    expect(jar.set).toHaveBeenCalledWith(SESSION_COOKIE, expect.any(String), { httpOnly: true, sameSite: "lax", path: "/", secure: false });
    expect(await getSession()).toMatchObject({ persistent: false });
  });

  it("keeps a remembered session for 30 days, secure behind an HTTPS proxy", async () => {
    jar.proto = "https, http";
    await startSession({ persistent: true });
    expect(jar.set).toHaveBeenCalledWith(SESSION_COOKIE, expect.any(String), expect.objectContaining({ secure: true, maxAge: SESSION_LIFETIME.persistent }));
  });

  it("reads no session from a missing or forged cookie", async () => {
    expect(await getSession()).toBeNull();
    jar.values.set(SESSION_COOKIE, "not-a-token");
    expect(await getSession()).toBeNull();
  });

  it("sends visitors without a session to the sign-in page", async () => {
    await expect(verifySession()).rejects.toThrow("redirect /login");
    await startSession({ persistent: false });
    await expect(verifySession()).resolves.toMatchObject({ persistent: false });
  });

  it("ends the session by deleting the cookie", async () => {
    await startSession({ persistent: false });
    await endSession();
    expect(jar.remove).toHaveBeenCalledWith(SESSION_COOKIE);
    expect(await getSession()).toBeNull();
  });

  it("honors legacy tokens without sv at sessionVersion 0 and invalidates browser + print tokens when sessionVersion increments", async () => {
    const { PRINT_TOKEN_HEADER, signPrintToken } = await import("@/lib/pdf/print-token");
    const { verifyPrintAccess } = await import("@/lib/pdf/print-access");

    jar.dbUser = {
      id: "u-alice",
      email: "alice@example.com",
      name: "Alice",
      passwordHash: "hash-alice",
      role: "USER",
      allowGlobalKeys: false,
      keyPreference: null,
      disabledAt: null,
      sessionVersion: 0,
    };

    // Legacy token minted before migration (no `sv` claim) works while sessionVersion is 0:
    const legacyToken = await encodeSession({ persistent: true, userId: "u-alice" }, sessionTokenOptions("hash-alice"));
    jar.values.set(SESSION_COOKIE, legacyToken);
    expect((await getSession())?.userId).toBe("u-alice");

    // Print token minted at sessionVersion 0 also works:
    const printTokenV0 = await signPrintToken("/print/base", { userId: "u-alice" });
    jar.values.clear();
    jar.headers.set(PRINT_TOKEN_HEADER, printTokenV0);
    await expect(verifyPrintAccess("/print/base")).resolves.toBeUndefined();

    // Admin forces sign-out by incrementing sessionVersion to 1 (passwordHash unchanged):
    jar.dbUser.sessionVersion = 1;
    jar.values.set(SESSION_COOKIE, legacyToken);
    jar.headers.clear();
    expect(await getSession()).toBeNull();

    // Print token from v0 is rejected too:
    jar.values.clear();
    jar.headers.set(PRINT_TOKEN_HEADER, printTokenV0);
    await expect(verifyPrintAccess("/print/base")).rejects.toThrow("redirect /login");

    // Fresh sign-in at sessionVersion 1 works again:
    jar.headers.clear();
    await startSession({ persistent: true, userId: "u-alice", passwordHash: "hash-alice" });
    expect((await getSession())?.userId).toBe("u-alice");
  });
});
