# Continuation after Windows restart

The Windows restart is complete. The project now has an isolated Debian WSL 2 distribution named `CanvasLab` with Docker Engine and Compose. See the [November 10 verification](verification.md#november-10-instance-linking-and-vps-installer) for the completed installer and native preview migration drills. The earlier restart instructions below describe the November 1 checkpoint.

Updated November 1, 2026. The user authorized completing the full product plan and installing WSL for Linux/Docker acceptance. The plan is not complete. Do not deploy this self-hosted project to a hosted website service.

## Tested source and state

The November 1 [verification record](verification.md) contains the actual current results and artifact hashes: complete build, 31 frontend tests, 8 scene-core tests, 11 companion tests, full backend integration, 21 Chromium tests, 6 backup-validation tests and isolated native recovery all passed. Native recovery artifacts are in `work/native-recovery-1793561084671-76cd4b80/`. Older verification tables are historical.

After all development services and direct writers stop, `node scripts/checkpoint.mjs` saves a new private, checksummed source/state/artifact checkpoint under `work/checkpoints/`. The exact successful path is recorded in `work/latest-checkpoint.json`. Verify it with `node scripts/checkpoint.mjs --verify DIRECTORY`. Original development data remains in place. This checkpoint contains `.env`, bearer credentials, keys and private data: keep it private. It is a stopped Windows native copy, not a completed Docker backup drill.

For normal native development, run `npm run dev:stack`; do not republish with data deletion or replace existing signing keys. Use `work/` for temporary files/tools. Stop the stack before rebuilding the companion executable on Windows. Avoid frontend changes/builds while Playwright is running, and run browser suites one at a time.

## WSL installation

`scripts/install-wsl.ps1` ran through the normal administrator prompt with the user's authorization. WSL **3.0.3**, `Microsoft-Windows-Subsystem-Linux` and `VirtualMachinePlatform` installed successfully. `work/wsl-install-result.json` reports `restart-required`, `restartNeeded: true`, `installExitCode: 0`; detailed evidence is in `work/wsl-install-elevated.log`. No distribution has been installed. A Windows restart needs explicit approval because it interrupts the user's session. Do not reinstall or change security policies to bypass the pending restart.

After restart:

1. Read this checkpoint and `docs/remaining-work.md`, then check `wsl --version`, `wsl --status` and `wsl --list --verbose`.
2. Create a dedicated project Linux distribution with its files under `work/` where supported. Install Docker inside it and use project-local build tools/caches. Keep credentials and test volumes private. Record the actual Linux/CPU/memory/storage configuration; do not describe Windows loopback timings as the reference Linux benchmark.
3. Run the documented Compose cold start, first-admin and invite-only flow. Test bundled Keycloak and a separate OIDC provider configuration, actual HTTPS/WSS forwarding and report submission. Preserve any deployment fixes with regression checks.
4. Execute the exact stopped-volume Docker backup/restore procedure on a separate clean project, preserving provider state, signing keys, identities, roles, images, archives, storage credentials and reports. Verify checksums, revocation and post-restore editing.
5. Finish hidden/quarantined portable metadata import, versioned preview source/image manifests, dependency and redistribution review, and upgrade/rollback evidence. An older native fixture at `work/native-recovery-1793463056440-afb344c7/backup` contains the actual older module and schema; it may be used for an explicitly labeled preview migration rehearsal. It is not an imaginary previously published release. Restore a copy, preserve the original fixture, publish with `--delete-data=never`, verify representative data/ACL/assets, and roll back using the matching old backup/schema.
6. Resolve/run native module SDK tests on Linux (the Windows `test-utils` build failed in temporal_rs/ICU and jemalloc). Test Firefox on Linux; do not bypass the Windows Firefox signing restriction. Safari/tablet and human workshop/next-day checks need suitable devices/participants and must remain honestly unverified until performed.
7. Run the specified 10-editor/25-client, 2,000/5,000-object, 100 ms RTT performance tests with rendering, frame-time, memory and history/archive-growth measurements. Publish failures and supported limits instead of inferring capacity from HTTP acknowledgement time.

The HTTPS reporting preference is implemented as the instance-hosted `/security/report` form and private administrator inbox. It does not send email or external notifications. `SECURITY.md` describes operator handling and retention; no upstream confidential contact or independent audit is claimed.

Continue implementation and testing autonomously within the authorized scope. Do not mark the overall plan complete while implementation or required acceptance remains open.
