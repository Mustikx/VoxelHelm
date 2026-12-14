# VoxelHelm 1.1.0 Autonomous Development Report

**Tarih:** 2026-12-14
**Çalışma Dalı:** `dev/v1.1.0` (Yedek başlangıç dalı: `backup/v1.0.2-start`, temel entegrasyon: `dev/v2-integration`)
**Durum Özeti:** Windows x64 için güçlü deterministik/canlı/paket doğrulaması tamamlandı (`502` deterministik + `10` canlı kontrol, `0` hata); Linux/ARM64 çalışma zamanı, headless altyapı, çapraz platform `tar.gz` paketleri ve GitHub Actions `deb`/`rpm`/`AppImage`/`arm64` işleri tamamlandı. Gerçek Linux veya ARM64 cihaz ortamı bu bilgisayarda kurulu olmadığı için (WSL2 dağıtımı yok, Docker/Podman yok), **genel çok-platform sürüm `1.1.0 Release Candidate (Windows x64 Doğrulanmış / Linux-ARM64 CI Onayı Bekliyor)`** olarak hazırlanmıştır.

---

## 1. Eklenen Özellikler

### Linux, ARM64 ve Headless Sunucu Yönetimi (P0)
- **Yapılandırılabilir Veri Dizini ve Runtime Argümanları (`src/state-root.js`):** `--data-dir`, `VOXELHELM_DATA_DIR`, `--headless`, `--port` / `VOXELHELM_PORT` ve `--print-token` desteği eklendi. Birincil dinleyici `127.0.0.1` dışında bağlanmayı reddeder (`--host=0.0.0.0` engellenir).
- **Headless Web Paneli & Gözlemlenebilirlik (`src/desktop.js`):**
  - Electron olmadan doğrudan tarayıcı tabanlı daemon (`node src/desktop.js --headless`, `npm run headless`, `voxelhelm headless`).
  - `--headless` oturum URL'si `0600` izinli `<stateRoot>/headless-url.txt` dosyasına yazılır (sistem günlüklerine token sızıntısı önlenir).
  - Yerel loopback **`GET /healthz`** (sürüm, platform, mimari, `uptimeSec`, seçili sunucu ve durum bilgisi) ve **`GET /metrics`** (OpenMetrics/Prometheus exposition metrikleri) uç noktaları eklendi.
  - **`desktop-state.json` Durum Kurtarma:** Servis veya ana makine yeniden başladığında son seçilen geçerli sunucu, kayıtlı sunucu grupları, son JAR ve otomatik yeniden başlatma politikası güvenli (`lstat` symlink kontrolü + `0600` atomik yazım) biçimde geri yüklenir.
- **Terminal CLI Genişletmesi (`src/cli.js`):** `doctor`, `java-list`, `java-install`, `create`, `health-check` (yalnızca loopback HTTP) ve `headless` komutları E2E olarak eklendi (`--data-dir` destekli).
- **Dağıtım Şablonları:**
  - Hardened systemd servisi: `deploy/systemd/voxelhelm.service` (`User=voxelhelm`, `NoNewPrivileges=yes`, `ProtectSystem=strict`, `PrivateTmp=yes`, `VOXELHELM_DATA_DIR=/var/lib/voxelhelm`).
  - Çok-mimarili `Dockerfile` (kök olmayan `voxelhelm` kullanıcısı, `openjdk-21-jre-headless`, `HEALTHCHECK`) + `docker-compose.yml` (`127.0.0.1:48721:48721`, `no-new-privileges:true`, bellek/CPU sınırları) + `.dockerignore`.
  - Kapsamlı kurulum rehberi: `docs/LINUX_HEADLESS.md`.
- **Linux/ARM64 Java ve Masaüstü Seçici (`src/java-manager.js`, `src/desktop.js`):**
  - Genişletilmiş Linux JVM keşfi (`/usr/lib/jvm`, `/usr/lib64/jvm`, `/usr/java`, `/opt/java`, `/opt/jdk`, `$HOME/.sdkman/candidates/java`).
  - `adoptiumPlatform()` (`linux/arm64` -> `linux/aarch64`) ve pure-Node **`extractTarGzSafely()`** ile `.tar.gz`/`.tgz` Java JRE indirme/çıkarma desteği (macOS `Contents/Home` dahil).
  - Linux `zenity`/`kdialog` ve macOS `osascript` yerel dosya/klasör seçici desteği.

