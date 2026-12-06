# Changelog

All notable changes to **VoxelHelm** (formerly MineServer Toolkit) are documented in this file.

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
