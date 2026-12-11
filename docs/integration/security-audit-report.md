# VoxelHelm 1.0.2 — Independent Audit Remediation & Security Report

Integration Branch: `dev/v2-integration`
Sequential Regression Evidence: `docs/integration/test-evidence-final.txt` (**414 tests: 410 passed, 0 failed, 4 skipped due to Windows symlink privilege**)

## Findings Remediated (A–H)

### A. Windows Deployment Journal Identity (`src/repair-deployment.js`)
- **Defect Found**: Using `Number.isSafeInteger` rejected Windows NTFS 64-bit file inodes exceeding `2^53 - 1`, causing 5 `CORRUPT_STATE` failures in Core's suite; replacing it with `Number.isInteger` risked silent IEEE-754 floating-point precision loss for distinct inodes.
- **Remediation**: Switched all `fs.lstat` / `handle.stat` identity checks to `{ bigint: true }`, comparing exact `bigint` `dev`, `ino`, `size`, `mtimeNs`, and `ctimeNs`. Serialized all new journal identities as lossless decimal strings (`/^(?:0|[1-9][0-9]*)$/`). Legacy journals with safe integers (`Number.isSafeInteger(v)`) convert cleanly to `BigInt(v)`, while already-rounded unsafe numbers (`> Number.MAX_SAFE_INTEGER`) are rejected fail-closed (`CORRUPT_STATE`) without acting on imprecise IDs.
- **Tests**: `repair-deployment.test.js` (6/6 passed), `update-deployment.test.js` (3/3 passed), `integration-audit-security.test.js` (`Audit A & C` passed).

### B. Explicit User Acceptance of Minecraft EULA (`src/isolated-runtime.js`, `src/boot-verification.js`, `src/safe-mod-update.js`, `src/desktop-lab.js`, `src/ui/v2-views.js`)
- **Defect Found**: `createContainerBootRunner` previously wrote `eula=true` automatically before launching an isolated verification container.
- **Remediation**: Removed implicit EULA acceptance. Isolated boot (`createContainerBootRunner`, `createBootVerification.verify`, `stageAndVerifyUpdate`, `lab-boot-verify-start`, `lab-isolate-start`, `lab-update-stage-verify-start`) now requires explicit `eulaAccepted === true` confirmation, failing closed with `EULA_REQUIRED` otherwise, and records `{ accepted: true, acceptedBy, acceptedAt }` into `.vh-eula-acceptance.json` inside the container scratch workspace. The Sandbox Lab UI enforces an explicit localized EULA checkbox.
- **Tests**: `isolated-runtime.test.js` (`EULA_REQUIRED` verified), `integration-audit-security.test.js` (`Audit B & E` and Desktop `/api` `EULA_REQUIRED`).

### C. Mandatory Verified Pre-Deployment Backups (`src/repair-deployment.js`, `src/desktop-lab.js`, `src/safe-mod-update.js`)
- **Defect Found**: `repair-deployment.js` only created a pre-deploy backup when `backupRoot` happened to be provided.
- **Remediation**: Made `backupRoot` mandatory and strictly non-overlapping with `serverRoot`, `revisionRoot`, and `stateRoot`. Every `apply()` creates `pre-deploy-<transactionId>` via `backup()` and validates it with `verifyBackup()` before staging or promoting changes into `mods/`, aborting with `BACKUP_FAILED` on any failure and preserving backup/rollback artifacts if rollback fails.
- **Tests**: `repair-deployment.test.js`, `update-deployment.test.js`, `integration-audit-security.test.js` (`Audit A & C`).

### D. Dependency Identity, Compatibility & Server-Side Resolution Binding (`src/dependency-resolver.js`)
- **Defect Found**: Modrinth search fell back to `candidates[0]` when exact slug matching failed; CurseForge blindly selected `data[0]` / `filesRes.data[0]`; `downloadAndRepairRevision` trusted caller-supplied URLs and expected hashes on `resolution`.
- **Remediation**: Removed all fuzzy fallback (`candidates[0]` / `data[0]`). Modrinth and CurseForge require exact slug matching, loader/MC compatibility filtering, `-sources`/`-dev`/`-javadoc` exclusion, `https:` + pinned CDN host allowlist (`ALLOWED_CDN_HOSTS`), `readBoundedBytes` streaming 64 MiB limit (checking `Content-Length` and stream chunk totals without buffering via `arrayBuffer()`), authoritative server-side `resolutionId` binding (server/clone scoped, 15 min TTL, single-use), and post-download ZIP/JAR metadata verification (`verifyDownloadedCandidateJar`) confirming declared mod ID, loader, dependency version range, and MC constraint before `createDependencyRepair`.
- **Tests**: `dependency-resolver.test.js`, `static-audit-part1.test.js`, `static-audit-part2.test.js` (`Static 14`), `live-audit.test.js` (`Live 1` live Modrinth HTTPS), `integration-audit-security.test.js` (`Audit D`).

