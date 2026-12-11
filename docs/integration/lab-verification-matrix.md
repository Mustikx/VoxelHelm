# VoxelHelm V2 Core Lab — Feature Verification Matrix

Branch: `dev/v2-core-lab` (from `235042f`)
Host runtime check: `where.exe docker podman` -> not found; `wsl -l -v` -> no Linux distribution installed.

| # | Feature Group | Modules | Verification Scope & Evidence | Status |
| --- | --- | --- | --- | --- |
| 8 | Sandbox Lab | `sandbox-clone.js`, `sandbox-budget.js`, `revision-integrity.js`, `sandbox-lab-manager.js` | Real FS clone/verify/SHA-256 digests, quota limits, confirmed cleanup, stale staging recovery; symlink tests skipped on Windows without symlink privilege | **Real FS + Crypto Verified** |
| 9 | Failing-mod isolation | `mod-isolation.js` | Exhaustive `2^n` + `isolateWithDependencies` bounded delta-debugging preserving dependency closures across >8 mods, multi-cause & budget inconclusive reporting | **Logic + Auth + Concurrency Verified (controlled runner)** |
| 10 | Dependency repair | `dependency-repair.js`, `modrinth-candidates.js`, `dependency-resolver.js` | Offline Fabric/multi-loader diagnosis, live Modrinth `api.modrinth.com` candidate list & SHA-512 download (`lab-live-modrinth.test.js`), incompatible/conflict blocking, offline repair revision | **Live Modrinth Candidate Download Verified; Repair Revision Real FS Verified** |
| 11 | Isolated boot verification | `boot-verification.js`, `isolated-runtime.js` | Fail-closed `ISOLATED_RUNTIME_UNAVAILABLE` with zero host fallback; container flag hardening, ready/crash/timeout detection (mocked spawner); HMAC boot receipt registry tamper/expiry checks | **Logic/Flags/Receipts Verified (Mocked Spawner); Live Container Boot: BLOCKED (no Docker/Podman/WSL installed)** |
| 12 | Transactional repair deployment | `repair-deployment.js` | Real FS `preview`/`apply`/`rollback`/`recover`, pre-deploy `backup()` + `verifyBackup()`, immediate pre-commit `verifyRevision` revalidation, stopped-server & hash checks | **Real FS + Crypto + Backup Verified (trusted receipt via `createBootReceiptRegistry`)** |
| 15 | Safe mod updates | `sandbox-update.js`, `safe-mod-update.js` | Full pipeline: `checkCompatibleUpdates` -> `download` -> `createSandboxUpdate` -> `createBootVerification` -> `createBootReceiptRegistry` -> `createRepairDeployment` with pre-deploy backup & rollback | **End-to-End Pipeline Verified (controlled Modrinth/boot runner + Real FS/Backup)** |
