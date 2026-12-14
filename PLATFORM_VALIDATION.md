# VoxelHelm Platform & Packaging Validation Report

**Tarih:** 2026-12-14  
**Dal:** `dev/v1.1.0-marathon`  
**Ana Test Makinesi:** Windows 11/10 x64 (`i5-1135G7`, 4 çekirdek / 8 mantıksal iş parçacığı, `11.74 GiB` RAM, Node.js `v24+`, Microsoft OpenJDK `21.0.13.103-hotspot`).

---

## 1. Platform Doğrulama Matrisi (Kesin Ortam Ayrımı)

> **Dürüstlük İlkesi:** Yalnızca gerçek Windows x64 ortamında çalışan testler "Tam Doğrulandı" olarak raporlanmıştır. Taklit edilmiş testler gerçek Linux veya ARM64 donanım doğrulaması olarak sunulmaz.

| Hedef Platform | Mimari | Yerel Çalıştırma / CI Hazırlığı | Paket Üretimi (Bu Host) | Gerçek Cihaz Doğrulama Durumu |
|---|---|---|---|---|
| **Windows 10/11** | `x64` | Tam (`npm run test:ci`, E2E Chrome, JDK 21) | `Setup-x64.exe`, `Portable-x64.exe` | **TAM DOĞRULANDI** (`PE 0x8664`, sessiz NSIS kurulum/kaldırma, smoke run, Vanilla 1.21.4 gerçek açılış) |
| **Windows 11 ARM64** | `arm64` | Tam + `.github/workflows/ci.yml` | `Setup-arm64.exe`, `Portable-arm64.exe` | **Kısmi (Çapraz Paket):** PE `0xaa64` ve SHA-256 doğrulandı; x64 hostta ARM64 çalıştırma yapılamaz |
| **Ubuntu / Debian** | `x64` & `arm64` | `--headless`, systemd, Dockerfile, `.deb` CI işi | `Linux-x64.tar.gz`, `Linux-arm64.tar.gz` (`.deb` için Linux `fpm` gerekir) | **ORTAM ENGELİ (Bu hostta WSL2 dağıtımı / Docker yok):** ELF başlıkları (`e_machine=62`/`183`), `systemd` birim şeması ve POSIX/tar çıkarıcı birim testleri geçti; canlı Linux çekirdeğinde koşturulmadı |
| **Fedora / RHEL** | `x64` & `arm64` | `package.json` `.rpm` hedefi + `.github/workflows/ci.yml` | Linux CI çalıştırıcısında | **ORTAM ENGELİ (Bu hostta Linux/rpmbuild yok):** Canlı Fedora testi yok |
| **Linux AppImage** | `x64` & `arm64` | `package.json` `AppImage` hedefi + `.github/workflows/ci.yml` | Linux CI çalıştırıcısında | **ORTAM ENGELİ:** GitHub Actions `ubuntu-latest` / `ubuntu-24.04-arm` koşusu bekliyor |
| **macOS** | `x64` / `arm64` | `osascript` seçici, Temurin `Contents/Home`, CI matrisi | macOS runner gerektirir | **ORTAM ENGELİ:** Yerel macOS donanımı yok |

---

## 2. Doğrulanan Paket Envanteri (`dist/` & `dist/SHA256SUMS.txt`)

Tüm yerel paketler `v1.1.0` temel derlemesinde üretilmiş ve SHA-256 ile doğrulanmıştır (tümü **imzasız** — `NotSigned`):

| Dosya | Boyut (Byte) | Mimari / Başlık |
|---|---|---|
| `VoxelHelm-v1.1.0-Setup-x64.exe` | `122,965,945` | Windows PE `0x8664` (`NotSigned`) |
| `VoxelHelm-v1.1.0-Portable-x64.exe` | `377,494,676` | Windows Portable x64 (`NotSigned`) |
| `VoxelHelm-v1.1.0-Setup-arm64.exe` | `116,950,713` | Windows PE `0xaa64` (`NotSigned`) |
| `VoxelHelm-v1.1.0-Portable-arm64.exe` | `376,105,251` | Windows Portable ARM64 (`NotSigned`) |
| `VoxelHelm-v1.1.0-Linux-x64.tar.gz` | `127,041,449` | Linux ELF `e_machine=62` (x86-64) |
| `VoxelHelm-v1.1.0-Linux-arm64.tar.gz` | `127,002,943` | Linux ELF `e_machine=183` (AArch64) |

---

## 3. Linux Headless, systemd & Docker Doğrulaması (Yerel + Şema)

- **Headless Loopback & Token Güvenliği:** Windows x64'te `node src/desktop.js --headless --data-dir <dir>` gerçek HTTP sunucusu (`127.0.0.1`), `headless-url.txt` (`0600`), `/healthz`, `/metrics` ve 10.000 isteklik dayanıklılık testi ile canlı doğrulandı.
- **`deploy/systemd/voxelhelm.service`:** `User=voxelhelm`, `Group=voxelhelm`, `NoNewPrivileges=yes`, `PrivateTmp=yes`, `ProtectSystem=strict`, `ProtectHome=read-only` otomatik testlerle doğrulanıyor (`test/v120-platform-backup-edge.test.js`).
- **`Dockerfile` & `docker-compose.yml`:** `node:24-bookworm-slim`, `openjdk-21-jre-headless`, unprivileged `USER voxelhelm`, `127.0.0.1:48721:48721` loopback portu ve `no-new-privileges:true` otomatik testlerle doğrulanıyor.
- **Unicode Dosya Yolları:** Türkçe (`Sunucu_ğşüöçİ`), Kiril (`Сервер_тест`), Japonca (`テスト_サーバー`) ve boşluklu klasör adlarında yedekleme, SHA-256 doğrulama, geri yükleme ve Smart Doctor taraması başarıyla geçti.
