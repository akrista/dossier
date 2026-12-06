# Tasks

## 1. Container Image & Compose Hardening

- [x] 1.1 Update `Dockerfile` (`production` stage) to install `tini`, set `ENTRYPOINT ["/usr/bin/tini", "--"]` ahead of `CMD ["./start.sh"]`, set `HOME=/tmp` for headless Chromium under read-only rootfs, and remove `npm`, `npx`, `corepack`, `yarn`, and `yarnpkg` from the runtime image; verify with a local `docker build` that `tini` runs as PID 1 and `npm`/`corepack`/`yarn` are absent
- [x] 1.2 Harden `compose.yml` and `compose.production.yml` by removing `cap_add` (`CHOWN`, `SETUID`, `SETGID`) so `cap_drop: [ALL]` runs with zero capabilities, removing `env_file: .env` (supporting `${DB_PORT:-${PORT:-5432}}` in `DATABASE_URL`), and adding `init: true`, `read_only: true`, and `tmpfs` mounts on `/tmp` and `/app/.next/cache`; verify `docker compose config` resolves expected runtime environment variables without injecting raw `.env` interpolation keys
- [x] 1.3 Update `.github/workflows/image.yml` smoke-test step to assert `npm`, `corepack`, and `yarn` are absent from the built image and that `hash-password`, `/api/health`, and Playwright Chromium PDF rendering succeed under `--read-only --cap-drop=ALL --security-opt=no-new-privileges:true --tmpfs /tmp:mode=1777,size=256m --tmpfs /app/.next/cache:uid=1000,gid=1000,mode=0700,size=128m`

## 2. Owner-Only Archive Filesystem Permissions

- [x] 2.1 Enforce `0700` directory modes (`mkdir` + `chmod`) and `0600` file modes when writing per-user backup JSONs in `src/lib/backups.ts` and PDF download ZIPs in `src/lib/jobs/zip-pdfs.ts`, and verify directory/file mode bits (`0o700` and `0o600`) in `src/lib/backup-schedule.db.test.ts` and `src/lib/jobs/zip-pdfs.db.test.ts`

## 3. Release Version & Integration Verification

- [x] 3.1 Bump `"version"` in `package.json` from `"0.3.0"` to `"0.4.0"` and verify `yarn lint`, `yarn typecheck`, and `yarn test` pass with zero regressions

## Workflow follow-up

- Tighten existing host permissions on `/home/akrista/contabo/apps/dossier/data` (`0700` directories, `0600` files) and remove obsolete pre-multi-user root backup JSONs once verified.
- Sync specs, archive `harden-production-container-and-release`, merge to `master`, tag `akrista-v0.4.0`, push to build `ghcr.io/akrista/dossier:latest`, recreate `dossier` on `dos.notakrista.com`, and verify `ReadonlyRootfs=true`, `CapAdd=null`, and `/api/health` (`version: "0.4.0"`).