### Sunucu Yönetimi, Güvenlik ve UX İyileştirmeleri (P1–P3)
- **Çoklu Sunucu Kaydı & Gruplar (`src/server-registry.js`, `src/ui/v2-views.js`):** Kayıtlı sunucu listesi, grup atama/filtreleme (`production`, `staging`, özel gruplar), tek tıkla sunucu geçişi ve kaldırma.
- **Çökme Algılama & Otomatik Yeniden Başlatma (`src/desktop.js`, `src/server-registry.js`):** Kayar zaman pencereli `autoRestart` politikası (`enabled`, `maxRestarts`, `windowMs`, `cooldownMs`) ile crash-loop koruması; kasıtlı `stop` ve `corrupt-jar` durumlarında sonsuz döngüye girmez.
- **Sürüm Geçişi Öncesi Uyumluluk Analizi (`src/content-manager.js` `analyzeMigrationCompatibility`, `src/experience-api.js`):** `server-migrate` öncesi yüklü Modrinth/CurseForge/manuel JAR'ları hedef loader/MC sürümüne göre tarar ve uyumsuzları raporlar; manuel JAR'ları sahte "uyumlu" diye işaretlemez (`unverified`).
- **Arka Plan Metrik Geçmişi (`metrics-history`):** CPU, RAM, sunucu proses RSS, Spark TPS ve MSPT örneklerini 120 kayda kadar tutar; geliştirici araçlarından JSON olarak dışa aktarılabilir.
- **İlk Kurulum Sihirbazı, Klavye & Küçük Ekran Desteği (`src/ui/v2-views.js`, `src/ui/app.js`, `src/ui/style.css`):** Boş durumda kapatılabilir Hızlı Kurulum Sihirbazı, sidebar ok tuşlarıyla (`ArrowUp`/`ArrowDown`) klavye gezinimi, `@media (max-width: 560px)` mobil responsive iyileştirmesi.
- **Sürüm ve Dil Eşitliği:** `1.1.0` sürümüne yükseltildi (`package.json`, `package-lock.json`, `src/ui/index.html`, tüm `User-Agent: VoxelHelm/1.1.0` başlıkları); EN/TR/RU sözlükleri **551 eşit anahtar** ile güncellendi; **66 Experience** + **92 Desktop** aksiyonunun tamamı doğrulandı.

---

## 2. Düzeltilen Hatalar

1. **Daemon Yeniden Başlatmada Seçili Sunucu Yarış Durumu (`src/desktop.js`):** `apiImpl()` yalnızca `migrationReady`'yi beklediği için hızlı ilk `/api` (`status`) çağrıları `registryReady` tamamlanmadan önce `selected: null` dönebiliyordu → `await Promise.all([migrationReady, registryReady])` ile düzeltildi.
2. **SIGTERM Üzerinde Keep-Alive Takılması (`src/desktop.js`):** Headless modda açık HTTP keep-alive soketleri `SIGTERM` sırasında `server.close()` kapanışını geciktiriyordu → `remoteServer?.closeAllConnections?.()` ve `server.closeAllConnections?.()` eklendi.
3. **Spark MSPT Alan Adı Uyuşmazlığı (`src/desktop.js`):** `spark.js` `medianMspt1m` döndürürken `desktop.js` `msptMed10s` bekliyordu → `medianMspt1m` öncelikli okuma ile düzeltildi (`metricsHistory` ve `/metrics`).
4. **CLI `doctor` Komutu Çökmesi (`src/cli.js`):** `inspectServer` nesnesinde olmayan `.path` alanı kullanılıyordu (`undefined` hatası) → `path.resolve(a[0])` ile düzeltildi.
5. **Chrome Katı CSP (`style-src 'self'`) İhlalleri ve `/favicon.ico` 403 (`src/ui/v2-views.js`, `src/ui/index.html`, `src/ui/style.css`, `src/desktop.js`):** Gerçek Chrome E2E sırasında yakalanan 7 satır içi `style=""` CSP hatası CSS sınıflarına taşındı (`.v2-code-area`, `.pre-wrap`); loopback `/favicon.ico` yanıtı `icon.png` ile bağlandı; tarayıcı hata sayısı `0`a indirildi.
6. **Linux `.deb` / `.rpm` FPM Paketleme Eksik Metadata (`package.json`):** `electron-builder` FPM hedefinin zorunlu tuttuğu `homepage` ve `author` alanları eklendi.
7. **Test Kararlılığı & Zaman Aşımları:** `test/v102-release-audit.test.js` izolasyon poll bütçesi (`60 -> 240`), `server.closeAllConnections?.()` ve Windows paralel yük altında `csc.exe` derleyici zaman aşımları (`15s -> 60s`) düzeltildi.
8. **Yüksek Hacimli Log Performans Darboğazı (`src/doctor.js`):** `21 MB` loglarda `for (const char of text)` karakter birleştirme döngüsü ~3.1x hızlandırılmış `indexOf('\n')` dilimleme ile değiştirildi.

