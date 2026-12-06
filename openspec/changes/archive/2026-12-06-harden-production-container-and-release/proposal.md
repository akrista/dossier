# Proposal

## Why

The production deployment on `dos.notakrista.com` is functionally complete across multi-user isolation, quota ledgers, and the unified `/admin` console, but container and filesystem hardening still leave avoidable production risks: `node server.js` runs directly as PID 1 without a zombie-process reaper for headless Chromium subprocesses, the final Debian image retains `npm`/`corepack`/`yarn` package managers, `compose.yml` grants unnecessary `CHOWN`/`SETUID`/`SETGID` capabilities and leaks raw `.env` interpolation variables via `env_file`, `/data/backups` and `/data/downloads` are written with world-readable `0755`/`0644` permissions (including legacy root-level backups), and `package.json` is still at `0.3.0`. Hardening these surfaces now locks down the `0.4.0` production release end to end.

## What Changes

- Add `tini` as the container entrypoint in `Dockerfile` (and `init: true` in `compose.yml` / `compose.production.yml`) so orphaned headless Chromium subprocesses are reaped cleanly instead of accumulating `<defunct>` zombies.
- Strip `npm`, `corepack`, and `yarn` from the final `production` stage of `Dockerfile` while preserving `node:24-trixie-slim` (`glibc` + Debian font libraries required by Playwright Chromium).
- Harden `compose.yml` (and `compose.production.yml`): remove `cap_add` (`CHOWN`, `SETUID`, `SETGID`) so the container runs with `cap_drop: [ALL]` and zero added capabilities, remove `env_file: .env` so only explicit runtime variables enter container `environ`, and enable `read_only: true` with `tmpfs` mounts on `/tmp` and `/app/.next/cache`.
- Enforce `0700` directory modes and `0600` file modes when creating `/data/backups` and `/data/downloads` archives in `src/lib/backups.ts` and `src/lib/jobs/zip-pdfs.ts` (and tighten existing host `data/` permissions + prune obsolete pre-multi-user root backups during rollout).
- Bump the fork release version in `package.json` from `0.3.0` to `0.4.0` (`akrista-v0.4.0`).

## Capabilities

### New Capabilities
- `container-runtime-security`: Governs production container image minimization, PID 1 subprocess reaping for headless Chromium, read-only root filesystem operation, zero-capability execution, and minimal environment secret exposure.

### Modified Capabilities
- `user-auth-and-isolation`: Tightens `Strict per-user data isolation` so `/data/backups` and `/data/downloads` directories and archive files enforce owner-only (`0700`/`0600`) filesystem permissions.

## Impact

- Container, Compose & CI: `Dockerfile`, `compose.yml`, `compose.production.yml`, `.github/workflows/image.yml`.
- Filesystem Storage: `src/lib/backups.ts`, `src/lib/backup-schedule.db.test.ts`, `src/lib/jobs/zip-pdfs.ts`, `src/lib/jobs/zip-pdfs.db.test.ts`.
- Release Metadata: `package.json` (`0.3.0` -> `0.4.0`).
