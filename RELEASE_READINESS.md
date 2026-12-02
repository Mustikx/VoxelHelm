# Publication readiness

## 1.0.0 Windows x64 validation — 2026-12-02

- Minecraft Java Edition 26.3 Vanilla, Fabric Loader 0.20.1 and Paper build 273 passed managed launch, console commands, process metrics, stop, backup and restore. SHA-256 comparison verified the restored file trees. Paper also passed restart and returned live spark data. The tests used isolated copies of a previously approved EULA file and loopback servers.
- Electron passed the three-language navigation, diagnostic, repair and rollback flow. OpenSSH rejected an unknown host key, then listed files, transferred data in both directions and issued the fixed service status command to a local fixture.
- Ollama 0.40.19 returned actual local inference through the Toolkit integration using `qwen2.5:0.5b`. The separate interface test verified session opt-in, redaction and text-only output.
- 57 automated tests passed. The Windows file symlink test was skipped for lack of privilege. The Windows junction test passed.
- The full npm audit reported zero known findings with Electron Builder 26.18.1 and `tar@8.0.5`. The Windows package uses JavaScript runtime dependencies and skips native dependency rebuilds. The unpacked Windows build opened from its ASAR and loaded the interface.
- The 1.0.0 NSIS installer installed, opened the app and uninstalled in an isolated Windows test. The portable executable opened separately. Both displayed the 1.0.0 interface, switched language and rejected an unauthenticated API request. The binaries are unsigned. The local release includes the two EXEs, a source ZIP and `SHA256SUMS.txt`.

The source review checked path boundaries, exclusive destinations, the property transaction journal, launcher selection, the loopback API, SSH host verification and the Ollama payload. Manual property edits now preserve line endings and refuse ambiguous definitions or a value that continues into the next line. Property replacements and journal writes are flushed before rename. The Electron launcher keeps its local session token out of stdout, and the Windows SSH client is resolved under System32.

The Linux systemd operation remains verified against a local SSH fixture. The isolated Ubuntu WSL2 import was blocked by unavailable Windows virtualization. The Windows release targets x64. Linux and macOS desktop builds, independent security review, and automatic detection of external Minecraft processes remain outside this validation. Concurrent external writers can still race filesystem checks. Stop all processes using a world before copying or editing it.

## 2026-12-02 source verification

This source remains 0.9.0-beta.3. The Windows regression suite passed 55 tests. The file symbolic-link test was skipped for insufficient Windows privilege. The Windows junction rejection test passed. Electron exercised all ten views in Turkish, English and Russian, localized error and diagnostic output, applied a previewed repair and rolled it back. A loopback Ollama protocol fixture confirmed explicit opt-in, masking and plain-text rendering. There was no real model inference.

An isolated Fabric 1.16.5 server with spark produced live one-minute TPS and MSPT readings. A scheduled SHA-256-verified backup deferred until the managed server stopped. The Electron workflow verified the backup and an exact property rollback. The Fabric range engine agreed with Fabric Loader 0.20.1 on all 214 comparable observations in the test matrix. OpenSSH rejected an unknown host and passed SFTP list, download and upload and a fixed service status query against a loopback fixture.

Production dependency audit reported zero known advisories. The full audit reported a high-severity development dependency issue in `tar@7.5.24`. Current Electron Builder and node-gyp request the 7.x series. `tar@8.0.2` passed file-based create and extract smoke checks, but rejected the streaming extraction interface used by node-gyp. The original dependency lock remains in place pending a compatible fix.

Release gates still open include a compatible packaging dependency fix, installer and portable verification, a live Linux systemd target, a real Ollama model, current-version Paper and Fabric, Linux and macOS desktop validation, independent security review, and reliable detection of external Minecraft processes. Performance recommendations have functional coverage. A before-and-after workload benchmark remains pending. No 1.0.0 installer, portable executable or source package was built or published.

Status: not recommended for public beta yet. 36 automated tests passed and one Windows symbolic-link test skipped for privilege. Electron automation observed an isolated simulated server start, receive a console command, report process CPU/RAM, restart and stop. The harness did not exit cleanly, so this is not a complete end-to-end pass. Actual Vanilla previously reached its EULA prompt; no EULA was accepted. Real running Minecraft lifecycle and full button-by-button UI verification remain outstanding.

Manual verified copies and property backups have regression coverage. Some technical UI strings remain English. Session token and backup limitations are documented in README. Application and archive parser have not been independently audited. Builds are unsigned. Do not infer complete compatibility from an empty result.

## Follow-up verification

The simulated-server Electron test exited successfully after changing the test harness cleanup from forcibly terminating the Electron process to awaiting normal `app.close()` after the server stopped. Start, command, CPU/RAM, restart and stop were observed in that test. This does not replace a test against a running Minecraft server. The Vanilla and Fabric test EULAs remain unaccepted as of this check. Full button coverage and real-world backup/restore remain pending.

## 0.9.0-beta.3 verification

Vanilla 1.16.5 and Fabric Loader 0.20.1 on Minecraft 1.16.5 were tested locally after the user accepted the EULA. Both produced a world and passed managed start, list command, process metrics, restart and stop. Each stopped server was copied, restored, and compared with SHA-256. Windows Oracle java8path was found to be a wrapper, so Java home is resolved before launch to measure the actual JVM. The simulated Electron lifecycle harness now exits normally. Full individual UI button verification and independent security audit remain outstanding. Tests apply only to this Windows environment. Builds are unsigned.
