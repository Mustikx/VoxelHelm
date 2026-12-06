# Development status

0.9.0-beta.1 is an experimental beta. Managed process CPU and RAM measurement, server control, deterministic diagnostics, limited compatibility analysis, Modrinth search and hash lookup, and manual backup/restore are implemented. Server properties can be edited after confirmation with a sibling backup.

Pending: Complete Fabric and other loader dependency rules; reliable external server discovery; process-tree measurements; TPS/MSPT and spark; scheduled backup; transaction history and rollback; SFTP; optional AI; complete diagnostic and error translations; Linux/macOS GUI validation; independent security audit. Do not claim compatibility solely from an empty report. Stop all server processes before copying worlds. Log masking is best effort. Existing binaries must be rebuilt after source edits.

## 2026-12-02 continuation toward 1.0.0

Source remains 0.9.0-beta.3; no 1.0.0 claim or new package has been made. The Electron close guard now also blocks closing while an exclusive operation such as backup or restore is in progress. Managed server stdin has an error handler so a broken console pipe does not raise an unhandled stream error. Existing automated tests passed: 36 passed, one Windows symlink test skipped. The close-during-copy scenario has not yet been tested end-to-end and the stdin handler has not been subjected to a forced EPIPE integration test.

Next priorities:
1. Add integration tests for closing during backup and for a process exiting while console input is sent. Test interrupted copies and external process races.
2. Complete reliable Java/loader selection and Fabric dependency resolution against actual Fabric Loader before asserting compatibility. Extend other loaders only with evidence.
3. Implement and test the remaining user-requested systems: profiles and setup, verified mod download, player management, process/TPS/MSPT performance, safe preview/rollback, scheduled backups, remote access and opt-in AI.
4. Complete translations, accessibility, cross-platform validation and independent security review; test real current-version Vanilla, Fabric and Paper servers without accepting EULAs on the user's behalf.
5. Only after all release criteria pass, update version and create installer, portable package, source archive, documentation, screenshots, test and security reports, and checksums. Request approval before external publication.

Current limitations and the 0.9.0-beta.3 artifacts are unchanged except for the source edits above. Existing EXEs do not include these edits.

## 2026-12-02 continued — property edit race

Property editing verifies that the backup matches the initially read contents and checks the target again before rename. A deterministic test changes the file after backup creation and verifies that the external content remains and the original backup survives. There remains an unavoidable interval between the final check and rename without a cross-process locking protocol; external writers must be stopped. The full regression suite passed before this targeted addition, and the targeted race test passed separately. No 1.0.0 claim or new package was produced.

Remaining work is unchanged: verified loader resolution; safe operation recovery; profiles and setup; scheduler; SFTP; opt-in AI; comprehensive localization; current-server comparative tests; cross-platform and independent security validation.

## Continuation — console command delivery

Managed console commands, stop and restart now wait for the stdin write callback and return a failure when the write fails instead of immediately reporting success. The complete regression suite passed (37 passed, one Windows symlink test skipped). An isolated simulated server passed Electron select, start, command, process metrics, restart and stop, with normal application close. This does not substitute for forced broken-pipe and current-version Minecraft tests.

The 1.0.0 acceptance criteria remain unmet. Existing executables do not include source changes since beta.3. Do not publish a stable release until the outstanding work above is implemented and verified.
 
## 2026-12-02 continuation — real tick telemetry

The Performance page can request `spark tps` on a running managed server. It shows the one-minute TPS and the median and 95th-percentile MSPT reported by spark, with a sample timestamp. Missing or unsupported fields remain empty. This feature neither installs spark nor uploads reports. The two focused parser tests passed for Spark-format output, absent data, duplicate requests and process-session reset. The package remains 0.9.0-beta.3. Live Spark validation is pending because the Modrinth API did not resolve in the sandbox.

## 2026-12-02 continuation — scheduled backups

The Backups page stores per-folder interval schedules. While Toolkit is open with that folder selected, due backups wait for its managed process to stop. The scheduler reserves the existing exclusive operation slot and uses the original SHA-256-verified backup function. Successful copies receive unique final paths. Interrupted copies can remain in a clearly named staging folder. A schedule requires explicit confirmation that Toolkit is the server's sole launcher, because external process detection is unavailable. Two focused filesystem tests passed for persisted scheduling, distinct verified copies, disabling and failure recording.

## 2026-12-02 continuation — safe property rollback

Settings now records changes per server in Toolkit's local state. Rollback verifies the current file and the original backup against SHA-256 hashes, uses the same checked atomic replacement as ordinary edits, backs up the current file and journals the reversal. Users approve every rollback with the managed server stopped. History contains property names and timestamps without values or backup contents. Eight targeted tests passed, including existing property and race tests, persisted rollback, invalid IDs, external changes and tampered backups. Existing property backups from older versions remain available for manual recovery.

## 2026-12-02 continuation — measured performance tuning

The Performance page can preview a conservative render- or simulation-distance reduction based on a spark sample collected within the last five minutes. It requires both low one-minute TPS and elevated MSPT. It leaves other settings untouched, shows the before and proposed values, and requires explicit approval and a stopped managed server. It rejects stale previews and records applied changes in rollback history. Two focused tests passed for recommendation thresholds, stale preview, byte-preserving write and rollback. A workload benchmark is pending.

