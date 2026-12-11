# Core verification matrix — in progress

Evidence is limited to the tests and environments stated below. A passing mock test does not establish production or live integration behavior. See CORE-STATE.md and core-api.md for detailed contracts and limitations.

| Core group | Implemented | Verified | Remaining / blocked |
| --- | --- | --- | --- |
| Event automation and durable scheduling | Durable rules and interval claims; desktop backup and stop actions | Targeted automation tests passed; persisted history checked | Event delivery is not durable; generalized events and remote automation incomplete |
| Role-based authorization, trusted identities and persistent grants | Scoped roles and persistent desktop credentials | Scoped desktop credential integration passed | Complete feature and security review pending |
| Server lifecycle and health monitoring | Managed lifecycle and sampled health transitions | Desktop lifecycle integration passed with mock processes | Live Minecraft verification outstanding |
| Backup retention and verified recovery | Preview, quarantine, restore, purge and recovery interfaces | Desktop retention/recovery integration passed | Actual world consistency is not proven by hashing |
| Distributed multi-machine management | Pinned SSH profiles and fixed service operations | Controlled-runner and desktop enrollment tests | Live remote machine unverified |
| Docker and container management | Pinned executable and enrolled container interfaces | Controlled runner and desktop enrollment test | Live daemon unavailable; actual daemon behavior unverified |
| Filesystem isolation | Path, clone and file-boundary protections | Existing targeted tests; symlink checks skipped on this host | OS-enforced isolation and skipped checks require a suitable host |
| Hardware-aware optimization | Hardware sampling and advisory tuning | Existing focused tests; comprehensive review pending | Live workload validation outstanding |
| Persistent before/after performance benchmarks | Durable scoped tick samples and process observations | Six benchmark tests and durable reopen tests passed; desktop lifecycle integration passed | Results are workload dependent, not controlled experiments |
| Mod vulnerability scanning | Local Maven metadata inventory and opt-in OSV matching | Focused scanner tests passed; synthetic OSV check previously recorded | Non-Maven and dynamic dependencies remain outside coverage |
| JVM memory recommendations | Hardware-aware advisory heap estimates, CLI and desktop | Existing focused tests; actual host memory sampled | No live JVM launch verified |
| Plugin SDK, trusted transport and API | Scoped plugin interfaces and pinned TLS transport | Desktop plugin integration and controlled peer tests | External plugin peer unverified |

Latest targeted integration run: 42 tests, 39 passed, 2 skipped for missing symlink privileges, 1 failed: Lab clone returned `CLONE_FAILED` at lifecycle.test.js:989. The full regression suite and final evidence are outstanding. Lab implementation and dedicated tests are owned by Antigravity.

Unsandboxed full regression with Microsoft JDK: 317 tests, 309 passed, 4 failed, 4 skipped. The desktop E2E failure passed on isolated rerun; its fixed wait makes load sensitivity plausible, not proven. Three Lab-owned deployment failures returned `CORRUPT_STATE` from journal validation. Targeted doctor, process metrics, and remote tests passed 15/15 outside the sandbox. Full evidence is retained in the chat workspace; this is not a passing full suite.

Latest full regression at 27c3425: 320 tests, 314 passed, 2 failed, 4 skipped. Both failures are Lab-owned deployment rollback/recovery; the desktop E2E passed. Evidence is included in the review archive. Core-only targeted health and security suites passed; they do not establish full end-to-end coverage.

At f58ee86, combined unsandboxed targeted core run: 66 passed, 0 failed or skipped, covering desktop health, monitor, mod security and desktop security jobs, Docker manager and desktop adapter, durable and desktop automation, tuning, and benchmark stores. See test-evidence/core-targeted-current.txt in the review package. This is not a live Docker or Minecraft test and does not replace the full regression.

Latest full regression at da9922e: 326 tests, 321 passed, 1 failed, 4 skipped. The sole failure is Lab-owned replacement recovery returning `CORRUPT_STATE`; UI and live desktop E2E passed. Full evidence is included in the review archive. Event automation, JVM recommendations, benchmark comparison and mod scans now have desktop controls; OSV disclosure requires explicit confirmation.

Latest full regression at 8929723: 329 tests, 324 passed, 1 failed, 4 skipped. Lab-owned replacement recovery remains failing with CORRUPT_STATE; the retention/recovery desktop UI tests passed. Do not treat the suite as passing.

Latest full regression at 74c8b43: 334 tests, 325 passed, 5 failed, 4 skipped; all failures are in Lab-owned deployment tests. Credential, machine, container, backup, security, automation and benchmark desktop controls are implemented and targeted tests passed. Live container and remote-machine verification remain blocked by absent configured peers; filesystem boundaries do not establish OS-level isolation.

Latest full regression at 5bcc105: 335 tests, 328 passed, 3 failed, 4 skipped. The failures are Lab-owned update deployment journal tests; plugin local TLS and desktop integration tests passed. A real external plugin peer, configured remote SSH host, Docker daemon, and OS-enforced isolation remain unverified.

Latest full regression at 445a6d1: 337 tests, 328 passed, 5 failed, 4 skipped; the failures are Lab-owned deployment journal tests. Desktop selection restoration and stale-response tests passed. This is not a passing full suite.
