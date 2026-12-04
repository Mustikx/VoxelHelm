# MineServer Toolkit

[![Downloads](https://img.shields.io/github/downloads/Mustikx/MineServer-Toolkit/total)](https://github.com/Mustikx/MineServer-Toolkit/releases)
[![Release](https://img.shields.io/github/v/release/Mustikx/MineServer-Toolkit)](https://github.com/Mustikx/MineServer-Toolkit/releases)
[![MIT](https://img.shields.io/github/license/Mustikx/MineServer-Toolkit)](LICENSE)
[![CI](https://github.com/Mustikx/MineServer-Toolkit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Mustikx/MineServer-Toolkit/actions/workflows/ci.yml)

[English](#getting-started) · [Türkçe](#türkçe)

MineServer Toolkit is a Windows desktop app for managing Minecraft Java Edition servers. It brings the server console, verified backups, log diagnostics, compatibility checks and spark measurements into one workspace. The interface is available in English, Turkish and Russian.

![MineServer Toolkit measuring TPS and MSPT from a Paper server](docs/screenshots/performance.png)

## Getting started

For Windows x64, download the installer or portable EXE from [GitHub Releases](https://github.com/Mustikx/MineServer-Toolkit/releases). Compare the SHA-256 hash with the release checksum file. The executables are unsigned.

A compatible Java installation and a trusted server JAR are required to start Minecraft. To run Toolkit from source, install Node.js 24 or later and run `npm ci` followed by `npm run desktop`. See the [usage guide](docs/USAGE.md) for server setup, backup, remote access and local AI instructions.

The Doctor analyzes `logs/latest.log` or a chosen report. Modrinth actions contact Modrinth only when requested. Search results are based on project metadata and are not proof of compatibility.

[Diagnostics screenshot](docs/screenshots/diagnostics.png) · [Release notes](RELEASE_NOTES.md) · [Verification and limitations](RELEASE_READINESS.md)

## Performance and repair

Use **Measure with spark** in Performance while a managed server with spark is running. Toolkit displays the one-minute TPS and the median and 95th percentile MSPT from spark. Review a conservative distance change with a fresh sample. The Doctor also checks existing view and simulation distance values for malformed or out-of-range settings. Applying either change requires approval and a stopped managed server.

## Backups and configuration

Stop **all** server processes before copying a world. Enable a schedule only for a server started exclusively by Toolkit. The scheduler runs while Toolkit is open with the server selected, and defers a due copy while the managed process is running. Automatic copies are moved to a unique destination after SHA-256 verification. Interrupted copies can remain in a staging directory. Protect copies because they may contain credentials and player data.

Configuration keeps a per-server change history. To roll back an edit, refresh the history and confirm an eligible entry while the server is stopped. Toolkit verifies the recorded backup and current file before replacing it. History recorded by Toolkit lives under `~/.mineserver-toolkit` alongside automatic schedules.

## Remote servers and optional AI

Remote Servers uses OpenSSH Client with public-key authentication. Verify the host key independently and provide a trusted `known_hosts` entry before connecting. The panel supports SFTP listing, downloading to a new local file, uploading to a new remote subfolder, and managing an authorized Linux systemd service.

To request advice in the Doctor, enable the assistant for the session and enter the name of an installed local Ollama model. The assistant receives the text you submit after best-effort masking. Supported requests go to Ollama on `127.0.0.1:11434` and recognized remote models are rejected. Review advice before acting.

## Known limitations

The local API uses a loopback session token. Other applications under the same user account can access that user's files. Toolkit detects only the server process it starts. Concurrent changes made by external programs can race filesystem checks. The Fabric report evaluates declared ranges and observed providers. The loader can choose different candidates or use overrides. Forge, NeoForge and Quilt checks are partial. Server logs and messages from Java, the OS and remote services remain in their original language. See RELEASE_READINESS.md for outstanding validation.

## Development

Run `npm ci`, `npm test`, and `npm run desktop` with Node.js 24 or later. The CLI accepts `--lang en`, `--lang tr` and `--lang ru` before the command. Windows packaging uses `npm run dist` after the release checks pass. See DESIGN.md and DEVELOPMENT_STATUS.md. Contributions are welcome under MIT. Disclose substantial AI-assisted contributions. Report security issues privately to the maintainers through the repository host.

Minecraft is a trademark of Mojang. This project is independent and is not affiliated with Mojang or Microsoft.
## Türkçe

MineServer Toolkit, Minecraft Java Edition sunucularını yönetmek için Windows x64 masaüstü uygulamasıdır. Canlı konsolu, log tanılamayı, SHA-256 ile doğrulanan yedekleri ve yapılandırma geçmişini tek pencerede toplar. Yönetilen bir sunucuda spark kuruluysa TPS ve MSPT ölçümlerini gösterir. Mod uyumluluğu denetimleri metadata üzerinden çalışır. Uzak dosya işlemleri OpenSSH SFTP kullanır.

### Kurulum

1. [GitHub Releases](https://github.com/Mustikx/MineServer-Toolkit/releases) sayfasından kurulum paketini veya taşınabilir EXE'yi indir.
2. Dosyanın SHA-256 özetini sürümdeki SHA256SUMS.txt ile karşılaştır. Windows paketleri imzasızdır.
3. Sunucu sürümüne uygun Java'yı kur, güvendiğin sunucu JAR'ını sunucu klasörüne koy ve Toolkit'te klasörü aç.
4. Konsol üzerinden sunucuyu başlat. Dünya dosyalarını yedeklemeden önce dünyayı kullanan tüm sunucu süreçlerini durdur.

[Tanılama ekranı](docs/screenshots/diagnostics.png) · [Kullanım kılavuzu](docs/USAGE.md) · [Değişiklik günlüğü](CHANGELOG.md) · [Katkı rehberi](CONTRIBUTING.md) · [Güvenlik](SECURITY.md)