## 2026-12-02 continuation — safe automatic repair

The Diagnostics page previews a repair for each supported malformed or out-of-range view/simulation distance. It skips ambiguous definitions and escaped values. Each approved repair is applied by the checked property writer while the managed server is stopped and can be reversed from Settings. A focused filesystem test verified detection, stale preview rejection, preservation of unrelated properties and exact rollback.

## 2026-12-02 live Windows verification

An isolated copy of the previously EULA-approved Fabric 1.16.5 server ran with Fabric Loader 0.20.1, Fabric API 0.42.0+1.16 and spark 1.5.2. Its legacy console prefix and comma decimal output were added to the parser regression tests. Electron displayed 20 TPS, 10.9 median MSPT and 64.9 p95 MSPT. The one-minute schedule deferred while the JVM ran, created a verified snapshot after normal stop, and disabled through the UI. A Settings edit and rollback restored the exact previous property bytes. The test used loopback only.

## 2026-12-02 continuation — SFTP and SSH

Remote Servers adds OpenSSH SFTP listing, exclusive local download, and uploading to uniquely named new remote subfolders. It can query or explicitly start, stop and restart a named Linux systemd service. OpenSSH rejects unknown or changed host keys. It uses key authentication, with optional paths to an independently verified known_hosts file and an identity file. Validation and filesystem tests passed for hostile inputs, explicit approval and prevention of overwrites. The loopback test fixture rejected an unknown host key and authenticated a known host; end-to-end transfer verification is being completed.

## 2026-12-02 continuation — optional local AI

Diagnostics adds a session-only Ollama opt-in. It verifies the installed model metadata before submitting the user's entered excerpt, masks common secrets, uses only the fixed loopback Ollama address without following redirects and renders answers as text. It exposes no tools or actions to the model. Two provider-contract tests passed, covering opt-in, redaction, local/remote model handling and response limits. No real Ollama model is installed in this environment.

## 2026-12-02 continuation — compatibility analysis

Fabric inspection now evaluates extended semantic versions, prerelease ordering, build-insensitive comparisons, conjunctive terms, alternatives, wildcard components, caret and tilde ranges. It evaluates all eligible candidate providers and aliases before reporting a version conflict, excludes nested candidates behind a client-only Fabric container and surfaces missing recommendations, unknown predicates and the presence of dependency overrides. Forge/NeoForge and Quilt keep their prior limited support. Focused range and provider tests passed. The report remains advisory.

OpenSSH transfer verification completed against a loopback SSH/SFTP fixture. Unknown host keys were rejected. A trusted key enabled list, download, upload and the fixed service status command. The systemd responses came from the fixture. A real Linux systemd host remains outstanding.

## 2026-12-02 continuation — three languages and final verification

The desktop UI, accessibility labels, application validation, diagnostic explanations, compatibility summaries and Electron close alert support Turkish, English and Russian. The CLI supports them via --lang. Raw server, SSH, provider and operating-system evidence retains its source language. Electron verified all ten views in each language, a translated validation error and Java diagnosis, repair/rollback and an explicitly enabled Ollama request against a loopback protocol fixture.

Fabric ranges matched the real Fabric Loader 0.20.1 version-predicate implementation on 214 comparable cases. The final Windows npm test regression run passed 55 tests with one file symlink test skipped for permissions. The Windows junction test passed. npm audit --omit=dev reported zero findings. Full npm audit found a high-severity advisory group in the development tar dependency. tar 8.0.2 tested successfully with archive files, but removed the streaming extract interface that current node-gyp needs. The original dependency lock was restored.

Progress is recorded through task 10 verification. Keep 0.9.0-beta.3 until the release gates in RELEASE_READINESS.md pass. No interim package was built, and nothing was published externally.

## 2026-12-02 — 1.0.0 Windows x64 release

Upgraded Electron Builder to 26.18.1 and tar to 8.0.5. The full dependency audit reported zero findings. Packaging skips the native rebuild path because the production dependency tree contains JavaScript modules only. The installed and portable packages both launched the 1.0.0 interface, switched language and rejected an unauthenticated API request. The isolated installer also uninstalled successfully.

Minecraft 26.3 Vanilla, Fabric Loader 0.20.1 and Paper build 273 passed the managed lifecycle and SHA-256 backup/restore tests. Paper restart and live spark measurement passed after handling terminal redraw carriage returns. Ollama 0.40.19 answered through the Toolkit integration using the qwen2.5:0.5b model. The latest Windows automation passed 57 tests and skipped one file symlink case for host permissions.

The source review tightened native Java selection and property parsing, preserved mixed line endings, flushed property and journal writes, kept the Electron session token out of stdout and pinned the Windows executable lookup to OpenSSH under System32. Remote transfers passed with the loopback SSH fixture. Real systemd service verification was blocked because WSL2 virtualization is unavailable. RELEASE_READINESS.md records the remaining validation boundaries.

The local 1.0.0 Windows artifacts, source ZIP, checksums, screenshots, usage guide and release notes are ready for review. External publication remains pending user approval.

