# Changelog

All notable changes to **VoxelHelm** (formerly MineServer Toolkit) are documented in this file.

## 1.1.0 — 2026-12-14

### Linux, ARM64 & Headless Server Support
- **Headless Mode & Configurable State Directory (`src/state-root.js`, `src/desktop.js`, `src/cli.js`):** Added `--headless`, `--port`, `--data-dir` / `VOXELHELM_DATA_DIR`, loopback `/healthz` and Prometheus OpenMetrics `/metrics` endpoints, `0600` headless session URL output (`headless-url.txt`), fast keep-alive closing on `SIGTERM`, and automatic state recovery (`desktop-state.json`) across daemon restarts.
- **Terminal CLI Subcommands (`src/cli.js`):** Added `doctor`, `java-list`, `java-install`, `create`, `health-check` (loopback-only), and `headless` subcommands with localized `--help`.
- **Hardened Linux Deployment (`deploy/systemd/voxelhelm.service`, `Dockerfile`, `docker-compose.yml`, `docs/LINUX_HEADLESS.md`):** Added non-root systemd unit (`NoNewPrivileges=yes`, `ProtectSystem=strict`, `PrivateTmp=yes`), non-root Debian slim Docker container + `HEALTHCHECK`, and loopback-bound `docker-compose.yml`.
- **Linux & ARM64 Java / Packaging / CI (`src/java-manager.js`, `package.json`, `.github/workflows/ci.yml`):** Expanded Linux JVM discovery (`/usr/lib64/jvm`, `/usr/java`, `/opt/java`, `/opt/jdk`, `$HOME/.sdkman/candidates/java`), exported `adoptiumPlatform()` (`linux/arm64` -> `linux/aarch64`), implemented pure-Node `extractTarGzSafely()` for `.tar.gz`/`.tgz` JRE archives, added Linux `zenity`/`kdialog` native picker support, and configured Windows `x64`/`arm64` + Linux `x64`/`arm64` (`AppImage`, `.deb`, `.rpm`, `.tar.gz`) packaging and GitHub Actions ARM64 runners.

### Server Management, Security, UX & Performance
- **Multi-Server Registry, Groups & Auto-Restart (`src/server-registry.js`, `src/ui/v2-views.js`):** Added persistent server list with named group filtering, crash auto-restart policy with sliding-window crash-loop limit (`maxRestarts`), metrics history persistence (`metrics-history` + JSON export), pre-migration mod/plugin compatibility check (`analyzeMigrationCompatibility`), and dismissible First-Run Setup Wizard + responsive small-screen CSS (`@media (max-width: 560px)`) and keyboard arrow navigation.
- **Security Hardening:** Added brute-force authentication rate limiting (`HTTP 429` after 10 bad token attempts in 60s), strict TAR checksum verification, PAX/GNU LongName length bounds, duplicate/case-collision rejection, archive bomb `maxOutputLength` caps, and eliminated 7 CSP inline style violations + `/favicon.ico` 403 across Chrome UI views.
- **Performance Optimization:** Replaced character-by-character log parsing in `src/doctor.js` with native `indexOf('\n')` chunk slicing (~3.1x faster on ~20 MiB logs) and bounded parallel `lstat` batches in `src/content-manager.js`.
- **Full 1.0.2 Experience UI Wiring:** Exposed all 66 Experience actions and 92 Desktop actions cleanly with EN/TR/RU key parity.

## 1.0.2 — 2026-12-11

