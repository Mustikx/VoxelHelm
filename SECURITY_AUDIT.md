# VoxelHelm Security Audit Report (1.1.0 Marathon Edition)

**Tarih:** 2026-12-14  
**Dal:** `dev/v1.1.0-marathon`  
**Denetlenen Alanlar:** Tüm `src/*.js` üretim modülleri (`83` kaynak dosyası + `src/ui/`), systemd/Docker şablonları, arşiv çıkarıcılar, HTTP/API katmanı, RBAC ve dosya/süreç sınırları.  
**Üretim Bağımlılık Güvenliği:** `npm audit --omit=dev` → **`0 vulnerabilities`** (0 harici runtime bağımlılığı; geliştirme aracındaki build-time `electron-builder` uyarısı çalışma zamanı ikililerine girmez).

---

## 1. Saldırı Yüzeyi & Kapsam Özeti

| Saldırı Sınıfı | Koruma Mekanizması | Negatif Test Kapsamı | Durum |
|---|---|---|---|
| **Path Traversal (Dosya / Yedek / Mod)** | `assertSafeFilename()`, `resolveSafeServerPath()` (`lstat` + `realpath` kökü), `validateRelativePosixPath()`, Windows ayrılmış ad (`CON..COM9/LPT9`), Kontrol+BiDi karakterleri | `test/security-fuzz-200.test.js`, `test/v2-security-e2e.test.js`, `test/extended.test.js` | **DOĞRULANDI** |
| **TAR/GZIP Slip & Arşiv Bombaları** | `extractTarGzSafely()`: USTAR checksum doğrulama, PAX/GNU LongName sınırları, `g` global PAX path engeli, `maxBytes` (`768 MiB` + `ERR_BUFFER_TOO_LARGE`) & `maxEntries` (`20,000`), `typeflag 1,2,3,4,6,K` link/cihaz reddi | **35+** negatif TAR/GZIP/bomb/fuzz testi (`tar-zip-adversarial-v110.test.js` + `security-fuzz-200.test.js`) | **DOĞRULANDI** |
| **ZIP Slip & Yedek Manipülasyonu** | `readModJar()`, `installModpack()`, `backup.js` (`SHA-256` manifest, `status=completed`, staging izolasyonu, junction reddi) | **10** kurcalanmış yedek testi + Zip Slip + derinlik sınırı (`>3`) | **DOĞRULANDI** |
| **Symlink / Hardlink Saldırıları** | `lstat` kontrolleri dosya/dizin/manifest/oyuncu listelerinde sembolik bağları reddeder (Windows developer symlink yetkisi olmadan 4 OS symlink testi beklenildiği gibi atlanır) | `backup-security.test.js`, `file-manager.js`, `player-manager.js` | **DOĞRULANDI** |
| **Komut & JVM Bayrak Enjeksiyonu** | Tüm süreçler `spawn(..., { shell: false })` kullanır; `setServerResourceLimits()` yalnızca katı `-XX:` bellek/GC izin listesini kabul eder (`-javaagent`, `-XX:OnError=`, kabuk metakarakterleri reddedilir) | `17` JVM enjeksiyon testi + `14` SSH hedef doğrulama testi | **DOĞRULANDI** |
| **XSS & Katı CSP** | `src/ui/` içinde `innerHTML` yok, sıfır satır-içi `style=""` (`style-src 'self'`), DOM düğümleri yalnızca `textContent` ile işlenir | `test/static-audit-part2.test.js`, `test/ui-validation.test.js`, Chrome E2E | **DOĞRULANDI** |
| **CSRF & Host / Origin Kontrolü** | Yerel sunucuda `Host` + tam `Origin` doğrulaması, kimlik doğrulama için zorunlu `x-vh-token` / `Authorization: Bearer`; uzaktan erişim varsayılan kapalı + TLS zorunlu (`TLS_REQUIRED`) | `test/desktop-access.test.js`, `test/v102-release-audit.test.js` | **DOĞRULANDI** |
| **SSRF (İndirme & Webhook)** | `ALLOWED_DOWNLOAD_HOSTS` (`cdn.modrinth.com`, `edge.forgecdn.net`, `mediafilez.forgecdn.net`) katı HTTPS + kimlik bilgisiz URL kontrolü; Discord webhook yalnızca `https://discord.com/api/webhooks/...` | `21` URL + Discord webhook SSRF negatif testi | **DOĞRULANDI** |
| **Brute-Force & Yetkisiz API** | `checkAuthRateLimit()` (IP başına 60s pencerede 10 hata → `HTTP 429`), `desktop-access.js` kapsamlı RBAC (bilinmeyen veya eski kapsam dışı aksiyonlar delegated tokenlara kapalı; açık `deny` her rolü geçersiz kılar) | `45` RBAC & kapsam izolasyon testi (`security-fuzz-200.test.js`) | **DOĞRULANDI** |
| **Gizli Bilgi Sızıntısı** | `--headless` token'ı `stdout`'a basılmaz (`0600` `headless-url.txt`); `redact()` URL şifrelerini, IPv4/IPv6 adreslerini, `Bearer`/`Basic` başlıklarını ve anahtar/değer sırlarını maskeler | `redact`, `doctor-smart-v120.test.js`, `security-fuzz-200.test.js` | **DOĞRULANDI** |
| **Sunucular Arası Dosya Kopyalama** | `files-copy-between` hedef sunucuyu `realpath` + Server Registry beyaz listesiyle kısıtlar, üzerine yazma varsayılan kapalı, `64 MiB` limit ve `lstat` symlink kontrolü uygular | `marathon-v120-features.test.js`, `security-fuzz-200.test.js` | **DOĞRULANDI** |
| **Yarış Koşulları & Kaynak Tüketimi** | `withServerOperationLock` + mutasyon kilitleri, `MAX_ACTIVE_OPS=100` temizliği, `stop()` kapanışında tüm monitör/proxy/polling temizliği (`shutdown()`), sleep proxy soket `destroy()` | Mimari denetimde düzeltildi (`98b5d54`, `291df8a`, `8530657`) | **DOĞRULANDI** |