---

## 3. Platform Uyumluluk Matrisi

| Platform / Hedef | Mimari | Kod & CI Yapılandırması | Paket Üretimi (Bu Host) | Gerçek Cihaz / Çalışma Doğrulaması |
|---|---|---|---|---|
| **Windows 10/11** | `x64` | Tam | `Setup-x64.exe`, `Portable-x64.exe` üretildi | **TAM DOĞRULANDI** (PE `0x8664`, `VoxelHelm.exe` smoke başlatma, NSIS sessiz kurulum/kaldırma, `502` test + `10` canlı test) |
| **Windows** | `arm64` | Tam | `Setup-arm64.exe`, `Portable-arm64.exe` üretildi | Kısmi: PE `0xaa64` ve paket bütünlüğü doğrulandı; **yerel x64 CPU üzerinde ARM64 binary çalıştırılamaz** |
| **Linux (`tar.gz`)** | `x64` & `arm64` | Tam + Headless/systemd/Docker | `Linux-x64.tar.gz`, `Linux-arm64.tar.gz` üretildi | ELF `e_machine=62` (x64) & `e_machine=183` (AArch64) doğrulandı; **canlı Linux çekirdeği üzerinde çalıştırılmadı** |
| **Linux (Ubuntu/Debian `.deb`)** | `x64` & `arm64` | `package.json` + `.github/workflows/ci.yml` | Windows'ta üretilemedi (`spawn fpm ENOENT`) | **Gerçek Linux ortamı yok** — GitHub `ubuntu-latest` / `ubuntu-24.04-arm` CI işinde üretilip test edilmelidir |
| **Linux (Fedora `.rpm` / `AppImage`)** | `x64` & `arm64` | `package.json` + `.github/workflows/ci.yml` | Windows'ta üretilemedi (Linux araçları gerekli) | **Gerçek Linux ortamı yok** — GitHub `ubuntu-latest` / `ubuntu-24.04-arm` CI işinde üretilip test edilmelidir |
| **macOS** | `x64` / `arm64` | `osascript` seçici + Temurin `.tar.gz` `Contents/Home` + CI matrisi | Üretilmedi (macOS host yok) | Yalnızca CI yapılandırması ve platform yol haritalaması doğrulandı |

---

## 4. Gerçek Linux Test Sonuçları ve Ortam Sınırı

