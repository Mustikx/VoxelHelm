# VoxelHelm Endurance & Stress Test Report (Hardware-Bounded)

**Tarih:** 2026-12-14  
**Dal:** `dev/v1.1.0-marathon`  
**Donanım Sınır Uyarısı (Bölüm 12):**  
Host C: sürücüsünde yalnızca **`~1.64 GiB`** boş disk alanı (`dist/` 1.1.0 paketleri nedeniyle) ve arka planda `SacrificeFish` çalışırken **`~0.79–1.46 GiB`** boş fiziksel RAM bulunmaktadır. Bu değerler Bölüm 12 sınırlarının (`>= 15 GB` boş disk ve `>= 3 GB` kullanılabilir RAM) altında olduğu için **yüzlerce MB'lık dünya/disk dolum stresi ve 100 gerçek ağır Minecraft Java başlatma/durdurma döngüsü güvenli biçimde sınırlandırılmıştır**.

---

## 1. Gerçekleştirilen Ölçülü Dayanıklılık Testleri (Gerçek Sonuçlar)

| Dayanıklılık Testi | Kapsam & Süre | Başarı / Hata | Gözlenen Kararlılık & Bellek/Disk Etkisi |
|---|---|---|---|
| **100 Sunucu Kilidi (`acquireServerLock`)** | `100` ardışık kilit alma/bırakma (`endurance-light-v120.test.js`) | **100/100 PASS** (`1,559.5 ms`) | Bitişte `.voxelhelm/locks/` içinde **`0` yetim kilit dosyası** |
| **100 SHA-256 Yedek + Doğrula + Geri Yükle Döngüsü** | `100` tam `backup()` → `verifyBackup()` → `restore()` döngüsü (her turda anında temizlenen küçük fixture) | **100/100 PASS** (`11,506.8 ms`) | **%100 SHA-256 dosya bütünlüğü**, `0` yetim staging klasörü |
| **1.000 Dosya Sistemi İşlemi (`file-manager.js`)** | `200` × (`createEntry`, `writeFileText`, `readFileText`, `renameEntry`, `deleteEntry`) | **1.000/1.000 op PASS** (`5,646.6 ms`) | Atomik `.tmp` yazımlar sonrası klasör temiz (`0` kalan dosya) |
| **2.000 Doğrulama API İsteği (Test Suite İçi)** | `100` grup × `20` (`/healthz`, `/metrics`, `/api`) | **2.000/2.000 PASS** (`4,250.3 ms`) | `0` başarısız yanıt, `< 64 MiB` RSS sınırı içinde |
| **10.000 Loopback İstek Stres Testi (`run-endurance-v120.mjs`)** | Tek canlı `--headless` daemon üzerinde `10,000` istek (`batch=25`) | **10.000/10.000 PASS** (`8,017 ms`, `1,247 req/s`) | `p50=10.24ms`, `p95=23.95ms`, `p99=47.98ms`; RSS `66.52 → 76.12 MiB` (`+9.60 MiB`) |
| **8 KB ReDoS & 20 MB Büyük Log Akışı** | `doctor.js` ile 8 KB kötücül satır + ~20 MB kesintisiz log akışı | **PASS** (`< 2 ms` / `~548–622 ms`) | Sıfır event-loop donması |
| **Kurcalanmış / Bozuk Arşiv & `ENOSPC` / İptal Testleri** | 10 bozuk yedek senaryosu + 30+ bozuk TAR/GZIP/ZIP + `ENOSPC` preflight + mid-backup temizlik | **100% PASS** | Tüm yarıda kalan staging dizinleri güvenle temizlenir; hedef dizine dokunulmaz |

---

## 2. Donanım Sınırı Nedeniyle Sınırlandırılan / Çalıştırılmayan Stres Öğeleri

1. **100 Gerçek Minecraft JVM Başlatma/Durdurma Döngüsü:** Her gerçek Minecraft JVM başlatması `~15–35s` + `~512–1024 MiB` RAM tükettiğinden (`100` gerçek JVM = ~30–50 dakika + mevcut `< 1.5 GiB` serbest RAM riski), döngü **kilit/durum yönetimi katmanında `100` kez** ve **gerçek Java Minecraft süreçlerinde kontrollü `test:live` / `Vanilla 1.21.4` / `Sleep-Wake E2E`** testleriyle doğrulanmıştır.
2. **Çok-Gigabaytlık Disk Kotası Dolum Testi:** Diskte yalnız `1.64 GiB` yer kaldığı için gerçek fiziksel disk doldurma yerine **`ENOSPC` preflight ve simüle edilmiş hata kancaları (`backup-security.test.js`)** kullanılmıştır.
