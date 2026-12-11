# VoxelHelm V2 Core Lab — Integration Handoff (`dev/v2-core-lab`)

Base checkpoint: `235042f` (`dev/v2-core`)
Shared files modified: **None** (`desktop.js`, `desktop-access.js`, `desktop-lab.js`, `authorization.js`, `docker-manager.js`, `core.js`, `backup.js`, `inspect.js` are untouched).

## Owned Modules Added / Enhanced

1. **Sandbox Lab Manager (`src/sandbox-lab-manager.js`)**
   - `createSandboxLabManager({ resolveRoots, resolvePrincipal, limits?, clock? })`
   - Methods: `inspectLabUsage`, `verifyAndInspectRevision`, `assertQuotaAvailable`, `cleanupArtifact` (`confirmed: true`), `recoverStaleLabArtifacts` (`confirmed: true`).
   - Enforces non-overlapping real directories, no symlinks, server-scoped `sandbox.run` re-authorization, and quota limits (`maxClones`, `maxRevisions`, `maxCandidates`, `maxTotalBytes`).

2. **Dependency-Aware Failing-Mod Isolation (`src/mod-isolation.js`)**
   - Preserves existing `createModIsolation.isolate(...)` exhaustive `2^n` path.
   - Adds `isolateWithDependencies({ principal, serverId, mods, dependencies, signal, maxRuns, onProgress })` supporting 1..64 mods via transitive dependency-closure expansion and bounded delta-debugging (`ddmin`), reporting inconclusive/multi-cause/budget-exhausted honestly.

3. **Automated Dependency Diagnosis & Multi-Provider Resolver (`src/dependency-resolver.js`)**
   - `extractDependencyGraph(inspection)` -> `{ mods, dependencies }` compatible with `isolateWithDependencies`.
   - `diagnoseDependenciesOffline(cloneRoot)` -> classifies `missing`, `incompatible`, `uncertain`.
   - `createDependencyResolver({ resolveRoots, resolvePrincipal, fetcher })` -> `analyzeAndResolve(...)` (Modrinth + optional CurseForge with `allowNetwork: true`), `downloadAndRepairRevision(...)` (SHA-512/SHA-1 verified download + `createDependencyRepair`). Never selects or installs incompatible versions.

4. **Hardened Isolated Boot Runner & HMAC Boot Receipts (`src/isolated-runtime.js`)**
   - `probeIsolatedRuntime({ runtimePath? })` -> fails closed with `ISOLATED_RUNTIME_UNAVAILABLE` when no Docker/Podman binary is present.
   - `createContainerBootRunner({ runtimePath?, image, resolveRevisionDir, ... })` -> re-verifies `verifyRevision(revDir)`, launches ephemeral container (`--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=256`), detects `Done!` vs crash vs timeout. **Never falls back to host execution.**
   - `createBootReceiptRegistry({ secret?, ttlMs?, clock? })` -> `issue(...)` and `resolveVerification(...)` (plugs directly into `createRepairDeployment`).

5. **Transactional Repair Deployment Enhancements (`src/repair-deployment.js`)**
   - Preserves all existing `preview`, `apply`, `rollback`, `recover`, `list` contracts.
   - When `resolveRoots(serverId)` includes `backupRoot`, `apply()` creates and verifies a full pre-deploy server snapshot via `backup()` + `verifyBackup()` before modifying `mods/`, returning `backupSnapshot`.
   - Revalidates `verifyRevision(artifact.root)` immediately before atomic commit (`fs.link` / `fs.rename`).

6. **Safe Mod Update Pipeline (`src/safe-mod-update.js`)**
   - `createSafeModUpdatePipeline({ resolveRoots, resolvePrincipal, runInVerifiedSandbox, serverStopped, fetcher, receiptRegistry })`
   - Methods: `checkCompatibleUpdates` (`allowNetwork: true`), `stageAndVerifyUpdate` (`createModrinthCandidates.download` -> `createSandboxUpdate` -> `createBootVerification` -> `receiptRegistry.issue`), `deployVerifiedUpdate` (`createRepairDeployment` preview + apply), `rollback`, `recover`, `listDeployments`.

## Required Integration Wiring for Codex (Shared Files)

1. **`src/desktop-lab.js`**:
   - Wire `createSandboxLabManager` to expose confirmed `lab-cleanup` and `lab-recover-stale` actions, and enforce `assertQuotaAvailable` before `clone`/`repair`/`update`/`download`.
   - Wire `createDependencyResolver` for `lab-diagnose-deps` and `lab-resolve-deps`.
   - Wire `createBootVerification` + `createContainerBootRunner` + `createBootReceiptRegistry` for `lab-boot-verify` when `probeIsolatedRuntime().available === true`.
2. **`src/desktop.js` & `src/desktop-access.js`**:
   - Expose scoped `repair.deploy` actions (`lab-deploy-preview`, `lab-deploy-apply`, `lab-deploy-rollback`, `lab-deploy-recover`, `lab-deploy-list`) wired to `createRepairDeployment` with `resolveRoots` returning `backupRoot` and `resolveVerification: receiptRegistry.resolveVerification`.
   - Expose `lab-update-check`, `lab-update-stage-verify`, `lab-update-deploy` via `createSafeModUpdatePipeline`.
3. **`src/docker-manager.js`**:
   - Optionally supply the enrolled/verified `runtimePath` and image policy to `createContainerBootRunner`.
