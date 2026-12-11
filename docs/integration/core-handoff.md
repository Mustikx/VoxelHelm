# Core integration handoff

Branch: `dev/v2-core`. Do not merge, push or publish. Antigravity owns original groups 8, 9, 10, 11, 12 and 15, including deployment implementation and dedicated tests; this branch does not alter that ownership.

The latest full unsandboxed regression at `445a6d1` ran 337 tests: 328 passed, 5 failed, 4 skipped. Five failures were Lab-owned:

1. `repair-deployment.test.js`: simulated trusted receipt permits a single additive deployment and verified rollback.
2. `repair-deployment.test.js`: rollback refuses a modified deployed file.
3. `update-deployment.test.js`: simulated boot receipt permits replacement and guarded rollback without touching world.
4. `update-deployment.test.js`: replacement rejects production drift, invalid receipts and modified deployed files.
5. `update-deployment.test.js`: replacement recovery restores prepared transactions and recognizes interrupted rollback.

The failures include `CORRUPT_STATE` from journal validation, and an unavailable status. A likely Windows cause is `Number.isSafeInteger` validation of inode numbers: 19 of the first 80 `src` entries examined had inode values outside JavaScript's safe integer range. This is a hypothesis; confirm with a retained failing journal. Exact bigint filesystem identities represented as strings and safe handling of existing journals require Lab-owner review. No Lab-owned implementation or dedicated tests were modified to fix these failures.

Live Docker daemon and live remote SSH management are BLOCKED for verification: no trusted daemon or peer was supplied. OS-enforced filesystem isolation is BLOCKED: path validation and prepared clones do not provide kernel isolation. Do not execute untrusted server/mod code on the host. Existing Lab integration hooks and proposed boundaries are documented in `core-api.md`.

Final targeted owned-module run: 140 tests, 137 passed, 0 failed, 3 skipped for unavailable symlink privilege. See `test-evidence/final-targeted.txt`. This targeted result is not a live Docker/SSH test or a passing full regression. The most recent working-tree changes bind credential approval to the authoritative owner-visible selected path and suppress the path for scoped credentials; local UI tests passed, but the live HTTP change still needs verification.
