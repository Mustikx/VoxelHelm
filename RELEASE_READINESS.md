# VoxelHelm 1.0.2 — Final Release Readiness Report

**Target Release:** `VoxelHelm 1.0.2` (Stable Release Candidate, Windows x64, MIT License)  
**Branch:** `dev/v2-integration`  
**Audit Date:** `2026-12-11`  
**Publication State:** Local release candidate awaiting explicit user approval (**no push, no merge to `main`, no public GitHub release**).

---

## 1. Automated, Integration & Packaged Verification Summary

| Verification Stage | Result | Scope & Evidence |
| --- | --- | --- |
| Full Sequential Regression Suite (`docs/integration/test-evidence-final.txt`, Microsoft JDK 21) | **414 tests: 410 passed, 0 failed, 4 skipped** | Covers all 12 Core modules, 6 Lab modules, 17 Experience modules, Findings A–H security regressions, and v1.0.1 -> v1.0.2 upgrade preservation. All 4 skips are OS-level Windows `SeCreateSymbolicLinkPrivilege` symlink tests. |
| Release Audit & Parity Suite (`test/v101-workflow-parity.test.js`, `test/v102-release-audit.test.js`) | **7/7 PASS** | Verifies `1.0.2` version parity across manifests/UI/User-Agents, per-trial failing-mod subset isolation + cleanup, prospective byte/disk (`ENOSPC`) reservations, Chrome-rendered Remote Web UI (`LAN/TLS/Role/Revoke`) in TR/EN/RU, and lossless v1.0.1 -> v1.0.2 upgrade. |
| Live External Network & Process Flows | **PASS** | Live Mojang Vanilla 1.16.5/1.21.4, live PaperMC Fill v3, live Modrinth HTTPS search/resolution/SHA-512 download/install, live disposable Minecraft JVM sleep/wake boot (`Done!`), and live Chrome UI language switching. |
| Packaged Windows x64 EXEs (`docs/integration/packaged-smoke-evidence.txt`) | **PASS** | Built `VoxelHelm-v1.0.2-Setup-x64.exe` (`122,954,697` B, File/ProductVersion `1.0.2`, unsigned) and `VoxelHelm-v1.0.2-Portable-x64.exe` (`377,430,561` B, File/ProductVersion `1.0.2`, unsigned). Verified Portable CDP boot (`v1.0.2` badge, Sandbox & Security views) + NSIS `/S` silent install -> CDP boot -> clean silent uninstall. |

---

## 2. Remediated Audit & Integration Findings Checklist

- **Failing-Mod Isolation (`src/desktop-lab.js`, `src/isolated-runtime.js`, `src/mod-isolation.js`):** Dedicated temporary subset workspace (`vh-iso-srv-*`) copies and manifest-verifies ONLY the selected mod subset + dependencies before mounting `/srv:ro`; clone vs revision resolution fixed via `resolveArtifactDir`.
- **Prospective Quotas & Disk Checks (`src/desktop-lab.js`, `src/sandbox-lab-manager.js`):** Non-zero size estimation for clones, repairs, updates, downloads, and isolation trials plus `fs.statfs` available disk check (`ENOSPC`) and `.vh-deploy-*`/`.old` recovery preservation.
- **Secure Remote Management UI (`src/desktop.js`, `src/experience-api.js`, `src/ui/v2-views.js`, `src/ui/strings.js`):** Default-disabled, mandatory TLS for `allowLan` (`TLS_REQUIRED`), server-scoped revocable roles, one-time tokens, confirmation dialogs, and 3-language parity (`TR/EN/RU`).
- **Windows `BigInt` Deployment Journals, Mandatory Backups, Explicit EULA & Dependency Verification:** Verified in `test/integration-audit-security.test.js`, `test/repair-deployment.test.js`, and `test/update-deployment.test.js`.

---

## 3. Known Limitations & BLOCKED Verifications (Honest Disclosure)

1. **Container Runtime Unavailable (`BLOCKED`):** No Docker Engine, Podman binary, or WSL distro is installed on the host. Containerized isolated boot (`lab-runtime-status` = `BLOCKED`) was validated with controlled runners and fails closed (`ISOLATED_RUNTIME_UNAVAILABLE`, zero host fallback); real container execution awaits host daemon provisioning.
2. **External Credential-Dependent Services (`BLOCKED`):** Live CurseForge API (no key), Discord bot gateway/webhook (no token), remote OpenSSH target (no peer), `playit.gg` tunnel binary/account, and live Ollama/Cloud AI endpoints were not live-tested and remain validation/opt-in/mock-verified only.
3. **Unsigned Windows Binaries:** SmartScreen/OS publisher warnings will appear on Windows until an authorized EV/Authenticode signing certificate signs the release binaries. Verify SHA-256 digests against `SHA256SUMS.txt`.
4. **Windows Symlink Privilege:** 4 non-elevated symlink tests skip on Windows accounts lacking `SeCreateSymbolicLinkPrivilege` (NTFS junctions are tested and rejected unprivileged).
