# SignPath Foundation Manual Account Setup, MFA & Activation Guide

> **Current Status:** Production signing is **DISABLED** in `.github/workflows/release-signpath.yml` (`if: vars.SIGNPATH_ENABLED == 'true'`). Do not enable it until SignPath Foundation approves VoxelHelm and all steps below are completed.

## 1. Account Security & MFA Prerequisites

1. **GitHub MFA:** Ensure Multi-Factor Authentication (TOTP/passkey/security key) is enabled on the `Mustikx` GitHub account (`Settings -> Password and authentication`).
2. **SignPath Account & MFA:** Register on [signpath.io](https://signpath.io/) / apply at [signpath.org/apply](https://signpath.org/apply) and immediately enable MFA on your SignPath user account.
3. **Maintainer Alignment:** Ensure the SignPath organization administrator matches the `Mustikx` GitHub repository owner.

## 2. Application Submission

1. Submit the application at `https://signpath.org/apply` using the prepared text in [`APPLICATION_DRAFT.md`](APPLICATION_DRAFT.md).
2. Ensure `CODE_SIGNING_POLICY.md`, `PRIVACY.md`, `README.md`, and `site/index.html` are pushed to `main` (when ready for publication) so SignPath reviewers can inspect the live policy links.
3. Wait for explicit SignPath Foundation confirmation—especially regarding the `src/mod-security.js` OSV.dev advisory lookup disclosure.

## 3. Post-Approval SignPath Configuration

1. **Install SignPath GitHub App:** In SignPath -> *Trusted Build Systems* -> add **GitHub.com**, install the SignPath GitHub App on `Mustikx/VoxelHelm`.
2. **Create Project & Artifact Configuration:**
   - Create project `voxelhelm` in SignPath.
   - Configure Artifact Configuration using [`artifact-configuration.md`](artifact-configuration.md) so only `VoxelHelm-v*-Setup-x64.exe`, `VoxelHelm-v*-Portable-x64.exe`, and `VoxelHelm.exe` are signed.
3. **Create Signing Policy with Origin Verification & Manual Approval:**
   - Enable **Verify origin** restricted to `https://github.com/Mustikx/VoxelHelm` (`refs/tags/v*` or `refs/heads/main`).
   - Require **manual approval** in the SignPath signing policy.
4. **Generate API Token:** Create a scoped CI user/token in SignPath with permission to submit signing requests for the `voxelhelm` project.

## 4. GitHub Repository & Environment Configuration

1. **Create Protected Environment:** In GitHub `Settings -> Environments`, create `signpath-release`:
   - Enable **Required reviewers** and add `Mustikx`.
   - Restrict deployment branches/tags to `v*` tags (and `main` if using `workflow_dispatch`).
2. **Add Secret (never commit to Git):**
   - `SIGNPATH_API_TOKEN` = `<SignPath CI API token>`
3. **Add Repository Variables (`Settings -> Secrets and variables -> Actions -> Variables`):**
   - `SIGNPATH_ORG_ID` = `<SignPath Organization UUID>`
   - `SIGNPATH_PROJECT_SLUG` = `voxelhelm`
   - `SIGNPATH_POLICY_SLUG` = `<outer package signing policy slug>`
   - `SIGNPATH_APP_POLICY_SLUG` = `<inner VoxelHelm.exe policy slug, if approved>`
   - `SIGNPATH_SIGN_INNER_EXE` = `true` (only after SignPath Foundation explicitly confirms eligibility for the modified Electron `VoxelHelm.exe`)
   - `SIGNPATH_EXPECTED_SIGNER_SUBJECT` = `<expected SignPath Foundation certificate subject substring>`
   - `SIGNPATH_ENABLED` = `true` (only set after all above items are verified!)

## 5. Post-Signing Verification Checklist

After triggering `.github/workflows/release-signpath.yml` on a release tag:
- Confirm GitHub Actions `sign-and-verify` job waits for manual environment approval and SignPath policy approval.
- Confirm `Get-AuthenticodeSignature` reports `Status = Valid` and non-null `TimeStamperCertificate`.
- Confirm `SHA256SUMS.txt` was generated **after** signing and matches the signed `.exe` files.
- Update `site/index.html` with the signed checksums and remove the "pending/unsigned" notice only after signed binaries are published.
