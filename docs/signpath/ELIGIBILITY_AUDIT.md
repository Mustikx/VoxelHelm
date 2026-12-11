# VoxelHelm — SignPath Foundation Eligibility Audit

**Audit Date:** `2026-12-11`  
**Target Version:** `1.0.2` (`ProductName: VoxelHelm`, `ProductVersion: 1.0.2`)  
**Base Commit:** `ea1302592584fe873d46f7f8da5b765c0179735a` (`dev/v2-integration`)  
**Overall Eligibility Determination:** **UNCERTAIN — Pending SignPath Foundation Review** (due to the OSV-based mod advisory lookup in `src/mod-security.js` requiring SignPath confirmation against its no-hacking-tools / no-vulnerability-scanners policy).

---

## 1. SignPath Foundation Criteria Matrix

| Criterion (`signpath.org/terms`, `signpath.org/apply`) | Status | Evidence & Notes |
| --- | --- | --- |
| **OSI-Approved Open Source License** | **PASS** | Licensed under the **MIT License** ([`LICENSE`](../../LICENSE)), no dual-licensing. |
| **No Proprietary / Unverifiable Code** | **PASS** | `0` bundled `.exe`/`.dll`/`.node`/`.jar` binaries in Git. All `5` production runtime dependencies and `277` build/dev dependencies come from locked `package-lock.json` via `npm ci` (`docs/signpath/sbom.json`). |
| **Active Maintenance & Released Format** | **PASS** | Public GitHub repository `Mustikx/VoxelHelm` with **already published** releases `v1.0.0` and `v1.0.1`; `v1.0.2` is currently an **unpublished local release candidate** (built and tested locally, not yet published or tagged on GitHub). |
| **No Malware / PUPs / Adware** | **PASS** | Zero telemetry, zero adware, zero auto-updaters, and no background network connections under default settings (`PRIVACY.md`; optional opt-in integrations may make periodic requests after explicit user enablement). |
| **No Hacking Tools / Vulnerability Scanners** | **UNCERTAIN** | `src/mod-security.js` performs local `.jar` Maven-coordinate advisory lookups against `https://api.osv.dev/v1/querybatch` (see Section 2). Marked **UNCERTAIN** — explicitly requesting SignPath Foundation eligibility confirmation. |
| **First-Party Signing Scope & Modified Electron Host** | **UNCERTAIN** | `.github/workflows/release-signpath.yml` uses an **inside-out** pipeline: Stage 1 signs `VoxelHelm.exe` inside `dist/win-unpacked` before packaging, and Stage 2 signs `VoxelHelm-v*-Setup-x64.exe` and `VoxelHelm-v*-Portable-x64.exe`; upstream Electron DLLs, Java, and Minecraft JARs are never re-signed. Because `VoxelHelm.exe` is an Electron host executable modified with VoxelHelm's icon, version resources, and ASAR integrity fuse, explicit SignPath Foundation eligibility confirmation for signing the modified `VoxelHelm.exe` is requested before enabling Stage 1 (`SIGNPATH_SIGN_INNER_EXE`). |
| **Trusted Build & Origin Verification** | **PASS** | Configured for `windows-latest`, `npm ci`, deterministic `npm run test:ci`, `signpath/github-action-submit-signing-request@v3`, `signpath-release` manual approval, and post-signing Authenticode + timestamp + SHA-256 verification. Currently **disabled** (`SIGNPATH_ENABLED != 'true'`). |

---

## 2. OSV-Based Mod Vulnerability Scanner Audit (`src/mod-security.js`)

Under SignPath Foundation terms, software must not include hacking tools, exploitation utilities, or active vulnerability scanners targeting systems or networks.

**Exact Functionality of `src/mod-security.js`:**
- **Scope:** Local, read-only inspection of `.jar` files inside the user's selected Minecraft server `mods/` folder.
- **Permissions & Safety Bounds:** Requires `security.read` authorization, re-checks principal before and after network calls, uses `O_NOFOLLOW` and `sameFile` stat verification, limits JAR size (`64 MiB`), entry count (`4096`), nested JAR depth (`1`), and response size (`2 MiB`).
- **Data Transmitted:** Extracts Maven coordinates (`groupId:artifactId`, `version`) from `META-INF/maven/*/*/pom.properties` and posts `{ package: { ecosystem: 'Maven', name }, version }` batches to `https://api.osv.dev/v1/querybatch` (`credentials: 'omit'`, `redirect: 'error'`).
- **What It Does NOT Do:** Does not scan networks, ports, remote hosts, or OS configurations; does not probe, exploit, or bypass security controls.
- **Conclusion:** While functionally a passive software-composition advisory check (similar to `npm audit` for Minecraft mods), SignPath Foundation's policy wording on vulnerability scanners makes reviewer confirmation mandatory. The feature is **preserved intact and fully disclosed**; eligibility remains **UNCERTAIN** until SignPath approves the application.

---

## 3. Production Dependencies, Licenses & SBOM

Full machine-readable inventory: [`docs/signpath/sbom.json`](sbom.json) (`282` total locked packages in `package-lock.json`: `5` runtime, `277` development/build).

| Package | Version | License | Scope |
| --- | --- | --- | --- |
| `pend` | `1.2.0` | `MIT` | Runtime (transitive via `yauzl`) |
| `pidusage` | `4.1.0` | `MIT` | Runtime (CPU/RAM process telemetry) |
| `smol-toml` | `1.9.1` | `BSD-3-Clause` | Runtime (Velocity/mod TOML config parsing) |
| `yaml` | `2.9.1` | `ISC` | Runtime (Docker Compose & plugin YAML) |
| `yauzl` | `3.4.0` | `MIT` | Runtime (bounded ZIP/JAR inspection) |

- **Bundled binaries in repository:** None (`0` `.exe`, `.dll`, `.node`, `.jar`, `.bat`, `.ps1`, `.sh` files tracked in source).
- **Electron packaging (`electron@45.5.0`, `electron-builder@26.18.1`):** Fetched strictly during build via `npm ci`. Only VoxelHelm's own `VoxelHelm.exe`, `VoxelHelm-v1.0.2-Setup-x64.exe`, and `VoxelHelm-v1.0.2-Portable-x64.exe` are staged for signing.

---

## 4. Source Code Transparency vs. Automated Test Coverage (Measured Separately)

> Publicly inspectable source code does **not** equate to test coverage or independent manual code review. Both metrics are reported separately below.

### A. Source Code Transparency
- **Repository:** `https://github.com/Mustikx/VoxelHelm` (public MIT-licensed JavaScript/ESM + HTML/CSS, no obfuscation or minification).
- **Source footprint (`src/`):** `82` files, `22,171` lines.
- **Test footprint (`test/`):** `86` files, `11,330` lines.
- **Build reproducibility:** Locked `package-lock.json` (`npm ci`) on GitHub-hosted `windows-latest`.

### B. Automated Test Coverage (`docs/signpath/coverage-report.txt`)
Measured via `node --test --experimental-test-coverage` across all deterministic test files (`83` files):
- **All Node-instrumented files:** **`79.37%` line coverage**, **`70.83%` branch coverage**, **`76.03%` function coverage**.
- **Scope note:** `src/ui/v2-views.js` (`3.65%` in Node V8 coverage) executes inside the Chromium renderer rather than Node.js and is verified via live Playwright Chromium E2E tests (`test/v102-release-audit.test.js`, `test/integration-audit-security.test.js`, `test/v2-review3-remediation.test.js`).
- **Manual review:** Independent AI-assisted and maintainer release audits have been performed; no formal third-party human security audit firm has audited the codebase.
