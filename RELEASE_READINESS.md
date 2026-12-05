# VoxelHelm 1.0.0 — Publication Readiness & Verification Record

**Target Version:** `VoxelHelm 1.0.0` (Windows x64, MIT License)
**Validation Date:** `2026-12-06`

---

## 1. Automated & Live Verification Matrix

| Component / Area | Status | Details |
|---|---|---|
| Full Automated Suite (`node --test --test-timeout=25000`) | **PASS** (`114` pass, `0` fail, `1` skipped across `115` tests) | Executed in `17.30 s` on Node.js `v24.21.0`; covers `74` baseline tests (`73` pass, `1` unprivileged host symlink skip in `test/extended.test.js`), config validation (`test/config-validation.test.js`), backup integrity & atomic staging (`test/backup-integrity.test.js`), CLI/API/lifecycle (`test/lifecycle.test.js`), UI DOM/parity (`test/ui-validation.test.js`), and adversarial challenger tests (`test/challenger-regression.test.js`). |
| Real Minecraft Vanilla 26.3 Lifecycle (`java25` + `desktop.js` + `core.js`) | **PASS** | Isolated temp fixture (`21,258 ms`): `start` -> `Done` -> `list` -> `processUsage` (`584 MiB`) -> `stop` -> `backup` (`.voxelhelm-manifest.json` + `verifyBackup()`) -> `restore` + `verifyCopy()` (`73` files). |
| Real Minecraft Fabric 26.3 (`0.20.1`) Lifecycle (`java25` + `desktop.js` + `core.js`) | **PASS** | Isolated temp fixture (`25,851 ms`): `start` -> `Done` -> `list` -> `processUsage` (`540 MiB`) -> `stop` -> `backup` (`.voxelhelm-manifest.json` + `verifyBackup()`) -> `restore` + `verifyCopy()` (`85` files). |
| Real Minecraft Paper 26.3 + Spark Lifecycle (`java25` + `desktop.js` + `core.js`) | **PASS** | Isolated temp fixture (`53,294 ms`): `start` -> `Done` -> `list` -> `processUsage` (`953 MiB`) -> `spark-measure` (`tps1m=20`, `medianMspt1m=1.1`, `p95Mspt1m=13.9`) -> `restart` -> `stop` -> `backup` (`.voxelhelm-manifest.json` + `verifyBackup()`) -> `restore` + `verifyCopy()` (`183` files). |
| Error Handling (Unaccepted EULA & Busy Port) | **PASS** | Live Vanilla 26.3 with `eula=false` exited `0` -> `serverState: "stopped"`, `lastFailureCode: "eula-not-accepted"`, `eula.txt` SHA-256 unchanged (`6d979ea...b71f08`); `{ exclusive: true }` port probe & `FAILED TO BIND TO PORT` exit override verified. |
| Structured `server.properties` Editor, CLI `set`, & Rollback | **PASS** | Shared `validatePropertyValue` inside `updateProperty()` rejects `server-port=99999` before disk I/O across CLI, API, and UI while preserving custom keys, mixed line endings, `.vh-backup-` & legacy `.mst-backup-` rollbacks, and `en`/`tr`/`ru` translations. |
| Legacy Data Migration (`~/.mineserver-toolkit` -> `~/.voxelhelm`) | **PASS** | Tested idempotent non-destructive copy of schedules/transactions, preservation of existing files, `.migrated` marker creation, and malformed JSON tolerance in `history()`. |
| OpenSSH SFTP / Loopback Host-Key Test | **PASS** | Verified via `node .verification/remote-live.mjs`: unknown host key refused, trusted key authenticated, SFTP `list`/`download`/`upload` and `systemctl show` command formatting passed. |
| Live Local Ollama Inference (`ollama.exe` + `qwen2.5:0.5b`) | **PASS** | `listOllamaModels()` detected `qwen2.5:0.5b`; `aiAdvice()` verified IPv4, `api_key`, and `Authorization: Bearer` redaction and returned `1,939`-char real troubleshooting advice (`PID 8060` terminated cleanly). |
| Accelerated 10-Cycle Stability Probe | **PASS** | `10` sequential cycles (`start`/`command`/`stop`/`backup`/`verifyBackup`/`property`/`analyze` on ~2 MiB log) in `20.38 s`; RSS `85 -> 113 MiB`, `0` remaining locks, `hasRunningServer() === false`. |
| 60-Minute Continuous Clock Soak Test | **NOT TESTED** | Replaced by bounded `20.38 s` 10-cycle accelerated stress probe; 60-minute continuous clock soak not executed due to multi-phase release schedule. |
| Real Linux `systemd` Host Execution | **NOT TESTED** | Executed only against local OpenSSH loopback fixture, not an isolated remote systemd daemon. |
| Linux / macOS Desktop Packaging | **NOT TESTED** | 1.0.0 targets Windows x64 exclusively. |

