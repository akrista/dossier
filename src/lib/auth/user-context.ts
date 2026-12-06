import { AsyncLocalStorage } from "node:async_hooks";
import * as ReactModule from "react";
import type { cache as ReactCacheType } from "react";

import { KeyPreference, UserRole } from "@/generated/prisma/enums";

export type UserContext = {
  userId: string;
  role: UserRole;
  allowGlobalKeys: boolean;
  keyPreference: KeyPreference | null;
  /** When true, bypasses automatic userId scoping in Prisma (for admin/bootstrap/global settings). */
  unscoped?: boolean;
};

type UserContextBox = {
  context: UserContext | null;
};

const STRICT_DEFAULT_CONTEXT: UserContext = {
  userId: "",
  role: UserRole.USER,
  allowGlobalKeys: false,
  keyPreference: null,
};

const TEST_LEGACY_DEFAULT_CONTEXT: UserContext = {
  userId: "",
  role: UserRole.ADMIN,
  allowGlobalKeys: true,
  keyPreference: null,
};

type GlobalUserContextState = {
  storage: AsyncLocalStorage<UserContextBox>;
  strictTenantDepth: number;
  getReactBox: (() => UserContextBox | null) | null;
};

// Stored on globalThis so Next.js/Turbopack standalone chunks (e.g. the Prisma
// chunk vs. SSR/route chunks) always share a single AsyncLocalStorage instance.
const globalForUserContext = globalThis as unknown as {
  __dossierUserContextState?: GlobalUserContextState;
};
const globalState: GlobalUserContextState = (globalForUserContext.__dossierUserContextState ??= {
  storage: new AsyncLocalStorage<UserContextBox>(),
  strictTenantDepth: 0,
  getReactBox: null,
});

/**
 * True in production/runtime (`process.env.VITEST !== "true"`) and inside
 * `withStrictTenantMode()` blocks in multi-user tests. Legacy upstream
 * single-user Vitest suites without `User` mocks remain compatible unless
 * strict mode is enabled.
 */
export function isStrictTenantMode(): boolean {
  return globalState.strictTenantDepth > 0 || process.env.VITEST !== "true";
}

/** Runs `fn` with production fail-closed tenant enforcement enabled during tests. */
export async function withStrictTenantMode<T>(fn: () => Promise<T> | T): Promise<T> {
  globalState.strictTenantDepth += 1;
  try {
    return await fn();
  } finally {
    globalState.strictTenantDepth -= 1;
  }
}

export class TenantContextError extends Error {
  override name = "TenantContextError";
  constructor(model: string, op: string) {
    super(`Refusing tenant query ${model}.${op} without an authenticated userId context.`);
  }
}

const storage = globalState.storage;

const maybeCache = (ReactModule as { cache?: typeof ReactCacheType }).cache;
const reactRequestStore = typeof maybeCache === "function" ? maybeCache((): UserContextBox => ({ context: null })) : null;

function localGetActiveReactBox(): UserContextBox | null {
  if (!reactRequestStore) return null;
  try {
    const a = reactRequestStore();
    const b = reactRequestStore();
    return a === b ? a : null;
  } catch {
    return null;
  }
}

if (reactRequestStore) {
  globalState.getReactBox = localGetActiveReactBox;
}

function getActiveReactBox(): UserContextBox | null {
  return localGetActiveReactBox() ?? globalState.getReactBox?.() ?? null;
}

/**
 * Ensures a mutable `UserContextBox` is bound in the caller's synchronous
 * execution frame before any `await` runs, so context set later inside an
 * async session helper persists after the helper's Promise resolves.
 */
export function ensureUserContextBox(): UserContextBox {
  let box = storage.getStore();
  if (!box) {
    box = { context: null };
    storage.enterWith(box);
  }
  return box;
}

/** Returns the active user context, or the default context when none is bound. */
export function getUserContext(): UserContext {
  const box = storage.getStore();
  if (box?.context) return box.context;
  const reactBox = getActiveReactBox();
  if (reactBox?.context) return reactBox.context;
  return isStrictTenantMode() ? STRICT_DEFAULT_CONTEXT : TEST_LEGACY_DEFAULT_CONTEXT;
}

/** Returns the active user's ID ("" when running in the root/global context). */
export function currentUserId(): string {
  return getUserContext().userId;
}

/** Runs `fn` within the given user context. */
export function runWithUserContext<T>(context: UserContext, fn: () => T): T {
  return storage.run({ context }, fn);
}

/** Runs `fn` scoped to a specific `userId` (with optional role/key flags). */
export function runWithUserId<T>(
  userId: string,
  fn: () => T,
  options: Partial<Omit<UserContext, "userId">> = {},
): T {
  const parent = getUserContext();
  return storage.run(
    {
      context: {
        userId,
        role: options.role ?? parent.role,
        allowGlobalKeys: options.allowGlobalKeys ?? parent.allowGlobalKeys,
        keyPreference: options.keyPreference !== undefined ? options.keyPreference : parent.keyPreference,
        unscoped: options.unscoped ?? false,
      },
    },
    fn,
  );
}

/** Runs `fn` with unscoped database access (for admin user management, bootstrap, or global sweeps). */
export function runUnscoped<T>(fn: () => T): T {
  const current = getUserContext();
  return storage.run({ context: { ...current, unscoped: true } }, fn);
}

/** Enters the given user context for the remainder of the current async execution context and request. */
export function enterUserContext(context: UserContext): void {
  const reactBox = getActiveReactBox();
  if (reactBox) reactBox.context = context;
  const box = ensureUserContextBox();
  box.context = context;
}

/** Clears any ambient user context box in the current async frame (used when resetting test state). */
export function resetUserContext(): void {
  const box = storage.getStore();
  if (box) box.context = null;
  const reactBox = getActiveReactBox();
  if (reactBox) reactBox.context = null;
}
