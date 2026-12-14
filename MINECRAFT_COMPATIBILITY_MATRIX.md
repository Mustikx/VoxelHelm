# Minecraft Server Compatibility Matrix & Version Validation

**Tarih:** 2026-12-14  
**Öncelik Kuralı (Bölüm 12 Donanım Sınırı):**  
Bu bilgisayarda ölçülen serbest disk alanı **`~1.64 GiB` (`< 15 GB` gereksinimi)** ve serbest fiziksel RAM **`~0.79–1.46 GiB` (`< 3 GB` gereksinimi)** olduğu için Bölüm 3'te istenen 25 farklı sürüm/loader indirme ve tam dünya üretimi laboratuvarı **Bölüm 12 donanım güvenliği kuralı uyarınca bilinçli olarak durdurulmuştur**. Sahte fixture'lar gerçek Minecraft sunucusu olarak sunulmamaktadır.

---

## 1. Gerçek Minecraft Sunucusu Canlı Doğrulamaları (Ölçülen)

| Sürüm | Yazılım / Loader | JDK | Doğrulanan İşlemler | Sonuç |
|---|---|---|---|---|
| **Minecraft 1.21.4** | Vanilla (Mojang SHA-1 doğrulamalı resmi `server.jar`) | Microsoft OpenJDK `21.0.13` (`x64`) | İndirme, SHA-1 kontrolü, EULA, başlatma (`Done!`), `/list`, temiz `stop` (`exit=0`) | **CANLI GEÇTİ** |
| **Minecraft Vanilla (Son Kararlı / Sleep-Wake E2E)** | Vanilla | OpenJDK `21.0.13` (`x64`) | `test/v2-audit-remediation.test.js` içinde gerçek Java başlatma → boşta uyku (`idleSleep`) → TCP uyandırma proxy bağlantısı → yeniden uyanış → temiz kapanış (`~33.4s–39.2s`) | **CANLI GEÇTİ** |
| **Paper / Folia / Velocity API** | PaperMC Fill v3 | N/A (API) | Gerçek PaperMC API üzerinden build çözünürlüğü + SHA-256 manifest çekimi (`v2-review3-remediation.test.js`) | **CANLI GEÇTİ** |

---

## 2. Java ↔ Minecraft Uyumluluk Matrisi (`recommendedJavaForMinecraft` & Birim Testleri)

| Minecraft Sürüm Aralığı | Önerilen Java (LTS) | Doğrulama Türü | Kapsanan Loader'lar |
|---|---|---|---|
| `1.7.10 – 1.16.5` | Java `8` | Otomatik birim matrisi (`v120-contracts-regression.test.js`) + Adoptium URL/sürüm çözümleyici | Vanilla, Paper, Forge, Fabric (Java 8) |
| `1.17 – 1.20.4` | Java `17` | Otomatik birim matrisi + `diagnoseText` JVM/Mixin kuralları | Vanilla, Paper, Purpur, Fabric, Quilt, Forge, NeoForge |
| `1.20.5 – 1.21.x+` | Java `21` | **Vanilla 1.21.4 + Sleep/Wake CANLI** + otomatik birim matrisi (`v120-contracts-regression.test.js`) | Vanilla, Paper, Purpur, Fabric, Quilt, Forge, NeoForge |

---

## 3. Tamamlanamayan Kombinasyonlar & Gerçek Engel Nedeni

- **Bölüm 3 Hedefi (25 Kombinasyon: `1.16.5 / 1.18.2 / 1.19.4 / 1.20.1 / 1.21.x` × Vanilla/Paper/Fabric/Forge/NeoForge/Purpur):**  
  - Her Forge/NeoForge + Vanilla sunucusu ~150–450 MB kütüphane + dünya dosyası indirmekte ve JVM çalışırken 1–2 GB RAM tüketmektedir.
  - Host üzerindeki C: diski `dist/` paketlerini barındırdığı için boş alan **`1.64 GiB`** ile sınırlıdır ve aktif `SacrificeFish` ajanı ile boş RAM **`< 1.5 GiB`** seviyesindedir. Bölüm 12 ("En az 15 GB boş disk / 3 GB RAM bırak; donanım sınırları aşılırsa güvenli şekilde durdur ve nedeni raporla") gereği bu 25 ağır canlı kurulum döngüsü çalıştırılmadı.
  - Kod düzeyinde `resolveDistributionDownload()` (`src/server-creator.js`) Vanilla, Paper, Purpur, Fabric, Quilt, Forge, NeoForge ve Velocity URL/kurulum mantığı otomatik testlerle (`v2-experience-integration.test.js` + `live-audit.test.js`) doğrulanmıştır.
