# GitHub Publication Draft — VoxelHelm 1.0.1

Tag: `v1.0.1`  
Release title: `VoxelHelm 1.0.1`

## English Release Notes

VoxelHelm 1.0.1 is a security hardening, CodeQL remediation, and cross-platform CI maintenance release for Windows x64 (preserving all VoxelHelm 1.0.0 capabilities).

### Highlights
- **CodeQL Remediation (`0` Open Alerts):** Eliminated ReDoS backtracking (`js/redos`) in `src/doctor.js` secret redaction patterns and fixed incomplete sanitization (`js/incomplete-sanitization`) in `src/spark.js`.
- **Defense-in-Depth Hardening:** Added strict plain-object payload validation on `POST /api`, global `web-contents-created` navigation/popup lockdown and `win.isDestroyed()` guards in Electron, string-type guards in Modrinth compatibility checks, `lstat` symlink checks in `inspectServer(dir)`, and pre-execution `realpath` + `.cmd`/`.bat` shim rejection in `resolveJava()`.
- **Least-Privilege CI & Cross-Platform Verification:** Enforced `permissions: {}` defaults in GitHub Actions CI & CodeQL (`codeql-action@v4`), verified across `ubuntu-latest`, `windows-latest`, and `macos-latest` on Node.js `24` and `26`, plus live Vanilla 26.3, Fabric 26.3 / `0.20.1`, and Paper 26.3 + Spark runtime validation.
- **Core Capabilities Preserved:** Live console lifecycle, real CPU/RAM & `spark` telemetry, offline Doctor + log redaction, mod/plugin compatibility inspection, SHA-256 verified backups & schedules, typed `server.properties` editor with rollback, OpenSSH SFTP/systemd, and optional local Ollama (`127.0.0.1:11434`).

### Artifacts
- `VoxelHelm Setup 1.0.1.exe` (`122,833,343` bytes, **unsigned**) — Windows x64 installer. SHA-256: `a769bfbeab6cd64dbe2f3e8c9d96853c9dfccac05ce38b8023cfcdd3cc0f78d3`.
- `VoxelHelm 1.0.1.exe` (`376,663,406` bytes, **unsigned**) — Windows x64 portable executable. SHA-256: `7e55e5d02fd23a20b79fed00e82eb536d03880f684b1b4110cee089bb973efea`.
- `VoxelHelm-1.0.1-Source.zip` — Clean source archive excluding dependencies, `.git`, `.verification`, `dist`, and `runtime` (see `SHA256SUMS.txt` for digest).
- `SHA256SUMS.txt` — SHA-256 verification digests for all artifacts.

Compare downloaded binaries against `SHA256SUMS.txt`. Executables are unsigned. MIT-licensed; not an official Minecraft product and not affiliated with Mojang or Microsoft.

---

## Türkçe Sürüm Notları

VoxelHelm 1.0.1, Windows x64 için güvenlik sertleştirmesi, CodeQL düzeltmeleri ve çoklu platform CI iyileştirmeleri içeren bakım sürümüdür (tüm VoxelHelm 1.0.0 özellikleri korunmuştur).

### Öne Çıkanlar
- **CodeQL Düzeltmeleri (`0` Açık Uyarı):** `src/doctor.js` gizli veri maskeleme desenlerindeki ReDoS (`js/redos`) riski ve `src/spark.js` eksik temizleme (`js/incomplete-sanitization`) kök nedeninden çözüldü.
- **Derinlemesine Güvenlik Sertleştirmesi:** `POST /api` düz nesne doğrulaması, Electron `web-contents-created` koruması, Modrinth tür denetimi, `inspectServer(dir)` `lstat` sembolik bağlantı reddi ve `resolveJava()` çalıştırma öncesi `.cmd`/`.bat` engellemesi eklendi.
- **En Az Ayrıcalıklı CI & Canlı Doğrulama:** GitHub Actions CI ve CodeQL (`v4`) iş akışları Ubuntu, Windows ve macOS üzerinde Node.js `24` ve `26` ile doğrulandı; Vanilla 26.3, Fabric 26.3 ve Paper 26.3 + Spark canlı sunucu testleri geçti.
- Windows paketleri **imzasızdır**; kullanım öncesi `SHA256SUMS.txt` ile doğrulama yapın.
