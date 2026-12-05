# Security Policy

## Reporting a vulnerability

Do **not** disclose exploitable vulnerabilities, credentials, private keys, or sensitive server logs in public issues or pull requests.

Please report security issues privately through the repository host's **Private Vulnerability Reporting / Security Advisories** tab once hosted publicly, or contact the maintainers directly through a private channel. Maintainers aim to acknowledge private security reports within **7 business days**.

## Threat model and local design boundaries

VoxelHelm is a local desktop application with the following explicit security controls:

- **Electron isolation:** Renderer windows run with `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `devTools: false`, no preload script, disabled permission requests/checks, blocked `will-navigate` / `will-redirect` / webviews, and denied new-window opens.
- **Strict Content Security Policy:** `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'`.
- **Loopback API authentication:** Local API listens only on `127.0.0.1`, validates `Host` and `Origin` headers against the active ephemeral port, enforces a 16 KiB request body cap, and compares session tokens in constant time (`x-vh-token` or `HttpOnly; SameSite=Strict` session cookie).
- **No arbitrary shell spawning:** Minecraft Java processes and Windows OpenSSH (`ssh.exe` / `sftp.exe` resolved under `System32`) execute directly with `shell: false`.
- **Symlink & path traversal protections:** Log diagnostics, JAR archive readers, property editors, and SHA-256 verified backups check `lstat` and reject symlinks, Windows junctions, Zip-Slip/oversized entries, and overlapping source/destination trees.
- **Same-user trust boundary:** As a local desktop application, any process running under the **same** OS user account can access the user's files and local Minecraft server directories directly. Keep your OS account protected and run only trusted Minecraft server JARs and mods.