---

## 2. Maraton Boyunca Bulunan ve Kapatılan Gerçek Güvenlik Açıkları (6 Bulgu)

1. **`[YÜKSEK]` `server.properties` `level-name` Üzerinden Dizin Gezinmesi (`src/properties.js`):**  
   `validatePropertyValue('level-name', '../world')` daha önce reddedilmiyordu. `level-name` için yol ayırıcıları (`/`, `\`, `:`), `.` ve `..` yasaklandı.
2. **`[YÜKSEK]` `world-manager.js` `.` / `..` Bölge Dosyası (`.mca`) Yolu Açığı (`src/world-manager.js`):**  
   `SAFE_WORLD_NAME` regex'i `^[A-Za-z0-9._ -]{1,64}$` tek `.` ve `..` adlarını da eşleştiriyordu. `assertSafeWorldFolder()` açık biçimde `.` ve `..` değerlerini reddedecek şekilde sıkılaştırıldı.
3. **`[ORTA]` Global PAX Header (`typeflag='g'`) Yol Üzerine Yazma Girişimi (`src/java-manager.js`):**  
   `extractTarGzSafely()` içinde `g` kaydı sessizce atlanmakla birlikte, `path=` veya `linkpath=` enjekte etmeye çalışan bozuk/kötücül global PAX blokları artık açıkça ayrıştırılıp reddediliyor.
4. **`[ORTA]` Dosya Adlarında Kontrol Karakterleri ve BiDi Trojan Source (`src/content-manager.js`):**  
   `assertSafeFilename()` `\x00-\x1f`, `\x7f`, `\u202a-\u202e`, `\u2066-\u2069` karakterlerini ve `>255` karakterlik dosya adlarını reddedecek şekilde genişletildi.
5. **`[ORTA]` İki Sıfır-UUID (`00000000-...`) Çevrimdışı Oyuncunun Listede Çarpışması (`src/player-manager.js`):**  
   `mutatePlayerList` atomik `.tmp` + `rename` + `lstat` symlink kontrolüne geçirildi; `listPlayers` içindeki null-UUID çarpışma hatası düzeltildi.
6. **`[YÜKSEK]` Kapanışta Açık Kalan Ağ Tutamaçları ve Sınırsız `activeOps` (`src/experience-api.js`, `src/network-manager.js`):**  
   Sunucu kapatılırken `idleMonitor`, `discord` polling, `playit` ve `sleepProxy` durduruluyor (`shutdown()`); sleep proxy zaman aşımına uğrayan soketler `socket.destroy()` ile serbest bırakılıyor.

---

## 3. Bilinen Güvenlik Sınırları (Dürüst Beyan)

- **Kötü Amaçlı Yazılım Garantisi Verilmez:** VoxelHelm mod/eklenti JAR'ları üzerinde SHA-512 bütünlük doğrulaması, istemci-tarafı ayrımı ve isteğe bağlı OSV zaafiyet sorgusu yapar; ancak hiçbir modun kötü amaçlı bytecode içermediğini garanti etmez.
- **Kod İmzalama:** Windows ve macOS kurulum paketleri imzasızdır (`Authenticode: NotSigned`).
- **Gerçek Windows Sembolik Bağ Testleri:** Bu Windows oturumunda yönetici/geliştirici symlink ayrıcalığı bulunmadığı için `4` symlink oluşturma testi `SKIP` durumundadır (junction ve `lstat` mantık testleri aktif olarak geçmiştir).
