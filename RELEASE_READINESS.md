# VoxelHelm 1.0.0 — Final Validation & Publication Readiness Record

**Target Version:** `VoxelHelm 1.0.0` (Windows x64, MIT License)
**Validation Date:** `2026-12-06`
**Integrated Audit Baseline:** `1121d5478acf163c9098d7e89e6e6854cb943d0d` (`audit/terra-final-review`, including `eaf4bab`..`1121d54`)

---

## 1. Automated & Live Verification Matrix

| Component / Area | Status | Details |
|---|---|---|
| Full Automated Suite (`node --test --test-timeout=25000 test/*.test.js`) | **PASS** (`127` pass, `0` fail, `1` skipped across `128` tests) | Executed in non-sandboxed Windows 11 (`Node v24.21.0`). All 19 sandbox failures reported during isolated audit (`11` loopback `EACCES`, `5` junction `EPERM`, `1` hardlink `EPERM`, `1` WMI `pidusage`, `1` Live E2E) verified passing. Single skip: `refuses a backup source containing a symlink` in `test/extended.test.js` (`# No symlink privilege` on non-elevated Windows; NTFS directory junction rejections pass). |
| Terra 60-Minute Backup/Verify/Restore Soak (`.audit-tmp/backup-soak.mjs`) | **PASS** (`12/12` cycles) | Executed by Terra (`3,600,053 ms`); RSS `71,061,504` B (cycle 0) -> `62,959,616` B (cycle 12), no unbounded growth. |
| Live Electron E2E — Vanilla 26.3 (`java25`) | **PASS** | `start` -> `Done` -> `list` -> `performance` RAM -> `stop` -> UI `#backup` + `#backupVerify` + `#restore` + `verifyCopy()` (`75` files). |
| Live Electron E2E — Fabric 26.3 / `0.20.1` (`java25`) | **PASS** | `start` -> `Done` -> `list` -> `performance` RAM -> `stop` -> UI `#backup` + `#backupVerify` + `#restore` + `verifyCopy()` (`85` files). |
| Live Electron E2E — Paper 26.3 build 273 + Spark (`java25`) | **PASS** | `start` -> `Done` -> `list` -> `performance` RAM -> `sparkMeasure` (`TPS=20`, `median=0.5 ms`, `p95=7.9 ms`) -> `restart` -> `stop` -> UI `#backup` + `#backupVerify` + `#restore` + `verifyCopy()` (`183` files). |
| Error Handling (`eula=false`, Busy Port, External Java Lock, External Java Survival) | **PASS** | Live Vanilla 26.3 with `eula=false` detected `eula-not-accepted` and left `eula.txt` untouched; Java 8 `FileChannel.lock()` rejected CLI start (`test/terra-java-lock.test.js`); unrelated external `jjs.exe` process survived Electron open/close cleanly. |
| Packaged Windows EXEs (`electron-builder 26.18.1` + `makensis v3.04`) | **PASS** | Built `VoxelHelm Setup 1.0.0.exe` (NSIS installer, unsigned) and `VoxelHelm 1.0.0.exe` (portable, unsigned). CDP smoke tests passed on unpacked `VoxelHelm.exe`, portable `VoxelHelm 1.0.0.exe`, and NSIS silent `/S` install + uninstall (`v1.0.0` UI, language & theme toggle, `403` unauthorized `/api` rejection). |
| OpenSSH Loopback SFTP & `systemd` (`ssh2` fixture) | **PASS** | Unknown host key refused, trusted key authenticated (`icacls` restricted key), SFTP `list`/`download` (hardlink)/`upload`, and `systemctl show` format passed. |
| Live Local Ollama (`ollama.exe` + `qwen2.5:0.5b`) | **PASS** | `listOllamaModels()` detected `qwen2.5:0.5b`; `aiAdvice()` verified secret/IP redaction and returned `2,879`-char troubleshooting advice. |
| Non-Elevated Windows File Symlink Test (`test/extended.test.js`) | **BLOCKED / SKIPPED** | Windows account lacks `SeCreateSymbolicLinkPrivilege` (requires elevation or Developer Mode); directory junction checks pass unprivileged. |
| Real Remote Linux `systemd` Host | **NOT TESTED** | Verified against local OpenSSH loopback fixture only. |
| Linux / macOS Desktop Packaging | **NOT TESTED** | 1.0.0 targets Windows x64 exclusively. |

---

## 2. Security Audit & Dependency Summary

- **Independent Audit (`audit/terra-final-review` `eaf4bab..1121d54`):** Fixed 16 MiB manifest OOM/reject-before-promotion (`eaf4bab`), shared CLI/desktop locks (`7e9ab95`, `5580724`), serialized stale-lock `.recovery` (`a48007f`), lock retention when kill fails (`85f6f8f`, `5da85b1`), active `session.lock` detection (`b8ff6d4`, `622fa90`), and structured JSON/compound credential redaction (`1121d54`).
- **Dependency Audit (`npm audit --omit=dev`):** **`0` runtime vulnerabilities** across production dependencies (`pidusage`, `smol-toml`, `yaml`, `yauzl`). Dev-only `electron-builder` dependency tree reports `10` moderate advisories (`glob <=14.0.5`), excluded from `dist` runtime.

---

## 3. Known Release Boundaries Before Public Publishing

1. **Unsigned Windows Executables:** `VoxelHelm Setup 1.0.0.exe` and `VoxelHelm 1.0.0.exe` are **unsigned** (no Authenticode certificate); Windows SmartScreen warnings are expected until signed. Verify binaries with `SHA256SUMS.txt`.
2. **SHA-256 Manifest Threat Boundary:** `.voxelhelm-manifest.json` detects accidental corruption, truncation, missing files, and unexpected extra files, but does **not** provide cryptographic authentication against an attacker able to alter both backup files and the manifest.
3. **External Process Detection & `.recovery` Locks:** External Java server processes cannot be detected universally; live backups (`session.lock` present) emit an explicit warning. If VoxelHelm crashes mid stale-lock recovery, inspect `~/.voxelhelm/locks/` and remove the `.recovery` file once no Java/VoxelHelm process uses that server.
4. **File Symlink Test Privilege:** `test/extended.test.js` skips file-symlink creation without Windows symlink privilege (junction rejection passes).
