# VoxelHelm 2.0 — Integration Decisions & Conflict Resolutions

## 1. Source Branch Lineage Verified
- Foundation: `dev/v2-core` at `b894e4c`
- Lab takeover merged cleanly (0 conflicts, base `235042f`): `dev/v2-core-lab` at `85fd9d5`
- Experience merged via Git 3-way ancestry (base `b84f917` / `main` `b8ce264`): `dev/v2-experience` at `d892590`
- Integration branch: `dev/v2-integration` in standalone worktree `C:\Users\Mustafa Atla\Projects\ai-agent-bridge\voxelhelm-v2-integration`
- All three original branches and `main` remain unmodified.

## 2. Explicit Conflict & Contract Resolutions
1. **`src/docker-manager.js`**: Merged both Core's constrained administrator container manager (`createDockerManager`) and Experience's Compose utility (`checkDockerAvailability`, `buildDockerComposeYaml`, `writeDockerCompose`) into one module.
2. **`src/desktop.js`**: Unified Core's loopback HTTP server, `accessReady` scoped credential authentication, `backupJobs`, `automationReady`, `securityJobs`, `pluginService`, `dockerService`, `machinesReady`, `benchmarkReady`, and `desktopHealth` with Experience's `stopAndAwaitServerExit`, `experienceRouter`, and `remoteServer` under a single request handler `handleApiOrStaticRequest` enforcing TLS for non-loopback remote access, revocable time-bounded remote sessions, and `authorizeDesktopAction`.
3. **`src/desktop-access.js`**: Extended the authoritative scoped allowlist (`scoped`) to include newly wired Lab (`lab-usage`, `lab-cleanup`, `lab-recover-stale`, `lab-runtime-status`, `lab-diagnose-deps`, `lab-resolve-deps`, `lab-resolve-repair-start`, `lab-isolate-start`, `lab-boot-verify-start`, `lab-update-check`, `lab-update-stage-verify-start`, `lab-deploy-*`) and read-only Experience actions under `server.read` / `sandbox.run` / `repair.deploy`, keeping privileged mutations restricted.
4. **`src/desktop-lab.js`**: Wired all 6 Lab services (`createSandboxLabManager`, `createModIsolation`, `createDependencyResolver`, `createContainerBootRunner` + `createBootVerification` + `createBootReceiptRegistry`, `createRepairDeployment` with private `lab/<serverId>/backups` + `deploy-state`, and `createSafeModUpdatePipeline`), enforcing prospective quotas (`reserveQuota`), explicit EULA acceptance (`EULA_REQUIRED`), and host-fallback refusal (`ISOLATED_RUNTIME_UNAVAILABLE`).
5. **`src/ui/app.js`, `src/ui/index.html`, `src/ui/strings.js`, `src/ui/v2-views.js`**: Preserved all Core UI panels and state reset logic (`clearSelectedState`) alongside all 18 integrated management sections, adding complete Sandbox Lab & Verified Deployment controls on `#v2SandboxMount` with 100% EN/TR/RU dictionary parity (`500` keys across all 3 languages).
6. **`src/boot-verification.js` & `src/isolated-runtime.js` Readiness Contract**: Resolved the mismatch between `boot-verification.js` requiring `processRunning: true` and container runners exiting cleanly on `stop\n`: `createContainerBootRunner` now accurately returns `processRunning: false` with `shutdownVerified: true` and `exitCode: 0` ONLY after observing readiness while alive and verifying clean shutdown; `boot-verification.js` continues rejecting crashed/aborted `processRunning: false` results without `shutdownVerified: true` as `inconclusive`.

## 3. Blocked External Verification (Release Readiness Notes)
The following external integrations could not be live-verified on this workstation because the external runtime/credentials do not exist here:
- Container daemon (Docker Engine, Podman, or WSL distro not installed): Live isolated boot verification & container lifecycle are **BLOCKED**; Lab reports `ISOLATED_RUNTIME_UNAVAILABLE` (`BLOCKED`) cleanly and refuses host fallback.
- Live external SSH peer, CurseForge API key, Discord bot token, `playit.gg` binary/account, and live Ollama/Cloud AI endpoint are **BLOCKED** and tested only through offline validation / controlled fixtures.
