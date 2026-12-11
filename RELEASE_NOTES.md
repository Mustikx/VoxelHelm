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

- `VoxelHelm-v1.0.2-Setup-x64.exe` (`122,954,626` bytes, **unsigned**) — SHA-256: `c8876c08a7412eee6381cf5a4389bd219a6f2e8e1f4bd50c15b8ef7d0d487304`
- `VoxelHelm-v1.0.2-Portable-x64.exe` (`377,429,375` bytes, **unsigned**) — SHA-256: `695acbf1f5d713eb23cb5236e0eea8f8f2f7feb58c8e2391810e9da3c207f462`
- `SHA256SUMS.txt` — Lowercase SHA-256 digests for all Windows release artifacts.

> **Important:** Windows binaries are **unsigned**; verify checksums against `SHA256SUMS.txt`. No live Docker daemon, external SSH host, CurseForge API key, Discord bot token, `playit` binary, or live Ollama/Cloud AI endpoint existed on the build workstation; those integrations remain explicitly documented as **BLOCKED** for live external execution and verified via fail-closed controls / controlled fixtures only.

---

## VoxelHelm 1.0.1 — 2026-12-06

Security hardening, CodeQL remediation, and cross-platform CI maintenance release (preserved in v1.0.2).
