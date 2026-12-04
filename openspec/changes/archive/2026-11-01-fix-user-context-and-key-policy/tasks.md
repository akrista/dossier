# Tasks

## 1. Request-Scoped Tenant Context & Sidebar Display Name

- [x] 1.1 Update `src/lib/auth/user-context.ts` to back `enterUserContext()` and `getUserContext()` with a request-scoped `React.cache()` store alongside `AsyncLocalStorage`, and update `src/lib/action.ts` (`action()` and `adminAction()`) to wrap handler execution in `runWithUserContext()` when `session.userId` is present; verify with unit/DB tests in `src/lib/auth/user-context.db.test.ts` that context persists after `await` boundaries inside async session helpers.
- [x] 1.2 Update `src/app/(app)/layout.tsx` so `userName` prioritizes `session.userName?.trim()` ahead of `loadProfileName()` (`name.trim()`), `session.userEmail?.trim()`, and `"New user"`, and verify `src/app/(app)/settings/account-section.test.tsx` / layout tests pass.

## 2. Unified Per-User Key Policy in Admin UI

- [x] 2.1 Update `src/app/(app)/admin/admin-screen.tsx` to replace the separate `Allow global keys` toggle and `Key priority override` (`Inherit` / `USER_FIRST` / `GLOBAL_FIRST`) controls (in both the Create User form and each user card) with a single **Key policy** `Select` (`User key only (BYOK required)`, `User key first (fallback to global)`, `Global key first (fallback to user)`), defaulting users with `allowGlobalKeys = true` to `USER_FIRST` and removing the redundant `Default key priority policy` dropdown from the Global Keys section; verify with component tests in `src/app/(app)/admin/admin-screen.test.tsx`.
- [x] 2.2 Update `src/app/(app)/admin/actions.ts` and `src/app/(app)/admin/actions.db.test.ts` so creating or updating a user with `allowGlobalKeys = true` defaults `keyPreference` to `KeyPreference.USER_FIRST` when not explicitly set to `GLOBAL_FIRST`, and sets `keyPreference = null` when `allowGlobalKeys = false`; verify by running `yarn vitest run src/app/(app)/admin/admin-screen.test.tsx src/app/(app)/admin/actions.db.test.ts`.
