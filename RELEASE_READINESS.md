# VoxelHelm 1.0.1 — Final Validation & Publication Readiness Record

**Target Version:** `VoxelHelm 1.0.1` (Windows x64, MIT License)  
**Target Branch:** `security/v1.0.1` (PR [#2](https://github.com/Mustikx/VoxelHelm/pull/2) -> `main`, unmerged; `v1.0.0` tag untouched)  
**Validation Date:** `2026-12-06`  

---

## 1. Automated, CI & Live Verification Matrix

| Component / Area | Status | Details |
|---|---|---|
| Local Automated Suite (`cmd /c "npm test"`) | **PASS** (`136` pass, `0` fail, `2` skipped across `138` tests) | Executed on Windows 11 (`Node.js >=24`), including new `test/security-regression.test.js`, `test/spark.test.js`, and `test/v101-workflow-parity.test.js`. Both skips (`refuses a backup source containing a symlink` in `test/extended.test.js` and symlinked server root in `test/security-regression.test.js`) are Windows `SeCreateSymbolicLinkPrivilege` guards; both execute and pass on Ubuntu and macOS. |
| Remote GitHub Actions `CI` (`push` & `pull_request` on PR #2) | **PASS** (`7/7` jobs per workflow) | Verified on `security/v1.0.1` (`e7f2670`): `CI` `push` (`47645355392`) and `pull_request` (`47645373959`) passed across `ubuntu-latest`, `windows-latest`, and `macos-latest` on Node.js `24` and `26`, plus `package-windows` (`electron-builder`). |
| Remote GitHub Actions `CodeQL` (`push` & `pull_request` on PR #2) | **PASS** (`0` open alerts) | `CodeQL` `push` (`47645355352`) and `pull_request` (`47645374011`) passed using `github/codeql-action@v4` with least-privilege `actions: read`, `contents: read`, `security-events: write`. Open code-scanning alerts: `0` on `security/v1.0.1` and `0` on PR #2 (down from `3` high-severity alerts on `main`). |
| Packaged Windows EXEs (`electron-builder 26.18.1`) | **PASS** | Built `VoxelHelm Setup 1.0.1.exe` (`122,833,343` B, SHA-256 `a769bfbeab6cd64dbe2f3e8c9d96853c9dfccac05ce38b8023cfcdd3cc0f78d3`, unsigned) and `VoxelHelm 1.0.1.exe` (`376,663,406` B, SHA-256 `7e55e5d02fd23a20b79fed00e82eb536d03880f684b1b4110cee089bb973efea`, unsigned). Portable CDP smoke (`packaged-smoke.mjs`) and isolated NSIS silent `/S` install -> CDP smoke -> silent uninstall passed (`v1.0.1` UI, language toggle, `403` unauthenticated `POST /api`). |
| Live Electron Integration (`node .verification/live.mjs`) | **PASS** | Verified Fabric + Spark (`TPS=20`, `median MSPT=6,6`, `p95 MSPT=17,7`), scheduled backup deferral & SHA-256 verification, and `server.properties` edit & rollback. |
| Live Real Minecraft Servers (`node .verification/current-minecraft.mjs`) | **PASS** | Verified Vanilla 26.3 (`75` files backup/restore), Fabric 26.3 / `0.20.1` (`84` files), Modern Paper 26.3 build 273 (`183` files, Spark `TPS=20`, `median MSPT=0.5`, `p95 MSPT=7.1`), and Java crash diagnostic (`docs/screenshots/` restored cleanly via `git checkout -- docs/screenshots/`). |
| Non-Elevated Windows File Symlink Tests | **GUARDED / SKIPPED ON WINDOWS** | Windows account lacks `SeCreateSymbolicLinkPrivilege`; NTFS directory junction rejections pass unprivileged, and both symlink tests run and pass on Ubuntu/macOS CI. |
| Real Remote Linux `systemd` Host | **NOT TESTED** | Validated against local OpenSSH loopback fixture only. |
| Linux / macOS Desktop Packaging | **NOT TESTED** | `1.0.1` targets Windows x64 desktop packaging exclusively (CLI/test suite verified on Ubuntu and macOS CI). |

---

## 2. Security Audit & Dependency Summary

- **CodeQL Alerts Fixed (`3` -> `0`):**
  - **Alerts #1 & #2 (`js/redos` in `src/doctor.js:24`):** Removed `\\[^\r\n]?` ambiguity in double- and single-quoted secret patterns; linear `<1 ms` timing verified on 4,500+ repeated `!\` / `&\\` inputs.
  - **Alert #3 (`js/incomplete-sanitization` in `src/spark.js:7`):** Replaced single-occurrence `.replace('*', '').replace(',', '.')` with `/\*/g` and `/,/g`.
- **Full-Application Hardening (`security/v1.0.1`):**
  - `src/desktop.js`: Strict plain non-array JSON object validation on `POST /api`.
  - `src/electron.js`: Global `app.on('web-contents-created', ...)` popup/navigation lockdown + `win && !win.isDestroyed()` guard on `before-quit` error dialogs.
  - `src/modrinth.js` & `src/core.js`: `typeof === 'string'` argument checks in `compatibleVersions()` and `VoxelHelm/1.0.1` `User-Agent`.
  - `src/inspect.js`: `fs.lstat()` non-symlink directory check on `inspectServer(dir)`.
  - `src/environment.js`: Pre-execution `fs.realpath()` + `.cmd`/`.bat` shim rejection in `resolveJava()`.
- **Dependency Audit:**
  - `npm audit --omit=dev`: **`0` runtime vulnerabilities** across production dependencies (`pidusage`, `smol-toml`, `yaml`, `yauzl`).
  - `npm audit` (full dev tree): **`10` moderate advisories** in transitive build-time devDependency `glob <=14.0.5` (`GHSA-c6wh-w8c3-cv3g`, under `electron-builder@26.18.1`), not bundled into `app.asar`. Mitigate by avoiding `{` or `}` braces in build directory paths.

---

## 3. Known Release Boundaries Before Public Publishing

1. **Unsigned Windows Executables:** `VoxelHelm Setup 1.0.1.exe` and `VoxelHelm 1.0.1.exe` are **unsigned**; verify binaries with `dist/SHA256SUMS.txt`.
2. **SHA-256 Manifest Threat Boundary:** `.voxelhelm-manifest.json` detects accidental corruption, truncation, missing files, and unexpected extra files, but does **not** provide cryptographic authentication against an attacker with write access to both backup files and the manifest.
3. **Same-User OS Boundary & Log Redaction:** Same-user OS processes share filesystem access to server and `~/.voxelhelm` directories; log redaction is best-effort for recognized credential patterns.
4. **Release Publication Gate:** PR #2 remains open/unmerged and no GitHub release has been published pending explicit user approval.