### E. Hardened Isolated Runtime & Accurate Readiness Contract (`src/isolated-runtime.js`, `src/boot-verification.js`, `src/desktop-lab.js`)
- **Defect Found**: `createContainerBootRunner` returned `processRunning: true` after container exit and could treat a transient log line before crash/exit as ready; runtime executable hashes and immutable image digests were unpinned.
- **Remediation**: Enforced `@sha256:` immutable digest image references (`SAFE_IMMUTABLE_IMAGE`), SHA-256 hashing + optional `expectedRuntimeSha256` executable pinning in `probeIsolatedRuntime`, unprivileged `--user=65534:65534` alongside `--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges`, pre-aborted `signal` checks, post-run `verifyRevision` drift verification, container `rm -f` cleanup on timeout/abort, and accurate exit state (`processRunning: !exited`, requiring `readyWhileAlive && !timedOut && exitCode === 0 && !exitSignal` for `shutdownVerified: true`). `boot-verification.js` keeps rejecting `{ processRunning: false }` without `shutdownVerified: true` as `inconclusive`. Host fallback is never permitted (`ISOLATED_RUNTIME_UNAVAILABLE` / `BLOCKED`).
- **Tests**: `boot-verification.test.js`, `isolated-runtime.test.js`, `static-audit-part1.test.js`, `static-audit-part2.test.js` (`Static 16`), `integration-audit-security.test.js` (`Audit B & E`).

### F. Prospective Lab Quotas & Reservations (`src/sandbox-lab-manager.js`, `src/desktop-lab.js`)
- **Defect Found**: `.vh-*` temporary/staging directories were excluded from quota byte totals, and concurrent lab operations lacked prospective byte/count reservations.
- **Remediation**: `inspectLabUsage` now counts `.vh-*` temporary/staging tree sizes; added `reserveQuota()` / prospective `assertQuotaAvailable()` accounting for live disk bytes + active concurrent reservations + estimated job size before work starts, releasing cleanly in `finally`, while `recoverStaleLabArtifacts` explicitly skips `.vh-deploy-*` / `.old` recovery files.
- **Tests**: `sandbox-lab-manager.test.js`, `static-audit-part1.test.js`, `integration-audit-security.test.js` (`Audit F`).

### G. Remote Management Security, TLS & Core Scoped Auth (`src/desktop.js`, `src/desktop-access.js`, `src/experience-api.js`)
- **Defect Found**: Remote listener previously allowed plaintext HTTP when `allowLan: true` (`0.0.0.0`) and lacked session expiration, server binding, revocation, and Core scoped authorization.
- **Remediation**: Plaintext HTTP outside `127.0.0.1` is forbidden (`TLS_REQUIRED` when `allowLan: true` without verified non-symlink `tlsCert`/`tlsKey`); remote access uses `https.createServer({ minVersion: 'TLSv1.2' })` when TLS is configured, remains disabled by default, requires bearer/header token (never cookie-only CSRF), validates time-bounded revocable session identities or `credential-store.js` scoped tokens, invalidates server-bound sessions on opt-out or server change, checks Origin strictly, and enforces `authorizeDesktopAction` on every remote API call.
- **Tests**: `v2-review3-remediation.test.js`, `desktop-access.test.js`, `integration-audit-security.test.js` (`Audit G, H`).

### H. Cross-Feature Operation Locking & Pre-Commit Revalidation (`src/desktop.js`, `src/experience-api.js`, `src/desktop-lab.js`)
- **Defect Found**: Content, modpack, world, migration, backup, start, and Lab jobs could partially bypass each other's locks.
- **Remediation**: Unified `acquireDesktopMutation`, `withServerOperationLock`, and `acquireServerLock` across desktop lifecycle, backup/recovery, Experience mutating endpoints (`content-execute`, `content-toggle`, `content-remove`, `modpack-install`, `server-migrate`, `worlds-region-delete`), and all Lab mutations (`lab-*-start`, `lab-cleanup`, `lab-recover-stale`, `lab-deploy-apply`, `lab-deploy-rollback`, `lab-deploy-recover`), preventing concurrent incompatible operations and rechecking stopped-server state, authorization, and revision/filesystem identities before commit.
- **Tests**: `v2-review3-remediation.test.js`, `integration-audit-security.test.js`.