### Release Integration & Feature Highlights (35 Feature Groups)
- **Unified Core, Lab & Experience Integration:** Combined all 12 Core hardening/automation groups, all 6 Sandbox Lab groups, and all 17 Experience user-facing groups across 18 management sections in English, Turkish (`tr`), and Russian (`ru`).
- **Unified Content Store (`src/content-providers.js`, `src/content-manager.js`):** Native Modrinth & CurseForge search, compatibility/dependency resolution, official distribution link handling (`allowModDistribution === false`), authoritative server/session-bound `planId` execution, transactional staging, backup-before-install, and rollback.
- **Sandbox Lab, Isolation & Verified Deployment (`src/desktop-lab.js`, `src/isolated-runtime.js`, `src/repair-deployment.js`):**
  - Integrated per-trial isolated subset workspace creation (`prepareSubsetTrialWorkspace`) for failing-mod isolation (`cloneName` & `revisionName` resolution), prospective host disk space (`ENOSPC`) + byte/count quota reservations (`src/sandbox-lab-manager.js`), JAR metadata/range verification (`src/dependency-resolver.js`), and safe mod updates (`src/safe-mod-update.js`).
  - Enforced exact `BigInt` (`{ bigint: true }`) filesystem stats with lossless decimal string journals (`CORRUPT_STATE` fail-closed on precision-lost legacy numbers), mandatory `backup()` + `verifyBackup()` pre-deployment snapshots, explicit Minecraft EULA acceptance (`EULA_REQUIRED`), immutable `@sha256:` container image references, SHA-256 runtime executable pinning, and accurate post-exit `shutdownVerified` readiness checks (with zero host fallback when Docker/Podman/WSL is unavailable).
- **Secure Remote Web Dashboard (`src/desktop.js`, `src/experience-api.js`, `src/ui/v2-views.js`):** Disabled by default; blocks plaintext non-loopback HTTP (`TLS_REQUIRED`), requires verified TLS certificates for optional LAN access, supports server-scoped viewer/operator/administrator sessions with TTL expiration, one-time token rotation, immediate revocation (`remote-dashboard-revoke`), and Core `authorizeDesktopAction` enforcement.
- **Lifecycle, Players, Worlds & Automation:** Added real idle-sleep monitoring & TCP handshake wake proxy (awaiting JVM exit), Velocity/BungeeCord config management, gzipped NBT player & `.mca` chunk inspection, Modrinth/Mojang/PaperMC Fill v3 creation/migration, Java discovery/installer, Discord webhook/polling bridge, scripting workspace, and opt-in secret-redacted AI troubleshooting.
- **Backward Compatibility (`1.0.1 -> 1.0.2`):** Preserves existing v1.0.1 server directories, worlds, `server.properties`, SHA-256 backup manifests, `.json` rollback histories, `~/.voxelhelm/` preferences, and `~/.mineserver-toolkit` migrations without data loss.

### Version, Windows Packaging & Verification
- Bumped version consistently to `1.0.2` (`package.json`, `package-lock.json`, `src/ui/index.html`, User-Agent headers, installer/portable metadata).
- Built **unsigned** Windows x64 binaries: `VoxelHelm-v1.0.2-Setup-x64.exe` (`122,954,626` bytes) and `VoxelHelm-v1.0.2-Portable-x64.exe` (`377,429,375` bytes) with `SHA256SUMS.txt`.
- Verified full sequential regression suite (`414` tests: `410` passed, `0` failed, `4` skipped on Windows due to missing symlink privilege), live Vanilla 1.16.5 sleep/wake JVM boot, live Mojang/PaperMC Fill v3/Modrinth HTTPS flows, live Chrome TR/EN/RU rendering, and packaged NSIS silent install/launch/uninstall + Portable CDP smoke checks.

## 1.0.1 — 2026-12-06

### Security & CodeQL Remediation
- **Fixed CodeQL Alerts #1 & #2 (`js/redos`, CWE-1333 / CWE-400) in `src/doctor.js`:** Removed optional `[^\r\n]?` backtracking ambiguity inside both double-quoted and single-quoted secret redaction patterns, replacing it with strictly disjoint branches (`\\[^\r\n]` vs non-backslash/non-quote characters plus explicit trailing-backslash-at-EOL handling) for linear-time redaction (`<1 ms` on 4,500+ repeated `!\` and `&\\` inputs).
- **Fixed CodeQL Alert #3 (`js/incomplete-sanitization`, CWE-20 / CWE-80 / CWE-116) in `src/spark.js`:** Replaced single-occurrence `.replace('*', '').replace(',', '.')` with global regular expressions `/\*/g` and `/,/g`.
- **Hardened HTTP API & Electron Boundaries:**
  - `src/desktop.js`: Enforced plain non-array object validation on `POST /api` request bodies (`input` object, string `action`, and optional plain non-array `data` object), returning HTTP `400` on malformed payloads.
  - `src/electron.js`: Guarded `win && !win.isDestroyed()` in `before-quit` error dialogs and added a global `app.on('web-contents-created', ...)` defense-in-depth handler denying `setWindowOpenHandler`, `will-navigate`, and `will-redirect`.
  - `src/modrinth.js` & `src/core.js`: Enforced `typeof === 'string'` checks in `compatibleVersions()` and updated outbound `User-Agent` headers to `VoxelHelm/1.0.1`.
  - `src/inspect.js`: Enforced `fs.lstat()` non-symlink directory validation at the entry of `inspectServer(dir)`.
  - `src/environment.js`: Hardened `resolveJava()` to validate `fs.realpath()` and reject `.cmd`/`.bat` shims **before** executing version probes while remaining strictly non-throwing.

