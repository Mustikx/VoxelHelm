# SignPath Foundation Open-Source Application Draft

> **Note:** This is a draft prepared for manual submission by the maintainer at `https://signpath.org/apply`. **Do not submit** without explicit maintainer review.

---

## Project Information

- **Project Name:** `VoxelHelm`
- **Website:** `https://mustikx.github.io/VoxelHelm/`
- **Source Repository:** `https://github.com/Mustikx/VoxelHelm`
- **License:** MIT License (`https://github.com/Mustikx/VoxelHelm/blob/main/LICENSE`)
- **Code Signing Policy:** `https://github.com/Mustikx/VoxelHelm/blob/main/CODE_SIGNING_POLICY.md`
- **Privacy Policy:** `https://github.com/Mustikx/VoxelHelm/blob/main/PRIVACY.md`
- **Security Policy:** `https://github.com/Mustikx/VoxelHelm/blob/main/SECURITY.md`

## Project Description

VoxelHelm (formerly MineServer Toolkit) is a free, open-source, local-first Windows desktop application (built with Node.js and Electron) for managing local Minecraft: Java Edition servers. It provides lifecycle and console management, real CPU/RAM and `spark` TPS/MSPT telemetry, SHA-256 verified backups and restores, typed `server.properties` editing with rollback journals, a Modrinth/CurseForge content center, a Sandbox Lab for isolated dependency repair and mod conflict isolation, and optional opt-in integrations (SSH server profiles, Discord chat bridge, `playit.gg`, Docker management, and local Ollama / cloud AI log diagnostics).

## Maintainers & Governance

- **Primary Maintainer / Project Lead:** `Mustikx` (`https://github.com/Mustikx`)
- **Commit & Signing Authority:** Single maintainer organization (`Mustikx`); the SignPath organization will enforce GitHub Trusted Build System + Origin Verification (`main` / `v*` tags) and manual release approval in both GitHub Environments (`signpath-release`) and SignPath signing policies.

## Release History

- `v1.0.0` (published on GitHub)
- `v1.0.1` (published on GitHub — security hardening and CodeQL remediation release)
- `v1.0.2` (unpublished local release candidate — integrates Content Center, Sandbox Lab, Remote Web Dashboard with optional TLS, and v1.0.1 compatibility)

## Artifacts to Be Signed

Only first-party Windows x64 executables built from source on GitHub-hosted `windows-latest` runners via `npm ci` and `npm run dist`:
1. `VoxelHelm-v<version>-Setup-x64.exe` (NSIS installer)
2. `VoxelHelm-v<version>-Portable-x64.exe` (Portable executable)
3. `VoxelHelm.exe` (first-party Electron application host binary stamped `ProductName: VoxelHelm`)

Upstream third-party binaries (Electron/Chromium DLLs, Java runtimes, Minecraft JARs, third-party mods) are excluded and never re-signed.

## Source Transparency & Build Security

- 100% open-source JavaScript (ESM), HTML, and CSS (`82` source files, `22,171` lines; `86` test files, `11,330` lines); zero obfuscation and zero prebuilt binaries in Git.
- Locked dependency tree (`package-lock.json` via `npm ci`, `5` permissive runtime packages: `pend`, `pidusage`, `smol-toml`, `yaml`, `yauzl`).
- Deterministic CI suite (`npm run test:ci`: `412` tests, `79.37%` Node line coverage) and `npm audit --omit=dev` run before packaging.
- Pull requests are never signed; release signing uses `signpath/github-action-submit-signing-request@v3` with Origin Verification, manual approval, Authenticode + RFC 3161 timestamp validation, and post-signing `SHA256SUMS.txt`.

## Explicit Security & Network Feature Disclosure

- **Zero Telemetry & Default-Offline Behavior:** Under default settings, VoxelHelm collects no telemetry, analytics, or crash reports and makes no background connections. Optional user-enabled integrations (such as the Discord bridge, SSH automation, or `playit.gg`) may make periodic or persistent network requests after explicit opt-in.
- **OSV.dev Mod Advisory Check (`src/mod-security.js`):** When an authorized user triggers a mod security scan, VoxelHelm reads local `mods/*.jar` `META-INF/maven/*/*/pom.properties` coordinates and queries Google's public `https://api.osv.dev/v1/querybatch` API for known CVE advisories. It is strictly a passive local software-composition advisory check (never a network, port, or host vulnerability scanner, and never exploits or bypasses security controls).
- **Optional Integrations (Disabled by Default):** Modrinth/CurseForge content APIs, Mojang/PaperMC/Fabric/Forge/NeoForge/Quilt/Adoptium downloads, Discord bot bridge, host-key-pinned OpenSSH, `playit.gg`, Docker, loopback/TLS Remote Web Dashboard, and redacted Ollama/Cloud AI troubleshooting are strictly user-initiated or opt-in (`PRIVACY.md`).
