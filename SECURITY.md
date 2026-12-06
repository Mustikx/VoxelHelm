# Security Policy

**Current Version:** `1.0.1`

## Reporting a vulnerability

Do **not** disclose exploitable vulnerabilities, credentials, private keys, or sensitive server logs in public issues or pull requests.

Please report security issues privately through the repository host's **Private Vulnerability Reporting / Security Advisories** tab once hosted publicly, or contact the maintainers directly through a private channel. Maintainers aim to acknowledge private security reports within **7 business days**.

## Threat model and local design boundaries

VoxelHelm is a local desktop application with the following explicit security controls:

- **Electron isolation:** Renderer windows run with `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `devTools: false`, no preload script, disabled permission requests/checks, blocked `will-navigate` / `will-redirect` / webviews, and denied new-window opens (enforced both on the main window and globally via `app.on('web-contents-created', ...)`).
- **Strict Content Security Policy:** `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'`.
- **Loopback API authentication & payload validation:** Local API listens only on `127.0.0.1`, validates `Host` and `Origin` headers against the active ephemeral port, enforces a 16 KiB request body cap, requires plain non-array JSON object payloads (`action` string and optional plain object `data`), and compares session tokens in constant time (`x-vh-token` or `HttpOnly; SameSite=Strict` session cookie).
- **No arbitrary shell spawning & Java shim protection:** Minecraft Java processes and Windows OpenSSH (`ssh.exe` / `sftp.exe` resolved under `System32`) execute directly with `shell: false`. `resolveJava()` and `verifyJavaExecutable()` resolve `realpath` and reject `.cmd`/`.bat` shims before probing or launching managed servers.
- **Symlink & path traversal protections:** Log diagnostics (with linear-time ReDoS-safe secret redaction), JAR archive readers, property editors, `inspectServer(dir)` mod/plugin directory inspection, and SHA-256 verified backups check `lstat` and reject symlinks, Windows junctions, Zip-Slip/oversized entries, and overlapping source/destination trees.
- **Continuous static & dependency scanning:** Every push and pull request runs GitHub Actions with least-privilege permissions (`permissions: {}` at workflow level) and CodeQL (`github/codeql-action@v4`, `javascript-typescript`), verified at **0 open code-scanning alerts** on `security/v1.0.1`. Production dependencies (`npm audit --omit=dev`) report **0 vulnerabilities**.

## Explicit unresolved advisories & trust boundaries

- **Dev/build-time `glob <=14.0.5` advisory (`GHSA-c6wh-w8c3-cv3g`):** `npm audit` across the full development tree reports 10 moderate advisories in transitive `devDependencies` (`glob <=14.0.5` under `electron-builder@26.18.1`). `glob` is a build-time tool only and is **not** shipped inside the runtime `app.asar` bundle (`npm audit --omit=dev` has **0** vulnerabilities). Mitigate during local builds by never building inside directory paths containing `{` or `}` brace characters.
- **Backup integrity manifest & authentication boundary:** Backups write a versioned SHA-256 integrity manifest (`.voxelhelm-manifest.json`, format version `1`) using same-filesystem atomic staging (`.vh-staging-*` / `.vh-restore-staging-*`), `BigInt` `statfs` `ENOSPC` preflight, and pre-restore verification (`verifyBackup`). **Important threat boundary:** unkeyed SHA-256 manifests detect accidental corruption, truncation, partial writes, missing files, and unexpected extra files, **but a SHA-256 manifest alone does NOT provide cryptographic authentication (such as HMAC or digital signatures) against an attacker who can alter both the backup files and the manifest itself.** Legacy backups without a manifest are never automatically marked verified (`verified: false`) and require explicit user confirmation (`--allow-unverified` in CLI or explicit confirmation in the UI) before restore.
- **Same-user trust boundary:** As a local desktop application, any process running under the **same** OS user account can access the user's files, `~/.voxelhelm`, and local Minecraft server directories directly. Keep your OS account protected and run only trusted Minecraft server JARs and mods.
- **Log redaction boundary:** Redaction masks recognized credential fields and IP addresses on a best-effort basis; it cannot identify every secret or log format. Review logs and prompts before sharing them or sending them to a local model.
