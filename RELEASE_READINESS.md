# VoxelHelm 1.0.0 — Publication Readiness & Verification Record

**Target Version:** `VoxelHelm 1.0.0` (Windows x64, MIT License)
**Validation Date:** `2026-12-06`

---

## 1. Automated & Integration Verification Matrix

| Component / Area | Status | Details |
|---|---|---|
| Core, Archive, Ranges, Tuning, Transactions, Doctor, AI, Metrics, Remote, Scheduler, Migration, Security, Translation Tests | **PASS** (73 pass, 0 fail, 1 skipped) | Executed via `node --test --test-timeout=25000`; `translation.test.js` verified all keys in `en`, `tr`, `ru`. Windows file symlink test (`refuses a backup source containing a symlink`) was **SKIPPED** (`No symlink privilege`); Windows directory junction test **PASSED**. |
| Real Minecraft Vanilla 26.3 Lifecycle | **PASS** | Isolated EULA-approved fixture via Electron UI: Start (`17,698 ms`), Start-locked-while-running, console `help` command, live RAM (`522 MiB`), Restart + modal confirm, Stop + confirm. |
| Real Minecraft Fabric 26.3 (`0.20.1`) Lifecycle | **PASS** | Isolated fixture: Start (`25,374 ms`), Start-locked-while-running, console `help` command, live RAM (`563 MiB`), Stop + confirm. |
| Real Minecraft Paper 26.3 Lifecycle | **PASS** | Isolated fixture: Start (`34,388 ms`), Start-locked-while-running, console `help` command, live RAM (`767 MiB`), Stop + confirm. |
| Error Handling (Unaccepted EULA & Busy Port) | **PASS** | Verified `eula=false` is never auto-modified and exits cleanly; verified bound port triggers port-in-use failure and Doctor `port` diagnosis. |
| Structured `server.properties` Editor & Rollback | **PASS** | Verified boolean toggle, numeric bounds, enum select, localized help, backup creation, history entry, and rollback (including legacy `.mst-backup-` records). |
| Legacy Data Migration (`~/.mineserver-toolkit` -> `~/.voxelhelm`) | **PASS** | Tested idempotent non-destructive copy of schedules/transactions, preservation of existing files, and `.migrated` marker creation. |
| OpenSSH SFTP / Loopback Host-Key Test | **PASS** | Verified via `.verification/remote-live.mjs`: unknown host key refused, trusted key authenticated, SFTP `list`/`download`/`upload` and `systemctl show` command formatting passed. |
| Real Linux `systemd` Host Execution | **NOT TESTED** | Executed only against the local `ssh2` loopback fixture, not an isolated remote systemd daemon. |
| Live Local Ollama Inference | **NOT TESTED** | Verified `listOllamaModels` and `aiAdvice` error/offline/protocol behavior with mock fetchers; no live Ollama daemon run in this session (previously validated with `qwen2.5:0.5b` on Ollama `0.40.19` in baseline notes). |
| 60-Minute Continuous Clock Soak Test | **NOT TESTED** | Replaced with accelerated 5-server lifecycle + 30 MiB log (`1.25 s`) + 100-JAR (`0.39 s`) + 20 MiB SHA-256 backup (`0.20 s`) memory stability checks (`122 MiB -> 121 MiB` RSS). |
| Linux / macOS Desktop Packaging | **NOT TESTED** | 1.0.0 targets Windows x64 exclusively. |

---

## 2. Independent Security Audit & Remediation Summary

An independent full-source audit found **0 Critical**, **0 High**, **6 Medium**, **4 Low**, and **6 Informational** observations; all Medium and Low findings were remediated with regression tests in `test/security-regression.test.js`:

- Enforced `fs.lstat` regular-file/no-symlink checks and bounded byte limits across `diagnoseFile`, `analyzeFile`, `readPropertyFile`, `detectEnvironment`, `jarMetadata`, and `backup` source roots.
- Eliminated polynomial ReDoS in `doctor.js` `missing-dependency` rule.
- Switched `--open` browser bootstrap to a 30-second expiring single-use `?launch=` code exchanged for an `HttpOnly; SameSite=Strict` session cookie instead of passing the session token on OS launcher CLI arguments.
- Resolved Windows `powershell.exe`, `rundll32.exe`, `ssh.exe`, and `sftp.exe` explicitly under `SystemRoot\System32` (with Electron `dialog.showOpenDialog` in desktop mode).
- Added `redirect: 'error'` and 2 MiB streamed limits to Modrinth calls, actual-decompressed-byte budget tracking in `archive.js`, ANSI/bidi/IPv6/credential redaction improvements, scheduler temp-staging cleanup, `Object.hasOwn` lookups, regex escaping in `findSimpleProperty`, server-side typed property bounds validation, Electron `devTools: false`, `will-redirect` guard, and `object-src 'none'; form-action 'none'` CSP directives.
- `npm audit --omit=dev`: **0 vulnerabilities**. (`npm audit` reports 10 moderate advisories inside `glob` pulled solely by `electron-builder` dev tooling, not shipped in runtime.)

---

## 3. Compatibility & Legacy Surface Preserved

- **CLI aliases:** `voxelhelm` (primary) and `mst` (legacy alias in `package.json`).
- **Property rollback backups:** New writes create `server.properties.vh-backup-*`; `transactions.js` continues validating legacy `server.properties.mst-backup-*` records.
- **API auth header:** Accepts `x-vh-token` (primary) and `x-mst-token` (test/legacy compatibility) alongside the `HttpOnly` cookie `vh_session`.
- **User state migration:** Legacy `~/.mineserver-toolkit` directories are copied non-destructively into `~/.voxelhelm` once and kept intact.

---

## 4. Known Release Blockers / Limitations Before Public Publishing

1. **Code Signing:** `VoxelHelm Setup 1.0.0.exe` and `VoxelHelm 1.0.0.exe` are **unsigned**; Windows SmartScreen may prompt unknown publisher warnings until signed with a trusted Authenticode certificate.
2. **File Symlink Test Privilege:** `test/extended.test.js` file-symlink test skips on non-elevated Windows accounts lacking symlink privilege (directory junction rejection passes).
3. **External Server Detection:** VoxelHelm monitors only child processes it spawns; external Minecraft servers accessing the same world directory are not detected automatically.
