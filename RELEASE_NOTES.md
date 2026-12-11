# Release notes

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
