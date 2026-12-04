# Design

## Context

See `proposal.md` for motivation. Two technical mechanisms need adjustment:
1. **Request-scoped tenant context**: `getSession()` (`src/lib/auth/session.ts`) and `verifyBearer()` (`src/lib/connector/oauth.ts`) call `enterUserContext(ctx)` after `await runUnscoped(...)`. In Node.js, `AsyncLocalStorage.prototype.enterWith()` inside an `async` function after an `await` only mutates the internal continuation's `AsyncResource`, not the outer caller awaiting `getSession()`. Furthermore, Next.js App Router renders layouts and pages in sibling async trees that share `React.cache()`.
2. **Per-user key policy UI**: `AdminScreen` (`src/app/(app)/admin/admin-screen.tsx`) currently exposes both a boolean `Allow global keys` toggle (`User.allowGlobalKeys`) and a `Key priority override` select (`INHERIT` / `USER_FIRST` / `GLOBAL_FIRST`), plus a global `Default key priority policy` select in Section 3.

## Goals / Non-Goals

**Goals:**
- Ensure `getUserContext()` returns the authenticated user's context across all `await` boundaries and parallel RSC trees after `getSession()` / `verifySession()` / `action()` / `adminAction()`.
- Prioritize `User.name` (`session.userName`) over `loadProfileName()` (`ProfileField.name`) in the sidebar (`src/app/(app)/layout.tsx`).
- Replace the separate `Allow global keys` toggle and `Key priority override` (`Inherit`) controls in `/admin` with a single 3-option **Key policy** select (`BYOK_ONLY`, `USER_FIRST`, `GLOBAL_FIRST`), defaulting global-key users (`allowGlobalKeys = true`) to `USER_FIRST`.

**Non-Goals:**
- Changing the underlying Prisma `User` schema columns (`allowGlobalKeys: Boolean` and `keyPreference: KeyPreference?`) — the 3-option UI maps cleanly onto existing columns without requiring a database migration.

## Decisions

### 1. Request-Scoped `React.cache()` Store + `AsyncLocalStorage` in `user-context.ts`
- **Decision**:
  - In `src/lib/auth/user-context.ts`, keep `AsyncLocalStorage<UserContext>` for explicit scoped blocks (`runWithUserId`, `runWithUserContext`, `runUnscoped`), and add a request-scoped mutable holder via `React.cache(() => ({ context: null as UserContext | null }))`.
  - When `enterUserContext(context)` is called, update both the `React.cache()` request store (when inside a React request scope) and `storage.enterWith(context)`.
  - In `getUserContext()`, check `storage.getStore()` first (so `runUnscoped` and `runWithUserId` always override), then fall back to the `React.cache()` request store, and finally `DEFAULT_CONTEXT`.
  - Additionally, in `src/lib/action.ts`, wrap `handler` execution inside `action()` and `adminAction()` with `runWithUserContext()` when `session.userId` is present so Server Actions always run inside an explicit `AsyncLocalStorage` frame even in unit/DB tests outside Next.js's React request store.
- **Alternatives considered**:
  - *Only wrapping pages in `runWithUserContext`*: Would require wrapping every page, layout, and route handler manually and would still fail when child components call `verifySession()`.

### 2. Sidebar Display Name Order in `AppLayout`
- **Decision**:
  - In `src/app/(app)/layout.tsx`, compute:
    ```ts
    const userName = session.userName?.trim() || name.trim() || session.userEmail?.trim() || "New user";
    ```
  - This ensures an account's explicit display name (`User.name`, e.g., `"Admin"`) always wins in the account footer, while still falling back to the user's resume profile name (`loadProfileName()`) if `User.name` is blank.

### 3. Unified 3-Option Per-User Key Policy in `/admin`
- **Decision**:
  - Define a 3-state UI value `UserKeyPolicy = "BYOK_ONLY" | "USER_FIRST" | "GLOBAL_FIRST"`:
    - `"BYOK_ONLY"` ↔ `{ allowGlobalKeys: false, keyPreference: null }` — label: `"User key only (BYOK required)"`
    - `"USER_FIRST"` ↔ `{ allowGlobalKeys: true, keyPreference: KeyPreference.USER_FIRST }` — label: `"User key first (fallback to global)"`
    - `"GLOBAL_FIRST"` ↔ `{ allowGlobalKeys: true, keyPreference: KeyPreference.GLOBAL_FIRST }` — label: `"Global key first (fallback to user)"`
  - When reading an existing user row for the select value:
    - If `!user.allowGlobalKeys` → `"BYOK_ONLY"`
    - Else if `user.keyPreference === KeyPreference.GLOBAL_FIRST` → `"GLOBAL_FIRST"`
    - Else → `"USER_FIRST"` (so `null` / legacy inherit defaults directly to `"USER_FIRST"`).
  - In the **Create user** form in `AdminScreen`, replace the `Allow global keys` toggle with the same **Key policy** `Select` (defaulting to `"BYOK_ONLY"`, or allowing the admin to pick `"USER_FIRST"` / `"GLOBAL_FIRST"` directly at creation time).
  - In the **Global keys & failover policy** section of `AdminScreen`, remove the redundant **Default key priority policy** dropdown since per-user policy no longer uses `Inherit`.

## Risks / Trade-offs

- **[Risk] Orphaned `ProfileField` rows with `userId = ""` in the live database from the earlier context bug** → During `/opsx-apply`, we can also reassign or clean up the 6 `ProfileField` rows at `userId = ""` that belong to `carlosandersonnaranjo@gmail.com` (`cmvwmrva4000101nki4r6vdfd`) so Carlos keeps his profile data and no stray `userId = ""` profile rows remain.
- **[Risk] `React.cache` availability in Vitest unit/DB tests** → `React.cache` is standard in React 19 (used in `src/lib/auth/session.ts` already), and wrapping `action()` / `adminAction()` in `runWithUserContext()` plus keeping `storage.enterWith()` ensures both RSC renders and standalone Vitest tests behave identically.
