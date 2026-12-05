# Release notes

## VoxelHelm 1.0.0 — 2026-12-06

First public-ready release of **VoxelHelm** (rebranded from MineServer Toolkit) for Windows x64:

- **Hardened Server Lifecycle & Console:** Launch, monitor (`Starting`, `Running`, `Stopping`, `Stopped`, `Crashed`), restart, force-stop, and diagnose (`lastFailureCode`: `eula-not-accepted`, `port-in-use`, `bad-java`, `corrupt-jar`, `launch-error`, `unexpected-exit`, `folder-locked`) local Minecraft Java servers with per-folder lock protection (`~/.voxelhelm/locks/`), `{ exclusive: true }` TCP port probing, strict `JAVA_HOME` validation, 60-second `stop`/`restart` timeout recovery, and strict `eula.txt` preservation.
- **Real-Time Telemetry & History Charts:** Track live managed JVM CPU/RAM alongside host CPU/RAM with time- and scale-indexed SVG history graphs (zero synthetic telemetry) and on-demand `spark` 1-minute TPS and median/p95 MSPT measurements.
- **Shared `server.properties` Validation & Rollback:** Browse existing properties, filter live keys, and edit via type-aware controls (boolean switches, choice dropdowns, open `level-type` with preset suggestions, bounded numbers, and string mode for custom keys) backed by shared pre-I/O validation across CLI (`set`), API, and UI and SHA-256 verified rollback journals.
- **Offline Doctor, Mods & Compatibility:** Diagnose `latest.log` and crash reports (including EULA rejections) with secret redaction, run safe distance repairs (`view-distance` `2–32`, `simulation-distance` `3–32`), inspect Fabric/Forge/NeoForge/Quilt/Paper/Bukkit metadata + nested JARs, and query Modrinth hashes/versions on demand.
- **Manifest-Verified Backups, Atomic Staging & Legacy Migration:** Stage backups and restores atomically on the same filesystem with `ENOSPC` preflight checks, in-flight mutation detection, and `.voxelhelm-manifest.json` (SHA-256) pre-restore verification; require explicit confirmation (`--allow-unverified`) for legacy manifestless backups; emit advisory warnings when `session.lock` is present; and migrate legacy `~/.mineserver-toolkit` state safely into `~/.voxelhelm`.
- **OpenSSH SFTP/systemd & Local Ollama:** Host-key-pinned SFTP transfers, Linux systemd service controls, and optional local-only Ollama troubleshooting (`127.0.0.1:11434`).

### Artifacts & Checksums

- `VoxelHelm Setup 1.0.0.exe` — Windows x64 installer (**unsigned**).
- `VoxelHelm 1.0.0.exe` — Windows x64 portable executable (**unsigned**).
- `VoxelHelm-1.0.0-Source.zip` — Clean source archive excluding `node_modules`, `.git`, `.verification`, `dist`, credentials, test worlds, and non-redistributable JARs.
- `SHA256SUMS.txt` — SHA-256 checksums for all release artifacts.

Compare checksums with `SHA256SUMS.txt` before running. Note that a SHA-256 backup manifest detects accidental corruption and missing/extra files rather than providing cryptographic authentication against an attacker able to alter both files and the manifest. See [RELEASE_READINESS.md](RELEASE_READINESS.md) and [SECURITY.md](SECURITY.md) for full test matrices, audit results, licensing, and known limitations.