- **Ortam Denetimi:** Bu Windows x64 ana makinesinde WSL2 kurulu olsa da **hiçbir Linux dağıtımı yüklü değildir** (`wsl --status`: *"Linux için Windows Alt Sistemi yüklü dağıtımı yok"*), **Docker** ve **Podman** yüklü değildir, kullanılabilir boş disk alanı yaklaşık `1.6 GB - 3.5 GB` aralığındadır ve kullanıcı izni olmadan sistem geneli kurulum yapılmamıştır.
- **Dürüst Raporlama:** Dolayısıyla gerçek bir Linux çekirdeği veya ARM64 işlemci üzerinde Java çalıştırma / AppImage / `.deb` / `.rpm` kurulum testi **yerel olarak çalıştırılmadı**.
- Linux x64/ARM64 için çapraz üretilen `tar.gz` paketleri içindeki `voxelhelm` ELF çalıştırılabilir dosyalarının mimari başlıkları (`x64`: ELF `e_machine=62`, `arm64`: ELF `e_machine=183`), `extractTarGzSafely()` USTAR/PAX/GNU LongName parser'ı, Unicode dosya yolları, `systemd` birim dosyası, `Dockerfile`/`docker-compose.yml` şemaları ve `ci.yml` `ubuntu-24.04-arm` + `ubuntu-latest` iş tanımları birim ve entegrasyon testleriyle doğrulandı.

---

## 5. Paket Dosyaları, Boyutlar, İmzalar ve SHA-256

> **Kod İmzalama Durumu:** SignPath onay süreci beklediği için burada üretilen paketlerin **tümü imzasızdır** (`Authenticode: NotSigned`).

| Paket Dosyası | Mimari / Doğrulama | Boyut (Byte) | SHA-256 Sağlama Toplamı (`dist/SHA256SUMS.txt`) | Durum |
|---|---|---|---|---|
| `VoxelHelm-v1.1.0-Setup-x64.exe` | Windows x64 (PE `0x8664`, `vi_ver=1.1.0`, `NotSigned`) | `122,965,945` | `d843049d91922826217db13c04e4a5c8e86e57a303e35e82496c557865450aba` | Kurulum + Kaldırma + Smoke **PASS** |
| `VoxelHelm-v1.1.0-Portable-x64.exe` | Windows x64 (`vi_ver=1.1.0`, `NotSigned`) | `377,494,676` | `4267ad2a54493f0bcdefd0505cfc663eddc134a42cd256b140f0a1a07b3dadbd` | ASAR + Smoke **PASS** |
| `VoxelHelm-v1.1.0-Setup-arm64.exe` | Windows ARM64 (PE `0xaa64`, `vi_ver=1.1.0`, `NotSigned`) | `116,950,713` | `13c3120192c3892acb499d2233c08e3fe5bf13c07a8d0db5fe3858e25445d082` | Build + PE/SHA-256 **PASS** (cihaz testi yok) |
| `VoxelHelm-v1.1.0-Portable-arm64.exe` | Windows ARM64 (`vi_ver=1.1.0`, `NotSigned`) | `376,105,251` | `b23dced03561a5feed57ddbfe89d5b41439888bb12207dad4addf0be2d6059b1` | Build + SHA-256 **PASS** (cihaz testi yok) |
| `VoxelHelm-v1.1.0-Linux-x64.tar.gz` | Linux x64 (ELF `e_machine=62`) | `127,041,449` | `89eca22d45d4a7242a77f6bc6def17c3fe31ef3786b0ee2d9d32e86b4f34734e` | Build + ELF header/SHA-256 **PASS** |
| `VoxelHelm-v1.1.0-Linux-arm64.tar.gz` | Linux ARM64 (ELF `e_machine=183`) | `127,002,943` | `73e5f2cc9ff42b5f99e44f7746dda7862eaf964c71ee74f8e8667053f8dd0ea4` | Build + ELF header/SHA-256 **PASS** |
| npm kaynak tar arşivi | `npm pack --dry-run` (`241` dosya) | `1.7 MB` (`4.7 MB` açık) | `shasum: 53db375eae8a30e47f84bfe9a0df9a2f37e38a7b` | **PASS** |

---

## 6. Test ve Doğrulama Sonuçları (`50` Statik + `502` Deterministik + `10` Canlı)

