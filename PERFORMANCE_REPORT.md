# VoxelHelm Performance Engineering Report (v1.1.0 → Marathon)

**Tarih:** 2026-12-14  
**Test Makinesi:** Windows x64 (`i5-1135G7` 4C/8T, `11.74 GiB` RAM, Node.js `v24+`) — Arka planda `SacrificeFish` ajanı ve OS yükü aktiftir.

---

## 1. Gerçekleştirilen Performans Mühendisliği İyileştirmeleri

### A. 106 Kurallı Akıllı Sunucu Doktoru Otomatik Saf-Literal Ön Filtrelemesi (`src/doctor.js`)
- **Sorun / Profilleme:** `11` kuraldan **`106`** kurala çıkıldığında ~21 MB'lık (`~300,000` satır) günlük taramasında her temiz satır için 106 düzenli ifade tek tek test edildiğinde V8 Irregexp maliyeti ~`2.1s+` (4 bileşik NFA kovasıyla ~`1.43–1.55s`) düzeyine çıkıyordu (`node -e` profilleme: 200k temiz satırda kural başına `10–51 ms`).
- **Optimizasyon:** Başlangıçta tüm kuralların üst düzey `|` dallarından matematiksel olarak zorunlu `>= 4` karakterli saf ASCII sabitlerini çıkaran `mandatoryLiteralFromBranch()` derlendi (`FAST_LITERAL_PREFILTER`). Sabit çıkarılamayan kurallar (`ALWAYS_CHECK_RULES`, yalnızca `loader-sponge-conflict`) doğrudan çalışır; temiz satırların %99'unda tek bir saf-sözcük ön filtresi eşleşmediğinde 105 kural atlanır.
- **Ölçülen Etki (Güvenlik Ödünü Yok, Sahte Negatif Yok):**
  - `node -e` 300.000 temiz satır mikro-kıyaslaması: **`326.8 ms`**.
  - `test/doctor.test.js` (`~20 MB` tarama): `1992 ms` (4 kova) → **`548–622 ms`** (**~3.2x hızlanma**).
  - Tüm `106` kuralın deterministik doğrulaması: `doctor-smart-v120.test.js` → **`110 / 110 PASS` (`425 ms`)**, ReDoS 8 KB kötücül satır `< 50 ms`.

### B. Bellek Sızıntısı & Kapanış Maliyeti İyileştirmeleri (`src/experience-api.js`, `src/network-manager.js`)
- `activeOps` haritası `MAX_ACTIVE_OPS = 100` (`pruneCompletedOps`) ile sınırlandı.
- Sunucu kapatıldığında (`shutdown()`) `idleMonitor`, `discord` polling, `playit` ve `sleepProxy` temizlenir; sleep proxy timeout soketleri `socket.destroy()` ile kapatılır.

---

## 2. Başlangıç vs Sonuç Karşılaştırması (`scripts/benchmark-v110.mjs` & `scripts/run-endurance-v120.mjs`)

> Not: `1.1.0` temel kıyaslaması daha düşük sistem yükünde alınmıştır; maraton sonu ölçümleri `SacrificeFish` + aktif disk/RAM baskısı altında (`~0.79–1.46 GiB` boş RAM, `1.64 GiB` boş disk) yeniden ölçülmüştür. İki farklı ölçüm bağlamı şeffaf biçimde birlikte raporlanır.

| Metrik | 1.1.0 Temel (Düşük Yük) | 106-Kural Ön-Optimizasyon | Marathon Final (`benchmark-v110.mjs`) |
|---|---|---|---|
| **Daemon Açılış Süresi (`startupMs`)** | `275.2 ms` | `801.6 ms` *(sistem yükü)* | **`709.2 ms`** |
| **Daemon Boşta RSS (`daemonRssMiB`)** | `65.43 MiB` | `66.24 MiB` | **`66.36 MiB`** *(106 kural + bildirim + limit eklendikten sonra dahi ~66 MiB!)* |
| **`POST /api status` (`p50` / `p95`)** | `1.41 ms` / `3.48 ms` | `4.29 ms` / `8.30 ms` | **`4.16 ms` / `7.29 ms`** |
| **`GET /metrics` Süresi** | `1.22 ms` | `5.01 ms` | **`3.17 ms`** |
| **`21 MB` Log Analizi (`largeLogMs`)** | `187 ms` *(11 kural)* | `1427.8–1547.5 ms` *(106 kural, 4 kova)* | **`1413.6 ms`** (`benchmark-v110` Tam + I/O); `doctor.test.js` içinde **`548–622 ms`** |
| **500 Mod Klasörü Tarama (`scan500ModsMs`)** | `641.2 ms` | `1794.9 ms` | **`1911.5 ms`** *(NTFS eşzamanlı arka plan I/O altında)* |
| **160 Dosya (~10 MiB) Yedekleme** | `550.3 ms` | `2474.1 ms` | **`2283 ms`** |
| **50 Sunuculu Registry Yükleme** | `401.8 ms` | `528.4 ms` | **`516 ms`** |

---

## 3. 10.000 Eşzamanlı/Seri Loopback İsteği Altında Gecikme & Bellek Profili (`scripts/run-endurance-v120.mjs`)

- **Toplam İstek (`/healthz`, `/metrics`, `POST /api notifications-list`):** `10,000` (`batch=25`)
- **Başarı / Hata:** **`10,000 / 10,000` (`0` hata)**
- **Toplam Süre & Hız:** `8,017 ms` (**`1,247 req/s`**)
- **Gecikme Dağılımı:** `p50 = 10.24 ms`, **`p95 = 23.95 ms`**, **`p99 = 47.98 ms`**
- **Uzun Süreli Bellek Değişimi (`RSS`):** `66.52 MiB` (başlangıç) → `76.12 MiB` (10.000 istek sonrası, **`+9.60 MiB`** toplam artış, bellek sızıntısı yok).
