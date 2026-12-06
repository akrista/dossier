# Design

## Context

See `proposal.md` for motivation. On `dos.notakrista.com`, `dossier` runs `ghcr.io/akrista/dossier:latest` (`node:24-trixie-slim`, `uid=1000`) via `/home/akrista/contabo/compose.yml` (`include: apps/dossier/compose.yml`) with `./data:/data` bind-mounted from `/home/akrista/contabo/apps/dossier/data` (also owned by `uid=1000` on the host).

## Goals / Non-Goals

**Goals:**
- Keep `node:24-trixie-slim` (`glibc` + Debian font stack) so Playwright's headless Chromium (`--only-shell`) continues rendering identical A4/Letter PDFs.
- Eliminate `<defunct>` Chromium child-process leaks, runtime package managers, unnecessary Linux capabilities, writable rootfs layers, raw `.env` variable leakage, and world-readable `/data` archives.
- Prepare and tag the `0.4.0` (`akrista-v0.4.0`) production release.

**Non-Goals:**
- Switching to Alpine (`musl`) or Distroless, which breaks Playwright's bundled Chromium or `./start.sh` migration/seed execution.
- Changing repository or GHCR package visibility (`akrista/dossier` remains public under AGPL-3.0 with zero embedded secrets).

## Decisions

### 1. `tini` Entrypoint + Stripped Package Managers in `Dockerfile`
- **Decision**: Install `tini` in the `production` stage of `Dockerfile`, remove `/usr/local/lib/node_modules/{npm,corepack}` and `/usr/local/bin/{npm,npx,corepack,yarn,yarnpkg}` after Chromium installation, and set `ENTRYPOINT ["/usr/bin/tini", "--"]` ahead of `CMD ["./start.sh"]`.
- **Rationale**: `node server.js` spawns short-lived Chromium processes during PDF exports; without an init reaper at PID 1, crashed renderer processes remain `<defunct>`. Removing `npm`/`corepack`/`yarn` trims ~25 MB, removes unused package-manager attack surface, and avoids `npm` advisory noise in container scanners.
- **Alternatives considered**: Relying solely on `init: true` in Compose—we set both `tini` in the image and `init: true` in Compose so standalone `docker run` deployments get PID 1 reaping automatically too.

### 2. Zero-Capability, Read-Only Rootfs & Explicit Env Vars in Compose
- **Decision**:
  - Remove `cap_add: [CHOWN, SETUID, SETGID]` from `compose.yml` (`cap_drop: [ALL]` + `no-new-privileges:true` remain).
  - Remove `env_file: .env` from `compose.yml` so Docker Compose uses `apps/dossier/.env` strictly for `${...}` interpolation into `environment:` without injecting raw `PASSWORD`, `DB_USER`, or `STACK_NAME` into container `/proc/1/environ`. Support `${DB_PORT:-${PORT:-5432}}` so `DB_PORT` avoids colliding with app `PORT`.
  - Enable `read_only: true` with `tmpfs` mounts on `/tmp:mode=1777,size=256m` (used by Chromium) and `/app/.next/cache:uid=1000,gid=1000,mode=0700,size=128m` (used by Next.js).
  - Mirror `init: true`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `read_only: true`, and `tmpfs` in `compose.production.yml`, and verify `--read-only --cap-drop=ALL` Chromium PDF rendering directly in `.github/workflows/image.yml`.

### 3. Owner-Only (`0700` / `0600`) Archive Storage
- **Decision**: Pass `{ mode: 0o700 }` + `chmod(dir, 0o700)` when creating backup and download directories and `{ mode: 0o600 }` when writing JSON/ZIP files in `src/lib/backups.ts` and `src/lib/jobs/zip-pdfs.ts`.
- **Rationale**: Both host `akrista` and container `node` run as `uid=1000`, so `0700`/`0600` works seamlessly across the bind mount while blocking any other host user/service from reading exported resumes and notes.

## Risks / Trade-offs

- **[Risk] Chromium or Prisma `migrate deploy` attempts to write outside `/tmp`, `/data`, or `/app/.next/cache` under `read_only: true`** -> **Mitigation**: Set `HOME=/tmp` (or verify Chromium crashpad/profile uses `/tmp`) and test `docker run --read-only --cap-drop=ALL --tmpfs /tmp --tmpfs /app/.next/cache` in `.github/workflows/image.yml` before tagging the GHCR image.
- **[Risk] Removing `env_file: .env` drops variables not listed in `environment:`** -> **Mitigation**: Verify `docker compose --project-directory /home/akrista/contabo -f /home/akrista/contabo/compose.yml config dossier` resolves `DATABASE_URL`, `DOSSIER_PASSWORD`, `DOSSIER_SECRET`, and `DOSSIER_PUBLIC_URL` identically before recreating `dossier`.

## Migration Plan

1. Implement `Dockerfile`, `compose.yml`, `compose.production.yml`, `.github/workflows/image.yml`, `backups.ts`, `zip-pdfs.ts`, and `package.json` (`0.4.0`) changes on a feature branch and run full tests.
2. Tighten existing `/home/akrista/contabo/apps/dossier/data` permissions (`0700` dirs / `0600` files) and remove obsolete pre-multi-user root backup JSONs once verified.
3. Merge to `master`, tag `akrista-v0.4.0`, push to trigger GHCR build, pull `ghcr.io/akrista/dossier:latest`, recreate `dossier`, and verify `ReadonlyRootfs=true`, `CapAdd=null`, and `/api/health` (`version: "0.4.0"`).
