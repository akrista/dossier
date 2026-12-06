// The new application draft, kept in the tab's sessionStorage (E7-7,
// decided 28 September 2026): a reload picks up where it was, even while a
// job runs; closing the tab or "+ New application" clears it. Nothing goes to
// the server until the application is created.

export const DRAFT_KEY_PREFIX = "dossier:new-application";
const KEY = DRAFT_KEY_PREFIX;

/** Builds the `sessionStorage` key for a user's `/new` draft (`dossier:new-application:<userId>` when signed in as a multi-user account). */
export function draftKeyForUser(userId?: string): string {
  return userId ? `${DRAFT_KEY_PREFIX}:${userId}` : DRAFT_KEY_PREFIX;
}
/** Bump when the draft's shape changes, so an old one is dropped rather than misread. */
const VERSION = 2;

type Listener = () => void;

export type DraftStore<T> = {
  /** The stored draft, or null; the same object until it changes. */
  get: () => T | null;
  set: (draft: T) => void;
  clear: () => void;
  subscribe: (listener: Listener) => () => void;
};

export function createDraftStore<T>(key = KEY): DraftStore<T> {
  const listeners = new Set<Listener>();
  let cache: { raw: string | null; draft: T | null } | undefined;

  const read = (): string | null => {
    try {
      return window.sessionStorage.getItem(key);
    } catch {
      // Storage blocked: the draft lives only as long as the page.
      return cache?.raw ?? null;
    }
  };

  const notify = () => listeners.forEach((listener) => listener());

  return {
    get() {
      const raw = read();
      if (cache && cache.raw === raw) return cache.draft;
      let draft: T | null = null;
      try {
        const stored = raw ? (JSON.parse(raw) as { version?: number; draft?: T }) : null;
        draft = stored?.version === VERSION && stored.draft ? stored.draft : null;
      } catch {
        draft = null;
      }
      cache = { raw, draft };
      return draft;
    },
    set(draft) {
      const raw = JSON.stringify({ version: VERSION, draft });
      cache = { raw, draft };
      try {
        window.sessionStorage.setItem(key, raw);
      } catch {
        // Keep it in memory only.
      }
      notify();
    },
    clear() {
      cache = { raw: null, draft: null };
      try {
        window.sessionStorage.removeItem(key);
      } catch {
        // Nothing stored.
      }
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const storesByKey = new Map<string, DraftStore<unknown>>();

/** Returns a stable `DraftStore` instance scoped to `userId`. */
export function getDraftStore<T>(userId?: string): DraftStore<T> {
  const key = draftKeyForUser(userId);
  let store = storesByKey.get(key) as DraftStore<T> | undefined;
  if (!store) {
    store = createDraftStore<T>(key);
    storesByKey.set(key, store as DraftStore<unknown>);
  }
  return store;
}

/** Clears all `/new` draft entries from memory and `sessionStorage` (e.g. on sign-out). */
export function clearAllDraftStorage(): void {
  for (const store of storesByKey.values()) store.clear();
  if (typeof window === "undefined") return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k === DRAFT_KEY_PREFIX || k?.startsWith(`${DRAFT_KEY_PREFIX}:`)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) window.sessionStorage.removeItem(k);
  } catch {
    // Storage unavailable.
  }
}
