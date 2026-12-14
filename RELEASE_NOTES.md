# Release notes

## VoxelHelm 1.1.0 — 2026-12-14

**VoxelHelm 1.1.0** adds Linux & ARM64 support, Electron-free headless web & CLI server management, a **106-rule Smart Server Doctor**, mod profiles & `.mrpack` export, weighted server health scoring, allowlisted JVM resource limits, cross-server file copy, event notifications, and comprehensive security & endurance hardening across **`1,003` deterministic automated tests + live integrations**.

### Key Additions & Hardening in v1.1.0

- **Headless Mode, Linux & ARM64 Support:** `voxelhelm headless` (`src/desktop.js --headless`) with configurable `--data-dir` / `VOXELHELM_DATA_DIR`, state recovery, `GET /healthz`, Prometheus `GET /metrics`, hardened `deploy/systemd/voxelhelm.service`, non-root `Dockerfile` + `docker-compose.yml`, pure-Node `extractTarGzSafely()`, and `linux/arm64` / `win32/arm64` packaging.
- **106-Rule Offline Smart Server Doctor (`src/doctor-rules.js`, `src/doctor.js`):** Zero-AI ReDoS-safe diagnostic rule engine with literal prefiltering (~3.2x speedup on large logs), secret redaction, and `scoreDiagnostics()` advisory scoring.
- **Server & Modpack Operations:** Multi-server groups & crash-loop-protected auto-restart policies, weighted server health scores (`0–100`), allowlisted JVM resource limits (`-Xms`/`-Xmx`/`-XX:` GC flags), mod profiles + native `.mrpack` export, pre-migration mod compatibility analysis, event notification feed, and registry-scoped cross-server file copy.
- **Security Hardening:** Blocked `level-name` and `.`/`..` world region traversal vectors, global PAX archive path overrides, BiDi/control characters in content filenames, HTTP `/api` sliding-window brute-force rate limiting (`HTTP 429`), strict CSP (`style-src 'self'`), and resource cleanup on server/daemon shutdown.

> **Important:** Release packages built by GitHub Actions are **unsigned** until SignPath Foundation approval completes (see [`CODE_SIGNING_POLICY.md`](CODE_SIGNING_POLICY.md) and [`PRIVACY.md`](PRIVACY.md)). Verify all downloads against the published `SHA256SUMS` files.

---

## VoxelHelm 1.0.2 — 2026-12-11

**VoxelHelm 1.0.2 Stable** (Windows x64) integrates the complete VoxelHelm 2.0 feature architecture—all 35 Core, Sandbox Lab, and Experience feature groups—into one unified, hardened release candidate while maintaining non-destructive backward compatibility with **v1.0.1** installations.

### Major Additions & Hardening

- **Unified 18-Section Workspace (TR / EN / RU):** Full Turkish, English, and Russian UI coverage across Dashboard, Servers, Console, Content Store, Files, Players, Worlds, Performance, Sandbox Lab, Smart Doctor, Compatibility, Configuration, Security, Backups, Automation, Network, Docker, Discord, Remote, Developer Tools, and Settings.
- **Modrinth & CurseForge Content Center + Creation/Migration:** Server-bound `planId` authoring, dependency resolution, client-only filtering, SHA-512 hash verification, backup-before-install, transactional `.mrpack`/CurseForge modpack promotion with rollback, Mojang Vanilla & PaperMC Fill v3 downloads, and Java runtime management.
- **Sandbox Lab, Isolation & Verified Deployment:** Clones, quota/ENOSPC prospective reservations, offline/online dependency diagnosis & JAR metadata verification, per-trial isolated subset workspace generation for failing-mod isolation, explicit Minecraft EULA enforcement (`EULA_REQUIRED`), immutable `@sha256:` container boot runner (zero host fallback), mandatory pre-deployment verified backups, and lossless `BigInt` journal identity tracking.
- **Lifecycle, Network, Remote & Monitoring:** Idle-sleep + TCP connection-triggered wake proxy, Velocity/BungeeCord config editing, gzipped NBT player & world region inspection, opt-in TLS-required remote web dashboard with session expiration and revocation, durable event/interval automation, OSV advisory scanning, benchmark comparisons, and advisory JVM tuning.
- **v1.0.1 -> v1.0.2 Upgrade Compatibility:** Existing server paths, worlds, `server.properties`, SHA-256 backups, property rollback histories, preferences, and `~/.mineserver-toolkit` legacy migrations remain intact without overwriting user data.

### Artifacts & Checksums (`1.0.2`, Unsigned)

- `VoxelHelm-v1.0.2-Setup-x64.exe` (`122,954,697` bytes, **unsigned**) — SHA-256: `89f8dec88d009645240cdfb3bbacd1b9ca868df4bda93ddbb62303fa0584c610`
- `VoxelHelm-v1.0.2-Portable-x64.exe` (`377,430,561` bytes, **unsigned**) — SHA-256: `f8175e3e14f555216228a85c6b93d51c003fb6e22c47fbfd0a6d01236d17abed`
- `SHA256SUMS.txt` — Lowercase SHA-256 digests for all Windows release artifacts.

> **Important:** Windows binaries are **unsigned** (SignPath Foundation acceptance is **pending**; see [`CODE_SIGNING_POLICY.md`](CODE_SIGNING_POLICY.md) and [`PRIVACY.md`](PRIVACY.md)). Verify checksums against `SHA256SUMS.txt`. No live Docker daemon, external SSH host, CurseForge API key, Discord bot token, `playit` binary, or live Ollama/Cloud AI endpoint existed on the build workstation; those integrations remain explicitly documented as **BLOCKED** for live external execution and verified via fail-closed controls / controlled fixtures only.

---

## VoxelHelm 1.0.1 — 2026-12-06

Security hardening, CodeQL remediation, and cross-platform CI maintenance release (preserved in v1.0.2).
