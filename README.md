# VoxelHelm

[![MIT License](https://img.shields.io/badge/license-MIT-579B78)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-343A40)](RELEASE_READINESS.md)
[![Node](https://img.shields.io/badge/node-%3E%3D24-579B78)](package.json)

[English](#getting-started) · [Türkçe](#türkçe)

VoxelHelm (formerly MineServer Toolkit) is a Windows x64 desktop management application for Minecraft Java Edition servers. It combines live console lifecycle controls, CPU/RAM & spark tick telemetry, offline log diagnostics, mod/plugin metadata inspection, SHA-256 verified backups, typed `server.properties` editing with rollback history, OpenSSH SFTP/systemd operations, and optional local Ollama troubleshooting in a single local workspace.

The interface and CLI support **English**, **Turkish**, and **Russian** with dark and light themes.

---

## Getting started

### Download Windows packages
For Windows x64, use `VoxelHelm Setup 1.0.0.exe` (installer) or `VoxelHelm 1.0.0.exe` (portable) from releases and verify its SHA-256 digest against `SHA256SUMS.txt`. **Windows binaries are currently unsigned.**

### Run from source
Requires **Node.js 24+** and an installed Java runtime matching your Minecraft server version (set `JAVA_HOME` when using multiple Java installations). VoxelHelm does **not** bundle Java or Minecraft server JARs.

```powershell
npm ci
npm test
npm run desktop
```

CLI usage (`voxelhelm`, with legacy alias `mst`):

```powershell
node src/cli.js --lang en analyze <path-to-log>
node src/cli.js --lang en set <server.properties> <key> <value>
node src/cli.js --lang en backup <server-dir> <new-backup-dir>
node src/cli.js --lang en restore <backup-dir> <new-target-dir>
node src/cli.js --lang en modrinth <query>
node src/cli.js --lang en run <server-dir> <jar-filename> [java-executable]
```

See [docs/USAGE.md](docs/USAGE.md), [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md), [RELEASE_NOTES.md](RELEASE_NOTES.md), and [RELEASE_READINESS.md](RELEASE_READINESS.md).

---

## Supported platforms and versions

| Area | Supported in 1.0.0 | Notes |
|---|---|---|
| Desktop OS | Windows x64 (NSIS installer + portable EXE) | Linux/macOS desktop packages are not built or validated for 1.0.0 |
| Node.js (source/CLI) | Node.js 24+ | Zero runtime native dependencies |
| Minecraft Server Types | Vanilla, Fabric, Paper (console + inspection); Forge, NeoForge, Quilt, Bukkit/Spigot (partial metadata checks) | Users must supply trusted JARs and accept the Minecraft EULA manually |
| Languages | Turkish (`tr`), English (`en`), Russian (`ru`) | UI + CLI + structured property help |

---

## Key capabilities and safety behavior

- **Lifecycle & Live Console:** Starts only user-selected regular `.jar` files via direct spawn (`shell: false`), tracks `Starting` / `Running` / `Stopping` / `Stopped` / `Crashed` states, color-separates `INFO` / `WARN` / `ERROR` lines, and never auto-modifies `eula.txt`.
- **Performance & Diagnostics:** Samples managed JVM CPU/RAM and system CPU/RAM from real process polls with time and scale axes (`0` synthetic curves), queries `spark tps` when spark is loaded, and analyzes logs offline while redacting IPs and common secret tokens.
- **Configuration Editor:** Parses `server.properties` safely, exposes type-aware controls (boolean switch, enum dropdown, bounded integer, text) with localized key descriptions, creates a backup before every write, and supports verifiable rollbacks stored under `~/.voxelhelm`.
- **Legacy Compatibility:** Automatically and non-destructively migrates schedules and rollback records from `~/.mineserver-toolkit` into `~/.voxelhelm` on first launch and continues supporting `.mst-backup-` property rollback files.
- **Verified Backups:** Enforces destination outside source, refuses symlinks and Windows junctions, verifies every copied file by SHA-256, and defers scheduled backups while a VoxelHelm-managed server is running.
- **Optional Remote & Local AI:** Remote SFTP/systemd uses OpenSSH Client with strict host-key pinning and explicit confirmation; local AI communicates solely with local Ollama on `127.0.0.1:11434` when explicitly enabled for the current session.

## Privacy and limitations

- Zero telemetry, zero analytics, zero automatic background updates, and zero external network calls except user-triggered Modrinth lookups and explicitly configured SSH/local Ollama operations.
- VoxelHelm detects only the server process it spawns; always stop external server processes before backing up or restoring worlds.
- Metadata compatibility checks are advisory and partial for Forge, NeoForge, and Quilt.
- Linux `systemd` commands are validated against a local OpenSSH loopback fixture, not an isolated production systemd host.

## Brand notice & license

VoxelHelm is independent open-source software licensed under the [MIT License](LICENSE). **NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.**

---

## Türkçe

VoxelHelm (eski adıyla MineServer Toolkit), Minecraft Java Edition sunucularını tek bir yerel çalışma alanından yönetmek için geliştirilmiş Windows x64 masaüstü uygulamasıdır. Canlı sunucu konsolu, gerçek CPU/RAM ve `spark` ölçümleri, çevrimdışı günlük doktoru, mod/eklenti analizi, SHA-256 doğrulamalı yedekleme, tür destekli `server.properties` editörü ve isteğe bağlı OpenSSH/Ollama araçlarını birleştirir.

- **Kurulum:** `VoxelHelm Setup 1.0.0.exe` veya taşınabilir `VoxelHelm 1.0.0.exe` dosyasını indirip `SHA256SUMS.txt` ile doğrulayın. Windows paketleri şu anda **imzasızdır**.
- **Veri Geçişi:** Önceki `~/.mineserver-toolkit` zamanlama ve ayar geri alma kayıtları ilk açılışta bozulmadan `~/.voxelhelm` dizinine kopyalanır; mevcut kullanıcı dosyaları silinmez.
- **Belgeler:** [Kullanım Kılavuzu](docs/USAGE.md) · [Sorun Giderme](docs/TROUBLESHOOTING.md) · [Sürüm Notları](RELEASE_NOTES.md) · [Doğrulama Kaydı](RELEASE_READINESS.md) · [Güvenlik](SECURITY.md)
