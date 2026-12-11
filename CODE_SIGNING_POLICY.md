# VoxelHelm Code Signing Policy

> **Status: Pending SignPath Foundation Application**  
> VoxelHelm has **not yet been accepted** by SignPath Foundation. Production code signing is currently **disabled**, and existing local/release Windows binaries (including `v1.0.0`, `v1.0.1`, and `v1.0.2` release candidates) are **unsigned**. Do not trust any binary claiming to be signed by VoxelHelm until this notice is updated and verified Authenticode signatures are published.

---

## 1. Program & Signing Authority

VoxelHelm intends to use free code signing provided by **[SignPath.io](https://signpath.io/)** with a certificate issued by **[SignPath Foundation](https://signpath.org/)**.

- **Repository:** `https://github.com/Mustikx/VoxelHelm`
- **Website:** `https://mustikx.github.io/VoxelHelm/`
- **License:** MIT License (`LICENSE`)

## 2. Team & Maintainer Roles

| Role | GitHub Account | Responsibilities |
| --- | --- | --- |
| **Project Lead / Maintainer / Approver** | `Mustikx` (`167460620+Mustikx@users.noreply.github.com`) | Maintains source repository, reviews commits/PRs, triggers release workflows, and provides manual SignPath release approval using MFA-protected accounts. |

- Pull request builds from forks or unreviewed branches are **never** eligible for code signing.
- Signing credentials (`SIGNPATH_API_TOKEN`) are stored exclusively in GitHub Actions Secrets within a manually approved deployment environment (`signpath-release`) and are never embedded in source code or build logs.

## 3. Scope of Signed Artifacts

When SignPath Foundation approval is granted, VoxelHelm will sign **only** its own first-party Windows release artifacts built directly from locked source on GitHub-hosted runners:

1. `VoxelHelm-v<version>-Setup-x64.exe` (NSIS installer & embedded uninstaller built by VoxelHelm's CI workflow)
2. `VoxelHelm-v<version>-Portable-x64.exe` (Portable executable wrapper built by VoxelHelm's CI workflow)
3. `VoxelHelm.exe` (first-party Electron application host binary stamped with `ProductName: VoxelHelm` and `ProductVersion: <version>`)

**Explicit Exclusions:** VoxelHelm **never** re-signs upstream third-party binaries (e.g., Chromium/Electron framework DLLs, Adoptium/Oracle Java runtimes, Minecraft server JARs, third-party mods/plugins, or `playit.gg` binaries) with VoxelHelm's certificate.

## 4. Build Integrity, Origin Verification & Post-Signing Checks

Every signed release build must satisfy all of the following controls in `.github/workflows/release-signpath.yml`:

1. **GitHub-Hosted Windows Runner (`windows-latest`)** — no self-hosted or unverified build machines.
2. **Locked Dependencies (`npm ci`)** — deterministic install from `package-lock.json`.
3. **Automated Security & Test Gates** — `npm audit --omit=dev` and `npm run test:ci` must pass before packaging.
4. **SignPath Origin Verification** — uses `signpath/github-action-submit-signing-request` with GitHub Trusted Build System verification so SignPath independently verifies repository, branch/tag, commit SHA, and workflow run URL.
5. **Manual Approval Gate** — signing requires explicit human approval in both GitHub Actions (`signpath-release` environment) and SignPath signing policy.
6. **Post-Signing Verification** — after signing completes, the workflow validates Authenticode signature status (`Valid`), signer subject, and RFC 3161 trusted timestamp before generating `SHA256SUMS.txt`.

## 5. Privacy & Security Disclosures

VoxelHelm collects **zero telemetry** and contains **no malware, PUPs, or active network/system vulnerability scanners**. All optional network integrations (including the OSV.dev Maven-coordinate mod advisory lookup, Modrinth, CurseForge, Discord, OpenSSH, playit.gg, and optional AI endpoints) are documented in [`PRIVACY.md`](PRIVACY.md) and [`SECURITY.md`](SECURITY.md).

## 6. Compromised Key / Incident Reporting

Suspected signing abuse, malicious artifacts, or security vulnerabilities should be reported immediately via GitHub Security Advisories at `https://github.com/Mustikx/VoxelHelm/security/advisories` (see [`SECURITY.md`](SECURITY.md)).
