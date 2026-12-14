<p align="center">
  <img src="src/assets/icon.png" alt="VoxelHelm icon" width="72" height="72" />
</p>

# VoxelHelm

[![Release](https://img.shields.io/github/v/release/Mustikx/VoxelHelm?color=579B78)](https://github.com/Mustikx/VoxelHelm/releases)
[![Downloads](https://img.shields.io/github/downloads/Mustikx/VoxelHelm/total?color=579B78)](https://github.com/Mustikx/VoxelHelm/releases)
[![CI](https://github.com/Mustikx/VoxelHelm/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Mustikx/VoxelHelm/actions/workflows/ci.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-579B78)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20x64%2FARM64%20%7C%20macOS-343A40)](RELEASE_READINESS.md)
[![Node](https://img.shields.io/badge/node-%3E%3D24-579B78)](package.json)

[English](#getting-started) · [Türkçe](#türkçe) · [Linux & Headless](docs/LINUX_HEADLESS.md) · [Screenshots](#screenshots)

VoxelHelm (formerly MineServer Toolkit) is a cross-platform desktop and headless management application for Minecraft Java Edition servers (Windows x64/ARM64, Linux x64/ARM64, macOS). It combines live console lifecycle controls, CPU/RAM & spark tick telemetry (`/metrics`), crash auto-restart & multi-server groups, offline log diagnostics, mod/plugin metadata inspection & pre-migration compatibility checks, SHA-256 verified backups, typed `server.properties` editing with rollback history, OpenSSH SFTP/systemd operations, and optional local Ollama troubleshooting in a single local workspace.

The interface and CLI support **English**, **Turkish**, and **Russian** with dark and light themes.

---

## Getting started

### Download & Build Packages
For Windows x64/ARM64 (`VoxelHelm-v1.1.0-Setup-<arch>.exe`, `VoxelHelm-v1.1.0-Portable-<arch>.exe`) or Linux x64/ARM64 (`AppImage`, `.deb`, `.rpm`, `.tar.gz`), verify SHA-256 digests against `SHA256SUMS.txt`. **All release binaries are currently unsigned.**

### Upgrade from v1.0.x
Upgrading from **v1.0.x** preserves `~/.voxelhelm/` (and `VOXELHELM_DATA_DIR`, schedules, scoped credentials, durable automation/benchmarks/machines, multi-server registry, property rollback histories, saved language/preferences) and existing server folders/worlds/backups without overwriting user files.

### Build from source / Headless / Packaging
Requires **Node.js 24+** (`npm ci`) and a local Java runtime matching your Minecraft server version (or use `voxelhelm java-install 21` for Temurin JRE `.zip` / `.tar.gz`). See [docs/LINUX_HEADLESS.md](docs/LINUX_HEADLESS.md) for systemd, Docker, and VPS reverse-proxy guides.

```powershell
npm ci
npm run test:ci
npm run desktop
npm run headless
npm run dist
```

CLI usage (`voxelhelm`, with legacy alias `mst`):

```powershell
node src/cli.js --lang en analyze <path-to-log>
node src/cli.js --lang en set <server.properties> <key> <value>
node src/cli.js --lang en backup <server-dir> <new-backup-dir>
node src/cli.js --lang en verify-backup <backup-dir>
node src/cli.js --lang en restore <backup-dir> <new-target-dir> [--allow-unverified]
node src/cli.js --lang en modrinth <query>
node src/cli.js --lang en run <server-dir> <jar-filename> [java-executable]
```

See [docs/USAGE.md](docs/USAGE.md), [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md), [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md), [PRIVACY.md](PRIVACY.md), [RELEASE_NOTES.md](RELEASE_NOTES.md), [RELEASE_READINESS.md](RELEASE_READINESS.md), and the [Screenshots](#screenshots) below.

> **Code Signing Status:** SignPath Foundation acceptance is **pending** (production signing is currently disabled; Windows binaries are unsigned). See [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md).

---

## Screenshots

| Overview | Live Console |
|---|---|
| ![VoxelHelm Overview](docs/screenshots/overview.png) | ![VoxelHelm Live Console](docs/screenshots/console.png) |

| Performance & spark Telemetry | Configuration Editor |
|---|---|
| ![VoxelHelm Performance and spark telemetry](docs/screenshots/performance.png) | ![VoxelHelm Configuration Editor](docs/screenshots/configuration.png) |

| Verified Backups | Server Doctor |
|---|---|
| ![VoxelHelm Verified Backups](docs/screenshots/backups.png) | ![VoxelHelm Server Doctor](docs/screenshots/diagnostics.png) |

---

## Supported platforms and versions

| Area | Supported in 1.1.0 | Notes |
|---|---|---|
| Desktop & Headless OS | Windows x64/ARM64, Linux x64/ARM64 (Ubuntu/Debian/Fedora/AppImage/tar.gz/systemd/Docker), macOS | Windows `Setup`/`Portable` x64 & ARM64 + Linux `tar.gz` x64/ARM64 built; native `.deb`/`.rpm`/`AppImage` build on Linux CI runners; **unsigned binaries** |
| System Requirements | Windows 10/11 x64, 4+ GB RAM (8+ GB recommended with MC server), Node.js 24+ (from source), Java 8–21+ per server | Isolated container verification requires separately installed & approved Docker/Podman |
| Minecraft Server Types | Vanilla, Paper, Purpur, Fabric, Forge, NeoForge, Quilt, Folia, Spigot/Bukkit, Bedrock, Velocity, BungeeCord | Users supply/approve trusted JARs & explicitly accept EULA |
| Languages | Turkish (`tr`), English (`en`), Russian (`ru`) | UI + CLI + structured property help + 35-feature coverage |

---

## Key capabilities and safety behavior

- **Lifecycle & Live Console:** Starts only user-selected regular `.jar` files via direct spawn (`shell: false`), validates Java strictly (`JAVA_HOME` is never silently bypassed), probes the configured TCP port (`exclusive: true`), acquires per-folder locks in `~/.voxelhelm/locks/`, tracks `Starting` / `Running` / `Stopping` / `Stopped` / `Crashed` states with structured failure codes (`lastFailureCode`: `eula-not-accepted`, `port-in-use`, `bad-java`, `corrupt-jar`, `launch-error`, `unexpected-exit`, `folder-locked`), recovers from 60-second `stop`/`restart` timeouts, and never auto-modifies `eula.txt`.
- **Performance & Diagnostics:** Samples managed JVM CPU/RAM and system CPU/RAM from real process polls with time and scale axes (`0` synthetic curves), queries `spark tps` when spark is loaded, and analyzes logs offline (including EULA rejections) while redacting IPs and common secret tokens.
- **Configuration Editor:** Parses `server.properties` safely, shares typed schema validation (`PROPERTY_SCHEMA` / `validatePropertyValue`) across CLI (`set`), HTTP API, and UI (rejecting out-of-range values like `server-port=99999` before disk I/O while preserving unknown custom keys and mixed line endings), creates a backup before every write, and supports verifiable rollbacks stored under `~/.voxelhelm`.
- **Legacy Compatibility:** Automatically and non-destructively migrates schedules and rollback records from `~/.mineserver-toolkit` into `~/.voxelhelm` on first launch and continues supporting `.mst-backup-` property rollback files.
- **Verified Backups:** Uses same-filesystem atomic staging (`.vh-staging-*` / `.vh-restore-staging-*`), `ENOSPC` preflight checks, symlink/junction/traversal rejection, in-flight source mutation checks, and a versioned SHA-256 manifest (`.voxelhelm-manifest.json`) verified before restore. Legacy manifestless backups are flagged unverified (`verified: false`) and require `--allow-unverified` (CLI) or explicit confirmation (UI).
- **Optional Remote & Local AI:** Remote SFTP/systemd uses OpenSSH Client with strict host-key pinning and explicit confirmation; local AI communicates solely with local Ollama on `127.0.0.1:11434` when explicitly enabled for the current session.

## Privacy and limitations

- Zero telemetry, zero analytics, zero automatic background updates, and zero external network calls except user-triggered Modrinth lookups and explicitly configured SSH/local Ollama operations.
- Windows binaries (`VoxelHelm-v1.0.2-Setup-x64.exe`, `VoxelHelm-v1.0.2-Portable-x64.exe`) are **unsigned**; Windows SmartScreen may warn until signed. Verify checksums against `SHA256SUMS.txt`.
- VoxelHelm monitors only the server processes it spawns; external Minecraft processes cannot be detected universally. Always stop external server processes before backing up or restoring worlds; live backups (`session.lock` present) emit an explicit warning and are not guaranteed consistent.
- CLI `run` and the desktop share a per-server-folder lock. This lock cannot prevent an independently launched Java process from accessing the same world.
- When an active world `session.lock` is detected, CLI and desktop start requests are rejected. A present but readable lock is only a warning; external processes cannot be detected universally.
- If the managed process cannot be terminated, VoxelHelm reports the failure and retains its folder lock while the application stays open.
- If VoxelHelm is interrupted while recovering a stale lock, a `.recovery` file can remain under `~/.voxelhelm/locks/` and blocks further recovery. After confirming that no VoxelHelm or Java process is using that server, remove the corresponding `.recovery` file to retry.
- A SHA-256 backup manifest detects accidental corruption, missing files, and unexpected extra files, **not** cryptographic tampering by an attacker able to rewrite both backup files and the manifest.
- Backup manifests are limited to 16 MiB. If a server contains too many files to fit, backup fails without publishing a snapshot; use another backup method for that server.
- Metadata compatibility checks are advisory and partial for Forge, NeoForge, and Quilt.
- Linux `systemd` commands are validated against a local OpenSSH loopback fixture, not an isolated production systemd host.

## Brand notice & license

VoxelHelm is independent open-source software licensed under the [MIT License](LICENSE). **NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.**

---

## Türkçe

VoxelHelm (eski adıyla MineServer Toolkit), Minecraft Java Edition sunucularını tek bir yerel çalışma alanından yönetmek için geliştirilmiş Windows x64 masaüstü uygulamasıdır. Canlı sunucu konsolu, gerçek CPU/RAM ve `spark` ölçümleri, çevrimdışı günlük doktoru, mod/eklenti analizi, SHA-256 doğrulamalı yedekleme, tür destekli `server.properties` editörü ve isteğe bağlı OpenSSH/Ollama araçlarını birleştirir.

- **Kurulum ve Yükseltme (`1.0.1 -> 1.0.2`):** `VoxelHelm-v1.0.2-Setup-x64.exe` veya `VoxelHelm-v1.0.2-Portable-x64.exe` paketini `SHA256SUMS.txt` ile doğrulayın. Windows paketleri şu anda **imzasızdır**. v1.0.1'den yükseltmede `~/.voxelhelm` verileri, sunucular, dünyalar ve yedekler korunur.
- **Doğrulama ve Sınırlar:** `server.properties` yazmaları CLI (`set`), API ve arayüzde ortak tür doğrulamasından geçer. Yedekler `.voxelhelm-manifest.json` SHA-256 bütünlük manifestiyle geçici hazırlama klasöründe oluşturulur ve geri yüklemeden önce doğrulanır; ancak SHA-256 manifest tek başına hem dosyaları hem manifesti değiştirebilen bir saldırgana karşı kriptografik kimlik doğrulaması sağlamaz. Harici sunucu süreçleri evrensel olarak algılanamadığından canlı yedeklerde açık uyarı verilir; eski manifestsiz yedekler için açık onay (`--allow-unverified`) gerekir.
- **Veri Geçişi:** Önceki `~/.mineserver-toolkit` zamanlama ve ayar geri alma kayıtları ilk açılışta bozulmadan `~/.voxelhelm` dizinine kopyalanır; mevcut kullanıcı dosyaları silinmez.
- **Belgeler:** [Kullanım Kılavuzu](docs/USAGE.md) · [Sorun Giderme](docs/TROUBLESHOOTING.md) · [Sürüm Notları](RELEASE_NOTES.md) · [Doğrulama Kaydı](RELEASE_READINESS.md) · [Güvenlik](SECURITY.md)
