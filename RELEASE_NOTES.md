# Release notes

## VoxelHelm 1.0.1 — 2026-12-06

Security hardening, CodeQL remediation, and cross-platform CI maintenance release for **VoxelHelm** (Windows x64):

- **CodeQL Remediation (0 Open Alerts):**
  - Eliminated polynomial/exponential ReDoS backtracking (`js/redos`, CWE-1333) in `src/doctor.js` double- and single-quoted secret redaction patterns via strictly disjoint character classes and explicit trailing-backslash-at-EOL handling (`<1 ms` on 4,500+ repeated `!\` / `&\\` inputs).
  - Fixed incomplete sanitization (`js/incomplete-sanitization`, CWE-20) in `src/spark.js` by switching `*` and `,` replacements to global regular expressions (`/\*/g`, `/,/g`).
- **Defense-in-Depth Hardening:**
  - Enforced strict plain non-array JSON object validation on loopback `POST /api` payloads (`src/desktop.js`).
  - Added global `web-contents-created` navigation/popup lockdown and `win.isDestroyed()` shutdown dialog guards (`src/electron.js`).
  - Enforced string-type validation in Modrinth `compatibleVersions()` (`src/modrinth.js`), `fs.lstat()` non-symlink validation on `inspectServer(dir)` (`src/inspect.js`), pre-execution `realpath` + `.cmd`/`.bat` shim rejection in `resolveJava()` (`src/environment.js`), and `VoxelHelm/1.0.1` `User-Agent` strings (`src/core.js`, `src/modrinth.js`).
- **Least-Privilege CI & Cross-Platform Verification:**
  - Configured top-level `permissions: {}` across `.github/workflows/ci.yml` and `.github/workflows/codeql.yml`, granted `actions: read` / `contents: read` / `security-events: write` to CodeQL `analyze`, and upgraded `codeql-action` to `@v4`.
  - Verified full automated suite (`138` tests) across `ubuntu-latest`, `windows-latest`, and `macos-latest` on Node.js `24` and `26`, plus live Windows runtime verification against real Vanilla 26.3, Fabric 26.3 / `0.20.1`, and Paper 26.3 build 273 + Spark servers.

### Artifacts & Checksums (`1.0.1`)

- `VoxelHelm Setup 1.0.1.exe` (`122,833,343` bytes, **unsigned**) — SHA-256: `a769bfbeab6cd64dbe2f3e8c9d96853c9dfccac05ce38b8023cfcdd3cc0f78d3`
- `VoxelHelm 1.0.1.exe` (`376,663,406` bytes, **unsigned**) — SHA-256: `7e55e5d02fd23a20b79fed00e82eb536d03880f684b1b4110cee089bb973efea`
- `VoxelHelm-1.0.1-Source.zip` — Clean source archive excluding `node_modules`, `.git`, `.verification`, `dist`, and `runtime` (see `dist/SHA256SUMS.txt` for exact digest).
- `SHA256SUMS.txt` — Lowercase SHA-256 checksums for all three release artifacts.

Compare checksums with `SHA256SUMS.txt` before running. Note that unkeyed SHA-256 backup manifests detect accidental corruption and missing/extra files rather than providing cryptographic authentication against an attacker able to alter both files and the manifest, and `npm audit` reports 10 moderate dev/build-time-only advisories in `glob <=14.0.5` under `electron-builder` (`0` runtime vulnerabilities via `npm audit --omit=dev`). See [RELEASE_READINESS.md](RELEASE_READINESS.md) and [SECURITY.md](SECURITY.md) for full test matrices, audit results, and boundaries.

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