### CI, Least-Privilege Workflows & Testing
- **Least-Privilege GitHub Actions & CodeQL PR Fix:** Added top-level `permissions: {}` to `.github/workflows/ci.yml` and `.github/workflows/codeql.yml`; granted explicit job-level `contents: read` on CI jobs and `actions: read`, `contents: read`, `security-events: write` on CodeQL `analyze`; upgraded `github/codeql-action` from `@v3` to `@v4`.
- **Cross-Platform & Security Regression Tests:** Added `test/security-regression.test.js`, `test/spark.test.js`, and `test/v101-workflow-parity.test.js` covering ReDoS resistance, Spark sanitization, API payload validation, Modrinth type guards, symlink rejection, `.cmd`/`.bat` shim rejection, workflow permission parity, and `1.0.1` version parity across Node.js `24` and `26` on `ubuntu-latest`, `windows-latest`, and `macos-latest`.

### Version, Packaging & Artifacts
- Bumped application version to `1.0.1` (`package.json`, `package-lock.json`, `src/ui/index.html`, `src/core.js`, `src/modrinth.js`, and `.verification/` smoke/live harnesses).
- Prepared unsigned Windows x64 artifacts (`VoxelHelm Setup 1.0.1.exe`, `VoxelHelm 1.0.1.exe`), clean source archive (`VoxelHelm-1.0.1-Source.zip`), and `SHA256SUMS.txt`.

## 1.0.0 — 2026-12-06

### Hardening & Audit Fixes (Integrated Final Release)
- Reject backups whose integrity manifest exceeds the 16 MiB verification limit, before publishing the staged backup (`eaf4bab`).
- Share server-folder locks between CLI `run` and the desktop, leave unreadable lock files untouched during release, and serialize stale-lock recovery (`7e9ab95`, `a48007f`).
- Keep the server lock and report localized errors if a managed process cannot be terminated during forced stop or application shutdown (`85f6f8f`, `5da85b1`).
- Refuse CLI and desktop starts when an active world `session.lock` is detected; unlocked remnants remain advisory (`b8ff6d4`, `622fa90`).
- Redact common JSON and compound credential fields, including truncated quoted values, from diagnostic output and local AI prompts (`1121d54`).

### Added & Rebranded
- Rebranded application, desktop window, CLI (`voxelhelm`, keeping `mst` compatibility alias), Electron packaging (`VoxelHelm Setup 1.0.0.exe` / `VoxelHelm 1.0.0.exe`), and data directory (`~/.voxelhelm`).
- Added non-destructive legacy migration (`src/migration.js`) copying schedules and transaction records from `~/.mineserver-toolkit` without overwriting newer files and retaining rollback support for legacy `.mst-backup-` files.
- Designed bespoke isometric SVG brand emblem and multi-resolution Windows icon (`build/icon.ico`, `src/assets/icon.png`).
- Redesigned full dark/light desktop workspace (`UI_DESIGN_SYSTEM.md`): hairline-divided layouts, `INFO`/`WARN`/`ERROR` console highlighting, full server lifecycle state tracking (`Starting`, `Running`, `Stopping`, `Stopped`, `Crashed`), Start-while-running lock, and responsive `%125`/`%150`/`%200` DPI layout.
- Added structured `server.properties` browser + typed editor (boolean toggles, enum dropdowns, bounded numeric fields) with localized key descriptions across English, Turkish, and Russian.
- Added real-sample CPU, Host RAM, and dedicated Managed Server RAM SVG history charts with time and scale axes (`0` synthetic data).
- Added native Windows graphical file and folder pickers (`choose` / `choose-file`) across Console, Doctor, Backups, and Remote views, plus local Ollama model listing (`ollama-models`).