## 2026-12-06 — VoxelHelm 1.0.0 rebrand, security audit remediation & final verification

Rebranded the product from MineServer Toolkit to **VoxelHelm 1.0.0** across Electron, desktop API, UI, CLI (`voxelhelm` with `mst` compatibility alias), and non-destructive user data migration (`~/.mineserver-toolkit` to `~/.voxelhelm`, leaving legacy data intact and continuing rollback support for `.mst-backup-` records). Completed two independent codebase/security reviews and a final pre-release audit: fixed `fs.lstat` symlink/regular-file guards, ReDoS bounds, `isIPv6` timestamp-safe log redaction, single-use `--open` `?launch=` cookie exchange, strict CSP, Electron `devTools: false`, actual decompression-byte archive caps, and native Windows file/folder pickers. Rebuilt `VoxelHelm Setup 1.0.0.exe` and `VoxelHelm 1.0.0.exe`, updated `docs/screenshots/` and documentation, and re-verified 74 automated tests (`73` passed, `1` skipped for unprivileged Windows file symlinks, `0` failed). External GitHub publication remains intentionally gated on explicit user approval.

## 2026-12-06 — Phase 2–5 shared validation, manifest integrity, lifecycle hardening & final 1.0.0 release

Completed full ground-truth remediation across shared property validation (`src/properties.js`), versioned `.voxelhelm-manifest.json` SHA-256 backup integrity and same-filesystem atomic staging (`src/backup.js`), CLI/HTTP/UI integration (`src/core.js`, `src/cli.js`, `src/desktop.js`, `src/electron.js`, `src/ui/*`), and server lifecycle guards (per-folder `~/.voxelhelm/locks/` lock with `ESRCH`-only stale-PID eviction, `{ exclusive: true }` port probing, strict `JAVA_HOME` verification, non-destructive `eula-not-accepted` reporting, 60s timeout recovery, and `before-quit` cleanup). Independent Shard 1, Shard 2, and Gate 2 Challenger audits found 0 Critical/High runtime defects; all Low/Info polish items and the `SECURITY.md` SHA-256 non-authentication threat boundary were resolved. Final verification passed `114` of `115` automated tests (`0` failed, `1` unprivileged Windows symlink skip), `0` runtime `npm audit --omit=dev` vulnerabilities, live Vanilla/Fabric/Paper 26.3 + Spark, loopback SSH/SFTP, live Ollama `qwen2.5:0.5b`, and a `20.38 s` 10-cycle stability probe (`60`-minute continuous clock soak, real Linux `systemd` host, and Linux/macOS packaging remain `NOT TESTED`). Windows x64 packages (`VoxelHelm Setup 1.0.0.exe`, `VoxelHelm 1.0.0.exe`, unsigned) were rebuilt and smoke-tested cleanly.

## 2026-12-06 — VoxelHelm 1.0.1 security hardening, least-privilege CI/CodeQL & live verification

Prepared `VoxelHelm 1.0.1` on `security/v1.0.1` (preserving commit history and `v1.0.0` tag untouched):
- Resolved all 3 open high-severity CodeQL findings on `main` (`js/redos` in `src/doctor.js:24` double/single-quoted redaction branches and `js/incomplete-sanitization` in `src/spark.js:7`) with linear-time regression tests and 0 rule suppressions.
- Applied full-application security audit hardening across `src/desktop.js` (strict plain-object `POST /api` payload validation), `src/electron.js` (`web-contents-created` navigation/window-open lockdown + `win.isDestroyed()` guard), `src/modrinth.js` (`compatibleVersions()` string-type checks), `src/inspect.js` (`inspectServer(dir)` `lstat` symlink rejection), `src/environment.js` (`resolveJava()` pre-execution `realpath` + `.cmd`/`.bat` shim rejection), and `User-Agent` `VoxelHelm/1.0.1` (`src/core.js`, `src/modrinth.js`).
- Added top-level `permissions: {}` and least-privilege job permissions to `.github/workflows/ci.yml` and `.github/workflows/codeql.yml` (upgrading to `codeql-action@v4` with `actions: read`, `contents: read`, `security-events: write`).
- Verified `138` local tests (`136` passed, `0` failed, `2` Windows-symlink-privilege-guarded skipped; both execute on Ubuntu/macOS), `0` runtime `npm audit --omit=dev` vulnerabilities (recording `10` moderate build-time-only `glob <=14.0.5` advisories in `SECURITY.md`), green GitHub Actions `CI` (`ubuntu-latest`, `windows-latest`, `macos-latest` x Node `24`/`26` + `package-windows`) and `CodeQL` (`push` + `pull_request`, `0` open alerts) on PR #2, rebuilt `VoxelHelm Setup 1.0.1.exe` and `VoxelHelm 1.0.1.exe` (unsigned), and passed portable/NSIS silent install+uninstall CDP smoke tests, `live.mjs`, and `current-minecraft.mjs` (Vanilla 26.3, Fabric 26.3 / `0.20.1`, Paper 26.3 build 273 + Spark). No PR has been merged and no GitHub release has been published pending explicit user approval.