---

## 2. Independent Security Audit & Remediation Summary

Phase 3 independent cold-start audits (Shard 1 + Shard 2 + Gate 2 Empirical Challenger) reported **0 Critical** and **0 High** findings across all source, UI, Electron, CLI, and packaging surfaces:

- **1 Medium documentation requirement (`S2-01` / `LOW-1`):** Resolved in `SECURITY.md` by explicitly documenting that `.voxelhelm-manifest.json` (unkeyed SHA-256) detects accidental corruption and missing/extra files but does **not** provide cryptographic authentication against an attacker who can alter both backup files and the manifest itself.
- **All audit polish items resolved and regression-tested:**
  - `src/transactions.js` (`LOW-2`): `history()` uses `Promise.allSettled` to skip malformed/non-transaction `.json` files safely.
  - `src/inspect.js` (`LOW-3`): `inspectServer()` checks `fs.lstat` on `mods/` and `plugins/` directories to skip symlinks/junctions.
  - `src/desktop.js` (`S2-04` + Challenger #2): `--open` launcher `execFile` attaches `.on('error', () => {})`, and non-`EADDRINUSE` TCP port probe errors set `lastFailureCode = 'launch-error'`.
- **Dependency Audit:** `npm.cmd audit --omit=dev` -> **`0` runtime vulnerabilities** (`6` production packages). Full `npm.cmd audit` reports `10` dev-only moderate advisories in `glob <=14.0.5` under `electron-builder` (excluded from `dist` runtime).

---

## 3. Compatibility & Legacy Surface Preserved

- **CLI aliases:** `voxelhelm` (primary) and `mst` (legacy alias in `package.json`).
- **Property rollback backups:** New writes create `server.properties.vh-backup-*`; `transactions.js` continues validating legacy `server.properties.mst-backup-*` records.
- **API auth header:** Accepts `x-vh-token` (primary) and `x-mst-token` (test/legacy compatibility) alongside the `HttpOnly` cookie `vh_session`.
- **User state migration:** Legacy `~/.mineserver-toolkit` directories are copied non-destructively into `~/.voxelhelm` once and kept intact.

---

## 4. Known Release Blockers / Limitations Before Public Publishing

1. **Code Signing:** `VoxelHelm Setup 1.0.0.exe` and `VoxelHelm 1.0.0.exe` are **unsigned**; Windows SmartScreen may prompt unknown publisher warnings until signed with a trusted Authenticode certificate.
2. **SHA-256 Manifest Threat Boundary:** `.voxelhelm-manifest.json` verifies integrity against accidental corruption/partial writes and post-backup file tampering when the manifest is intact, but does not provide cryptographic authentication if a local attacker alters both backup files and the manifest.
3. **File Symlink Test Privilege:** `test/extended.test.js` file-symlink test skips on non-elevated Windows accounts lacking symlink privilege (directory junction rejection passes).
4. **External Server Detection & Live Backups:** VoxelHelm monitors only child processes it spawns; external Minecraft servers cannot be detected universally, and backups taken while `session.lock` is present emit explicit warnings without fabricating consistency guarantees.