| Kontrol Paketi | Kapsam | Geçen / Toplam | Hata | Atlanan & Nedeni |
|---|---|---|---|---|
| **50 Sıralı Statik Kontrol** | `node --check`, `git diff --check`, 551 anahtar TR/EN/RU eşitliği, sıfır eski `1.0.2` metni, `static-audit-1/2`, `v101-workflow-parity`, `v2-security-e2e`, `tar-zip-adversarial-v110`, `linux-arm64-support`, `headless-security-v110`, `v110-comprehensive-matrix`, `npm audit --omit=dev`, `npm pack --dry-run` | **50/50 grup (99/99 test)** | **0** | 0 |
| **Deterministik Tam Paket (`npm run test:ci`, `VOXELHELM_TEST_CONCURRENCY=2`)** | Tüm `test/*.test.js` (canlılar hariç) | **498 / 502** | **0** | **4 atlanan** (Windows'ta yönetici/geliştirici izni olmadan symlink oluşturamama ve Java 8 `jjs` Nashorn bulunmaması — gerçek test atlama koşulları) |
| **Canlı Test 1–5 (`npm run test:live`)** | `lab-live-modrinth`, `live-audit` (Modrinth+PaperMC+Mojang+Chrome TR/EN/RU), `v2-live-integration` (Modrinth E2E + Java sleep/wake proxy) | **5 / 5** | **0** | 0 |
| **Canlı Test 6** | PaperMC Fill v3 API + gerçek Chrome TR/EN/RU + uzaktan dinleyici (`v2-review3-remediation`) | **2 / 2** | **0** | 0 |
| **Canlı Test 7** | Gerçek Chrome Remote Web Dashboard LAN/TLS/RBAC (`v102-release-audit` Req 3 & 6) | **1 / 1** | **0** | 0 |
| **Canlı Test 8** | Gerçek Chrome `390x844` mobil görünümde Setup Sihirbazı + Sunucu Grupları + Auto-Restart + Metrik Geçmişi (`v110-features-e2e`, 0 CSP/konsol hatası) | **1 / 1** | **0** | 0 |
| **Canlı Test 9 & 10** | Gerçek CLI `modrinth lithium` araması (`10` sonuç) + Mojang'dan Vanilla `1.21.4` indirme/SHA-1 doğrulama + JDK 21 üzerinde gerçek `server.jar` başlatma (`Done!`) ve temiz `stop` (`exit=0`) | **2 / 2** | **0** | 0 |

---

## 7. Güvenlik Denetimi Bulguları

- **Üretim Bağımlılıkları (`npm audit --omit=dev`):** **`0 vulnerabilities`**.
- **TAR/GZIP Çıkarıcısı (`extractTarGzSafely`):** USTAR başlık checksum doğrulaması, base-256 boyut taşması kontrolü, sıkıştırılmış/açılmış boyut üst sınırı (`ERR_BUFFER_TOO_LARGE` yakalaması ile tar/gzip bombası engeli), PAX & GNU LongName sınırları, symlink/hardlink/cihaz/FIFO (`1,2,3,4,6,K`) reddi, büyük/küçük harf dahil dosya-klasör çakışması engellemesi ve PAX/rawSize kota atlatma kapatması eklendi; 20+ negatif test ile doğrulandı.
- **Brute-Force Koruması:** `desktop.js` `/api` oturum token denemelerinde IP/kaynak bazlı sliding-window sınırlayıcı eklendi (60s içinde 10 başarısız deneme → `HTTP 429 Too Many Requests`, bellek taşmasına karşı üst sınırlı harita).
- **Katı CSP ve Token Gizliliği:** `--headless` modunda sahip tokenı sistem loglarına basılmaz (`0600` `headless-url.txt`); UI sıfır `style="..."` ve sıfır `innerHTML` kullanır.
- **Kapsam Dışı Kalan Bilinen Risk Sınırları (Dokümante):** Yalnızca geliştirme bağımlılığındaki (`electron-builder` -> `glob`) build-time uyarısı (`AppImage`/`asar` içine girmez); mod güvenlik taraması zararlı yazılım yokluğu garantisi vermez (yalnızca bilinen metadata/OSV/bütünlük kontrolleri yapar).

---

## 8. Performans Karşılaştırması (`scripts/benchmark-v110.mjs`, i5-1135G7 / 12 GB RAM)

| Ölçüm | Önce (1.0.2/Başlangıç) | Sonra (1.1.0 Optimizasyon) | Değişim |
|---|---|---|---|
| **Headless Daemon Açılış Süresi** | `264.4 ms` | `275.2 ms` | ~eşit (`±10 ms`) |
| **Boşta Daemon RAM (`appMemory` RSS)** | `65.74 MiB` | `65.43 MiB` | **`-0.31 MiB` (~65 MiB hafif ayak izi)** |
| **Boşta CPU Kullanımı** | `0%` | `0%` | `0%` |
| **`POST /api status` Yanıt Süresi (`p50` / `p95`)** | `1.53 ms` / `3.02 ms` | `1.41 ms` / `3.48 ms` | `< 3.5 ms` |
| **`GET /metrics` Yanıt Süresi** | `1.07 ms` | `1.22 ms` | `~1 ms` |
| **Büyük Sunucu Logu Tarama (`~21 MB`, `doctor.js`)** | `580 ms` (`doctor.test`: `552 ms`) | **`187 ms`** (`doctor.test`: **`164 ms`**) | **~3.1x–3.36x hızlandı** |
| **500 Mod Klasörü Tarama (`listInstalledContent`)** | `517.7 ms` | `641.2 ms` *(NTFS batch-16 testinde)* | Windows NTFS eşzamanlı `lstat` kuyruğunda önbellek farkı; batch `4` libuv threadpool ile uyumlu hale getirildi |
| **160 Dosya (~10 MiB) Doğrulanmış Yedekleme** | `750.7 ms` | **`550.3 ms`** | **~%27 hızlandı** |
| **50 Sunuculu Registry Yükleme/Kayıt** | `479.4 ms` | **`401.8 ms`** | **~%16 hızlandı** |

---

## 9. Rakip Analizi (26 Özellik Karşılaştırması & 6 İyileştirme)

Resmi dokümantasyon ve mimari incelemelerine dayalı karşılaştırma: **Pterodactyl (Panel+Wings)**, **Crafty Controller 4**, **CubeCoders AMP**, **MCSManager** ve **MineOS**.

| # | Özellik | VoxelHelm 1.1.0 | Pterodactyl | Crafty 4 | AMP | MCSManager | MineOS |
|---|---|---|---|---|---|---|---|
| 1 | Lisans & Açık Kaynak | **MIT (Ücretsiz)** | MIT | GPL-3.0 | Ticari (Ücretli) | Apache-2.0 | GPL-3.0 |
| 2 | Tek Süreçli Kurulum (Veritabanı/Redis yok) | **Evet** | Hayır (MySQL+Redis+Nginx) | Evet | Evet | Evet | Evet |
| 3 | Masaüstü GUI (Electron) + Headless Web Modu | **İkisi bir arada** | Yalnızca Web | Yalnızca Web | Yalnızca Web | Yalnızca Web | Yalnızca Web |
| 4 | Windows + Linux x64/ARM64 Desteği | **Evet** | Wings Linux ağırlıklı | Evet | Evet | Evet | Linux ağırlıklı |
| 5 | Başlangıç Boşta RAM Kullanımı | **~65 MiB (Headless)** | Yüksek (PHP+Go+DB) | Orta (Python) | Orta | Düşük (Node) | Düşük (Node) |
| 6 | Çoklu Sunucu Yönetimi | **Evet** | Evet | Evet | Evet | Evet | Evet |
| 7 | Sunucu Grupları / Etiketleme | **Evet (v1.1.0)** | Node/Nest | Kısmi | Evet | Evet | Hayır |
| 8 | Özelleştirilmiş MC Tek-Tık Sunucu Kurulumu | **10+ Tür + Rehberler** | Egg şablonları | Evet | Evet | Şablonla | Profille |
| 9 | Modrinth & CurseForge Birleşik İçerik Mağazası | **Dahili (SHA-512 + Bağımlılık)** | Kısıtlı/Yok | Yok | Sınırlı | Yok | Yok |
| 10 | Güncelleme Öncesi Mod Uyumluluk Analizi | **Evet (v1.1.0)** | Hayır | Hayır | Hayır | Hayır | Hayır |
| 11 | Hatalı Mod İkili Arama İzolasyonu (Lab) | **Evet (Eşsiz)** | Hayır | Hayır | Hayır | Hayır | Hayır |
| 12 | Konteyner Önyükleme Doğrulama (`@sha256:`) | **Evet** | Zorunlu Docker | Docker içi | Docker/Podman | Docker içi | Hayır |
| 13 | SHA-256 Bütünlük Manifestli Atomik Yedekleme | **Evet** | Tar/S3 | Tar/Zip | Zip/Artımlı | Zip | rdiff-backup |
| 14 | Yedek Saklama Politikası + Karantina | **Evet** | Adet sınırı | Adet sınırı | Evet | Temel | Manuel |
| 15 | Offline Log Doktoru & Gizli Bilgi Maskeleme | **Evet (`~21 MB/187ms`)** | Hayır | Hayır | Temel | Hayır | Hayır |
| 16 | Spark TPS & MSPT Telemetrisi + Geçmiş | **Evet (120 örnek + JSON)** | Yalnız CPU/RAM | CPU/RAM + OpenMetrics | TPS/CPU/RAM | CPU/RAM | CPU/RAM |
| 17 | Prometheus `/metrics` + `/healthz` | **Evet (v1.1.0)** | Üçüncü parti | Evet | Evet | Hayır | Hayır |
| 18 | Çökme Algılama & Crash-Loop Korumalı Auto-Restart | **Evet (v1.1.0)** | Evet | Evet | Evet | Evet | Kısmi |
| 19 | Boş Sunucu Uyku Modu & TCP Uyandırma Proxy'si | **Evet (Dahili)** | Hayır | Hayır | Sleep modülü | Hayır | Hayır |
| 20 | Otomasyon Kuralları & Zamanlanmış Görevler | **Evet** | Cron | Cron/Chained | Scheduler | Scheduler | Cron |
| 21 | Oyuncu Yönetimi (Whitelist/Ban/OP/NBT Envanter) | **Evet** | Oyuncu listesi | Temel | Evet | Hayır | Hayır |
| 22 | Dünya Bölge (`.mca`) Denetimi | **Evet** | Dosya bazlı | Dosya bazlı | Hayır | Dosya bazlı | Hayır |
| 23 | Discord Köprüsü | **Webhook + Komut Polling** | Eklentiyle | Webhooks | Discord eklentisi | Eklentiyle | Hayır |
| 24 | Kimlik Doğrulama & Brute-Force Koruması | **Token + RBAC + 429 Sınırı** | Argon2+2FA+Subuser | Argon2+TOTP+Passkey | ADS Auth+2FA | Token+RBAC | Linux PAM (`/etc/shadow`) |
| 25 | Uzaktan Erişim TLS Zorunluluğu | **Evet (`TLS_REQUIRED`)** | Ters proxy önerili | Yerleşik HTTPS | Reverse Proxy | Reverse Proxy | HTTPS |
| 26 | Dil Desteği (TR/EN/RU Eşitliği) | **Evet (551 anahtar)** | Topluluk paketleri | Çoklu dil | Çoklu dil | Çince/İngilizce ağırlıklı | İngilizce ağırlıklı |

**Rakip İncelemesinden VoxelHelm 1.1.0'a Eklenen 6 Somut İyileştirme:**
1. Crafty/AMP modelinden esinlenerek **Çoklu Sunucu Kaydı & İsimli Gruplar** + İlk Kurulum Sihirbazı.
2. Pterodactyl/Crafty/AMP standartlarında **Crash-Loop Korumalı Otomatik Yeniden Başlatma Politikası**.
3. Crafty OpenMetrics yaklaşımından esinlenerek yerel **`GET /metrics`** + **`GET /healthz`** headless Linux sağlık/telemetri uç noktaları.
4. Sürüm yükseltme kazalarını önleyen **Göç Öncesi Mod Uyumluluk Analizi (`analyzeMigrationCompatibility`)**.
5. Kurumsal panellerde standart olan **Brute-Force Kimlik Doğrulama Hız Sınırlaması (`HTTP 429`)** + token gizleyen `--headless` çıktı yönetimi.
6. VoxelHelm'in yerel/hafif avantajını koruyan tek dosyalı hardened **systemd birimi + Docker Compose**.

---

## 10. Bilinen Eksikler

1. **Gerçek Linux / ARM64 Cihaz Doğrulaması:** Bu hostta WSL2 dağıtımı, Docker ve ARM64 donanımı olmadığı için Linux `.deb`/`.rpm`/`AppImage` üretimi ve ARM64 binary çalıştırması henüz gerçek ortamda koşturulmadı (GitHub Actions `ci.yml` hazırlandı).
2. **Kod İmzalama:** Windows ve macOS imzalı dağıtım sertifikası (SignPath / Apple Notarization) henüz aktif değildir; üretilen tüm EXE'ler `NotSigned`'dır.
3. **Panel İçi SFTP Sunucusu & Çoklu-Kullanıcı TOTP:** Pterodactyl Wings gibi gömülü SFTP sunucusu yerine VoxelHelm Web Dosya Yöneticisi ve açık OpenSSH/SFTP entegrasyonu kullanır; hesap tabanlı TOTP MFA yerine yerel token + revokasyonlu RBAC bearer kimlik bilgileri kullanır.

---

## 11. Git Kayıt Bilgileri

- **Başlangıç Yedek Dalı:** `backup/v1.0.2-start` (orijinal `3b65523` noktasını korur)
- **Geliştirme Dalı:** `dev/v1.1.0`
- **Yerel Commit Zinciri:**
  - `8f69a31` — `chore(checkpoint): preserve verified v1.0.2 integration and Linux/ARM64 baseline`
  - `440ba8b` — `feat(v1.1.0-p0-p1): headless mode, systemd/Docker, state recovery, auth rate-limit, TAR hardening, deb/rpm CI`
  - `c454650` — `feat(v1.1.0-p2): multi-server groups, crash auto-restart UI, migration compat check, /metrics, setup wizard`
  - `84501a0` — `feat(v1.1.0): perf tuning, 502-test suite, packaging fixes, docs, and CSP cleanup`
  - Sonraki commit: `VOXELHELM_1.1.0_REPORT.md` dokümantasyon kaydı.
- **GitHub Kuralları:** Push yapılmadı, PR açılmadı, `main` dalına merge edilmedi, Release yayımlanmadı.

---

## 12. Kurulum, Çalıştırma ve Doğrulama Komutları

```bash
# Masaüstü (Electron)
npm run desktop

# Headless VPS / Linux Web Paneli (yalnızca localhost:48721)
VOXELHELM_DATA_DIR=/var/lib/voxelhelm node src/desktop.js --headless --port=48721

# Terminal CLI
node src/cli.js --help
node src/cli.js doctor /opt/minecraft/survival
node src/cli.js health-check http://127.0.0.1:48721/healthz

# Testler (en fazla 2 eşzamanlı iş parçacığı ile)
VOXELHELM_TEST_CONCURRENCY=2 npm run test:ci
npm run test:live

# Paketleme
npm run dist               # Windows x64 Setup + Portable
npm run dist:win:arm64     # Windows ARM64 Setup + Portable
npm run dist:linux         # Linux x64/ARM64 AppImage, .deb, .rpm, .tar.gz (Linux hostta)
```

---

## 13. Yayına Hazır Olup Olmadığı

- **Windows x64:** **Hazır (`1.1.0-rc`, imzasız dağıtım uyarısı ile)** — `502` deterministik (`0` fail), `10` canlı test (gerçek Vanilla `1.21.4` önyükleme dahil), kurulum/kaldırma ve smoke testleri geçti.
- **Genel Çok-Platform (`1.1.0` Final) için Karar:** **`Beta / Linux-ARM64 CI Onayı Bekliyor`** — `.github/workflows/ci.yml` üzerindeki `ubuntu-latest` (`.deb`/`.rpm`/`AppImage`), `ubuntu-24.04-arm` ve `windows-latest` paketleme işleri çalıştırılıp doğrulandıktan sonra `1.1.0` final sürümü olarak etiketlenmelidir.
