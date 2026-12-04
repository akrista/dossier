# Proposal

## Why

Two issues affect multi-user identity and key administration:
1. Calling `AsyncLocalStorage.prototype.enterWith()` inside `async function getSession()` after `await` boundaries drops the active `userId` context once `getSession()` resolves back to callers (`AppLayout`, Server Actions), causing tenant queries to fall back to `userId = ""` and display another user's profile name (e.g., `"Carlos Anderson"`) in the Admin sidebar. Additionally, the sidebar previously prioritized the resume profile's full name (`ProfileField.name`) over the account's display name (`User.name`).
2. In `/admin`, presenting both an **Allow global keys** toggle and an always-enabled **Key priority override** dropdown (`Inherit` / `USER_FIRST` / `GLOBAL_FIRST`) is contradictory: the priority dropdown ignores the toggle state in the UI while being ignored by the backend when the toggle is off, and `Inherit` adds indirection when `User key first` should be the direct default for global-key users.

## What Changes

- **Fix request-scoped user context propagation**:
  - Back `enterUserContext()` and `getUserContext()` in `src/lib/auth/user-context.ts` with a request-scoped `React.cache()` store alongside `AsyncLocalStorage`, and wrap `action()` and `adminAction()` handlers in `src/lib/action.ts` with `runWithUserContext()` so `userId`, `role`, `allowGlobalKeys`, and `keyPreference` persist across all `await` boundaries in Server Components, Server Actions, and Route Handlers.
- **Prioritize account display name in the sidebar**:
  - Update `AppLayout` (`src/app/(app)/layout.tsx`) and `Settings → Account` copy/specs so the sidebar displays `User.name` (account display name) first, falling back to `loadProfileName()` (resume profile name), `User.email`, and `"New user"`.
- **Unify per-user key policy in `/admin` (Option A)**:
  - Replace the separate **Allow global keys** toggle and **Key priority override** (`Inherit` / `USER_FIRST` / `GLOBAL_FIRST`) controls in `/admin` (both in the Create User form and on each user card) with a single **Key policy** selector offering three explicit options:
    - `User key only (BYOK required)` (`allowGlobalKeys = false`, `keyPreference = null`)
    - `User key first (fallback to global)` (`allowGlobalKeys = true`, `keyPreference = USER_FIRST`)
    - `Global key first (fallback to user)` (`allowGlobalKeys = true`, `keyPreference = GLOBAL_FIRST`)
  - Default any user with `allowGlobalKeys = true` and `keyPreference = null` to `USER_FIRST` (`User key first`), and remove the `Inherit` option and redundant global default priority selector from the `/admin` UI.

## Capabilities

### New Capabilities
<!-- None -->

### Modified Capabilities
- `user-auth-and-isolation`: Ensure request-scoped user context persists across async boundaries after `getSession()`/`verifySession()`, and prioritize `User.name` (account display name) before the resume `ProfileField` name in the application sidebar.
- `admin-management`: Replace the separate `Allow global keys` toggle and `Key priority override` (`Inherit`) dropdown with a unified 3-option per-user `Key policy` control (`BYOK_ONLY`, `USER_FIRST`, `GLOBAL_FIRST`) where global-key access defaults to `USER_FIRST`.

## Impact

- **Auth & Tenant Context**: `src/lib/auth/user-context.ts`, `src/lib/auth/session.ts`, `src/lib/action.ts`, `src/lib/auth/user-context.db.test.ts`
- **App Shell & Sidebar**: `src/app/(app)/layout.tsx`
- **Admin UI & Actions**: `src/app/(app)/admin/admin-screen.tsx`, `src/app/(app)/admin/admin-screen.test.tsx`, `src/app/(app)/admin/actions.ts`
