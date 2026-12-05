# Release notes

## VoxelHelm 1.0.0 — 2026-12-06

First public-ready release candidate of **VoxelHelm** (rebranded from MineServer Toolkit) for Windows x64:

- **Live Server Lifecycle & Console:** Launch, monitor (`Starting`, `Running`, `Stopping`, `Stopped`, `Crashed`), restart, and stop local Minecraft Java servers with color-separated `INFO`/`WARN`/`ERROR` console output and command history.
- **Real-Time Telemetry & History Charts:** Track live managed JVM CPU/RAM alongside host CPU/RAM with time- and scale-indexed SVG history graphs (zero synthetic telemetry) and on-demand `spark` 1-minute TPS and median/p95 MSPT measurements.
- **Structured `server.properties` Editor:** Browse existing properties, filter live keys, edit via type-aware controls (boolean switches, choice dropdowns, bounded numbers, text) with localized descriptions in English, Turkish, and Russian, backed by SHA-256 verified rollback journals.
- **Offline Doctor, Mods & Compatibility:** Diagnose `latest.log` and crash reports with secret redaction, run safe distance repairs, inspect Fabric/Forge/NeoForge/Quilt/Paper/Bukkit metadata + nested JARs, and query Modrinth hashes/versions on demand.
- **SHA-256 Verified Backups & Legacy Migration:** Create and restore exclusive SHA-256 verified backups, schedule managed-server-safe automatic snapshots, and migrate legacy `~/.mineserver-toolkit` state safely into `~/.voxelhelm`.
- **OpenSSH SFTP/systemd & Local Ollama:** Host-key-pinned SFTP transfers, Linux systemd service controls, and optional local-only Ollama troubleshooting (`127.0.0.1:11434`).

### Artifacts & Checksums

- `VoxelHelm Setup 1.0.0.exe` — Windows x64 installer (unsigned).
- `VoxelHelm 1.0.0.exe` — Windows x64 portable executable (unsigned).
- `VoxelHelm-1.0.0-Source.zip` — Source archive excluding `node_modules` and local verification fixtures.
- `SHA256SUMS.txt` — SHA-256 checksums for all release artifacts.

Compare checksums with `SHA256SUMS.txt` before running. See [RELEASE_READINESS.md](RELEASE_READINESS.md) for test matrices, security hardening, licensing, and known limitations.
