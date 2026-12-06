# container-runtime-security Specification

## Purpose

Governs production container image minimization, PID 1 subprocess reaping for headless Chromium PDF rendering, zero-capability read-only container execution, and minimal environment variable exposure.

## Requirements

### Requirement: Minimal non-root production image with PID 1 subprocess reaping
The production container image SHALL run as an unprivileged user (`node`, `uid=1000`) under a dedicated PID 1 init reaper (`tini`), retain `glibc` and fonts required by headless Chromium PDF rendering, and exclude Node package managers (`npm`, `corepack`, `yarn`) from the final runtime stage.

#### Scenario: Production image runs Chromium PDF rendering without package managers or zombie processes
- **WHEN** the production container image starts and renders PDFs via headless Chromium
- **THEN** PID 1 runs `tini` ahead of `./start.sh`, `hash-password` and Chromium PDF generation succeed as `node`, and `npm`, `corepack`, and `yarn` binaries are absent from the runtime image

### Requirement: Zero-capability, read-only container runtime with minimal secret exposure
The production Compose service SHALL drop all Linux capabilities (`cap_drop: [ALL]`) with no added capabilities, mount the root filesystem read-only (`read_only: true`) with writable `tmpfs` mounts only for transient runtime paths, and pass only explicit application environment variables without injecting raw `.env` files.

#### Scenario: Container starts with read-only rootfs and zero Linux capabilities
- **WHEN** the production service starts via Docker Compose
- **THEN** migrations, seeding, `/api/health`, PDF rendering, and `/data` writes succeed with `ReadonlyRootfs=true` and `CapAdd=null`, and raw host interpolation variables (such as `PASSWORD` and `DB_USER`) are absent from container `environ`