### Data Integrity, Validation & Lifecycle Hardening
- Unified `server.properties` typed validation (`src/properties.js` re-exported by `src/core.js`) inside `updateProperty()` across CLI (`set`), HTTP API, and UI: rejects out-of-range/invalid typed inputs (e.g., `server-port=99999`) before disk I/O, aligns `simulation-distance` `[3, 32]` and `max-chained-neighbor-updates` `[-1, 10000000]`, keeps `level-type` open with preset suggestions, and preserves unknown custom keys and mixed line endings.
- Implemented versioned SHA-256 backup integrity manifests (`.voxelhelm-manifest.json`, format version `1`) in `src/backup.js` with pre-restore `verifyBackup()`, `listBackups()`, same-filesystem atomic staging (`.vh-staging-*`, `.vh-restore-staging-*`), `BigInt` `statfs` `ENOSPC` preflight, in-flight source mutation re-verification, `session.lock` live-server advisory warnings, legacy unverified backup gating (`--allow-unverified` / `allowUnverified: true`), and `verify-backup` CLI / `backup-verify` + `backup-list` API endpoints.
- Hardened server lifecycle (`src/desktop.js`, `src/electron.js`, `src/environment.js`, `src/doctor.js`, `src/core.js`): structured `lastFailureCode` (`eula-not-accepted`, `port-in-use`, `bad-java`, `corrupt-jar`, `launch-error`, `unexpected-exit`, `folder-locked`), atomic per-folder locks in `~/.voxelhelm/locks/` with `ESRCH`-only stale-PID eviction, `{ exclusive: true }` TCP port probe + `FAILED TO BIND TO PORT` exit override, non-destructive `eula-not-accepted` detection (`eula.txt` never modified) + `eula` diagnostic rule, strict `JAVA_HOME` validation (`resolveJavaStrict()` / `verifyJavaExecutable()`), bounded 60s `stop`/`restart` timeout recovery + `force` stop, and `app.on('before-quit')` / `shutdownManagedServer()` cleanup.
- Applied independent audit polish: `Promise.allSettled` tolerance for malformed `.json` files in `propertyTransactions.history()`, `fs.lstat` symlink/junction checks on `mods/` and `plugins/` in `inspectServer()`, error listener on `--open` browser launcher, `lastFailureCode = 'launch-error'` on non-`EADDRINUSE` port probe errors, and explicit SHA-256 manifest non-authentication boundary in `SECURITY.md`.

### Security Hardening
- Enforced `fs.lstat` regular-file/no-symlink checks and stream byte caps across log diagnostics, environment detection, property reading, JAR inspection, and backup source roots.
- Replaced polynomial backtracking regex in diagnostic `missing-dependency` matching with bounded linear regex.
- Switched interactive browser launch (`--open`) to single-use expiring `?launch=` bootstrap exchanged for an `HttpOnly; SameSite=Strict` session cookie instead of exposing long-lived tokens on command-line arguments.
- Resolved `powershell.exe` and `rundll32.exe` via explicit Windows `SystemRoot\System32` paths, added Electron `devTools: false`, `will-redirect` guard, `setPermissionCheckHandler`, and CSP `object-src 'none'; form-action 'none'`.
- Added `redirect: 'error'` and 2 MiB response caps to Modrinth API calls, fixed archive decompression budget tracking to count actual decompressed bytes, and extended log redaction/ANSI/bidi stripping.

## 0.9.0-beta.3 — 2026-12-02
- Resolved Oracle Java launcher to its actual JVM for managed process metrics; verified Vanilla and Fabric lifecycle and stopped-server backup/restore locally.

## 0.9.0-beta.2
- Desktop navigation, visual hierarchy, dark theme, server selector, and status bar redesign.

## 0.9.0-beta.1
- Experimental beta with managed server CPU/RAM metrics, backed-up property editing, and log diagnostics. See git history for `0.5.2` and earlier.
