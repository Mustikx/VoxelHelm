# GitHub Publication Draft — VoxelHelm 1.0.0

Tag: `v1.0.0`  
Release title: `VoxelHelm 1.0.0`

## English Release Notes

VoxelHelm 1.0.0 is the first public Windows x64 release of an offline-capable local Minecraft Java Edition server management application (formerly MineServer Toolkit).

### Highlights
- **Server Console & Lifecycle:** Start, stop, restart, send commands, view color-coded `INFO`/`WARN`/`ERROR` output, and monitor `Starting`/`Running`/`Stopping`/`Stopped`/`Crashed` states.
- **Live Telemetry & History Charts:** Inspect real-time CPU, Host RAM, and dedicated Managed Server RAM SVG history charts plus on-demand `spark` 1-minute TPS and median/p95 MSPT readings.
- **Typed `server.properties` Editor & Rollback:** Edit properties with type-aware controls, localized help in English/Turkish/Russian, automatic pre-edit backups, and verified rollback history under `~/.voxelhelm` (auto-migrating `~/.mineserver-toolkit`).
- **Doctor, Mods & Compatibility:** Analyze logs offline with secret redaction, inspect Fabric/Forge/NeoForge/Quilt/Paper/Bukkit metadata and nested JARs, and query Modrinth on demand.
- **SHA-256 Verified Backups & OpenSSH / Local Ollama:** Run exclusive verified backups, scheduled snapshots, host-key-pinned SFTP/systemd actions, and session-opted local Ollama (`127.0.0.1:11434`) troubleshooting.

### Artifacts
- `VoxelHelm Setup 1.0.0.exe` — Windows x64 installer (unsigned).
- `VoxelHelm 1.0.0.exe` — Windows x64 portable executable (unsigned).
- `VoxelHelm-1.0.0-Source.zip` — Source archive excluding dependencies and private verification artifacts.
- `SHA256SUMS.txt` — SHA-256 verification digests.

Compare downloaded binaries against `SHA256SUMS.txt`. Executables are unsigned. MIT-licensed; not an official Minecraft product and not affiliated with Mojang or Microsoft.

---

## Türkçe Sürüm Notları

VoxelHelm 1.0.0 (eski adıyla MineServer Toolkit), Minecraft Java Edition sunucuları için geliştirilmiş Windows x64 yerel masaüstü yönetim uygulamasıdır.

### Öne Çıkanlar
- **Canlı Konsol ve Yaşam Döngüsü:** `INFO`/`WARN`/`ERROR` ayrımı, komut geçmişi ve `Başlatılıyor`/`Çalışıyor`/`Durduruluyor`/`Durdu`/`Çöktü` durum takibi.
- **Gerçek Ölçümlü Grafikler & `spark`:** Zaman/ölçek eksenli CPU, Sistem RAM ve Sunucu RAM geçmiş grafikleri; çalışan yönetilen sunucuda `spark` TPS/MSPT ölçümü.
- **Tür Destekli Yapılandırma Editörü:** Yerelleştirilmiş ayar açıklamaları, yedekli kayıt ve `~/.voxelhelm` altında geri alma geçmişi (`~/.mineserver-toolkit` otomatik geçişiyle).
- **Sunucu Doktoru, Modlar, SHA-256 Yedekleme & OpenSSH / Yerel Ollama.**
- Windows paketleri **imzasızdır**; kullanım öncesi `SHA256SUMS.txt` ile doğrulama yapın.
