# VoxelHelm Competitor Research & Architecture Benchmark (10 Projects, 105 Criteria)

**Tarih:** 2026-12-14  
**Kapsam:** VoxelHelm (v1.1.0), Pterodactyl, Pelican Panel, Crafty Controller 4, CubeCoders AMP, MCSManager, MineOS, LinuxGSM, PufferPanel, Minecraft Server Manager (MSM), Lodestone.

---

## 1. İncelenen Rakipler & Kullanıcıların En Sık Yaşadığı Sorunlar

| Proje | Mimari Özet | Lisans | Kullanıcıların En Sık Yaşadığı Gerçek Sorunlar (Docs / GitHub Issues) |
|---|---|---|---|
| **Pterodactyl** | Laravel PHP Panel + Redis/MariaDB + Go Wings Daemon + Docker | MIT | `.env`/`APP_KEY` uyuşmazlığıyla yedek geri yükleme hatası; Wings-Panel SSL ve sürüm senkron kaybı; DB şifresinde özel karakter URL encoding sorunları; resmi Egg güncellemelerinin özelleştirmeleri ezmesi |
| **Pelican Panel** | Laravel + Filament UI + SQLite/MariaDB + Go Wings Daemon | MIT | Pterodactyl JSON Egg -> YAML geçiş farkları; ARM64 düğümlerde x86_64 Docker imajlarının sessizce/SIGSEGV çökmesi; FEX-Emu veya özel ARM tag gereksinimleri |
| **Crafty Controller 4** | Python + Tornado Web UI + SQLite | GPL-3.0 | Yeni Minecraft sürümleri için yanlış sistem Java sürümü (`UnsupportedClassVersionError`); Proxmox unprivileged LXC içinde yedek/Docker izin engelleri; `.venv`/Helper-Scripts güncelleme kırılmaları; büyük modpack/Bedrock indirme zaman aşımları |
| **CubeCoders AMP** | C#/Native Modüler Controller + Target Instances + ADS Auth | Ticari | Controller/Target hiyerarşisi ve güvenlik duvarı port karışıklığı; büyük dünyalarda `save-all`/yedek sıkıştırma zaman aşımları; Docker auth URL köprü sorunları (`host.docker.internal`); modül güncellemelerinde konsol regex bozulması |
| **MCSManager** | Node.js Ayrık Web + Daemon mimarisi | Apache-2.0 | `23333` daemon port/token bağlantı kopmaları; Windows/Linux yol ayırıcı (`\` vs `/`) uyuşmazlıkları; daemon çökmesi sonrası sahipsiz (`orphan`) Java süreçleri ve `Address already in use` |
| **MineOS** | Node.js / Python + Host PAM (`/etc/shadow`) + Screen | GPL-3.0 | Modern Linux dağıtımlarında PAM/gölge parola doğrulama uyumsuzluğu; eski Node.js/Python bağımlılık çürümesi; Fabric/NeoForge/modern asenkron görev eksikliği |
| **LinuxGSM** | Bash CLI + cron/tmux | MIT | Yalnızca Linux CLI; çoklu sunucu web paneli yok; mod/plugin/bağımlılık yönetimi dışa bağımlı; dosya yöneticisi yok |
| **PufferPanel** | Go Tek-Binary Web Paneli + Docker/Host runner | Apache-2.0 | Şablon (CurseForge/Spigot) kurulum hataları; node/firewall nedeniyle sunucunun `offline` takılması; sınırlı Minecraft-özgü mod/dünya tanılama |
| **Minecraft Server Manager (MSM)** | Bash Init/CLI betikleri + screen + RAMWorld | GPL-3.0 | Yalnızca Linux CLI; klasik Craftbukkit/Vanilla odaklı; modern mod loader (NeoForge/Fabric/Quilt) ve WEB/GUI arayüzü yok |
| **Lodestone** | Web/Masaüstü Host + Core + Launcher | Açık Kaynak | Sunucu oluşturma hatalarında sessiz UI bildirim sorunları; `LODESTONE_PATH` / TLS sertifika kurulum pürüzleri; playit.gg tünel yapılandırma sorunları |

---

## 2. 105 Teknik Kriter Üzerinden Kapsamlı Karşılaştırma

*(Lejant: `Evet` = Yerleşik/Güçlü, `Kısmi` = Sınırlı veya eklenti/manuel ayar gerektirir, `Hayır` = Yok/Harici araç gerektirir)*

### Kategori A — Mimari, Kurulum ve Platformlar (1–15)

| # | Kriter | VoxelHelm | Pterodactyl | Pelican | Crafty 4 | AMP | MCSManager | MineOS | LinuxGSM | PufferPanel | MSM | Lodestone |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Açık Kaynak & İzin Verici Lisans | MIT | MIT | MIT | GPL-3 | Ticari | Apache-2 | GPL-3 | MIT | Apache-2 | GPL-3 | Evet |
| 2 | Harici Veritabanı/Redis Gerektirmeme | Evet | Hayır | Kısmi (SQLite) | Evet | Evet | Evet | Evet | Evet | Evet (SQLite) | Evet | Evet |
| 3 | Masaüstü GUI (Electron) Desteği | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Evet |
| 4 | Headless Web Daemon Desteği | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Hayır | Evet | Hayır | Evet |
| 5 | Terminal (CLI) Tam Yönetimi | Evet | Artisan CLI | Artisan CLI | Kısmi | CLI/Web | Hayır | Kısmi | Evet | Kısmi | Evet | Hayır |
| 6 | Windows x64 Doğal Destek | Evet | Hayır (Wings Linux) | Hayır | Evet | Evet | Evet | Hayır | Hayır | Kısmi | Hayır | Evet |
| 7 | Windows ARM64 Paketleme | Evet | Hayır | Hayır | Manuel | Kısmi | Manuel | Hayır | Hayır | Hayır | Hayır | Hayır |
| 8 | Linux x64 Doğal & Paket Desteği | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet |
| 9 | Linux ARM64 Doğal Destek | Evet | Evet (Egg bağlı) | Evet (Egg bağlı) | Evet | Evet | Evet | Topluluk | Kısmi | Evet | Evet | Kısmi |
| 10 | macOS Uyumluluğu | Evet | Hayır | Hayır | Hayır | Hayır | Evet | Hayır | Hayır | Kısmi | Hayır | Evet |
| 11 | systemd Hardened Servis Şablonu | Evet | Evet | Evet | Manuel | Evet | Manuel | Kısmi | Cron | Evet | Init | Manuel |
| 12 | Resmi Dockerfile + Compose Sağlama | Evet | Community | Evet | Evet | Docker Mod | Evet | Topluluk | Community | Evet | Hayır | Hayır |
| 13 | Başlangıçta Düşük Boşta RAM (~<100 MB) | Evet (~65 MB) | Hayır | Hayır | Hayır | Kısmi | Evet | Evet | Evet (CLI) | Evet | Evet | Kısmi |
| 14 | Yapılandırılabilir Veri/State Dizini | Evet (`--data-dir`) | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet (`LODESTONE_PATH`) |
| 15 | Yeniden Başlatmada Seçili Sunucu Kurtarma | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet |

### Kategori B — Minecraft Sunucu Yaşam Döngüsü ve Kurulum (16–30)

| # | Kriter | VoxelHelm | Pterodactyl | Pelican | Crafty 4 | AMP | MCSManager | MineOS | LinuxGSM | PufferPanel | MSM | Lodestone |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 16 | Vanilla Kurulumu (SHA-1 Doğrulamalı) | Evet | Egg | Egg | Evet | Evet | Şablon | Evet | Evet | Şablon | Evet | Evet |
| 17 | Paper / Purpur / Folia Tek-Tık Kurulum | Evet | Egg | Egg | Evet | Evet | Kısmi | Kısmi | Kısmi | Kısmi | Craftbukkit | Evet |
| 18 | Fabric / Quilt Otomatik Kurulum | Evet | Egg | Egg | Evet | Evet | Kısmi | Hayır | Hayır | Kısmi | Hayır | Evet |
| 19 | Forge / NeoForge Kurulumcu Desteği | Evet | Egg | Egg | Evet | Evet | Kısmi | Manuel | Hayır | Kısmi | Manuel | Evet |
| 20 | Proxy Kurulumu (Velocity / BungeeCord) | Evet | Egg | Egg | Evet | Evet | Şablon | Bungee | Hayır | Şablon | Hayır | Kısmi |
| 21 | Çoklu Sunucu Paneli (Tek Arayüz) | Evet | Evet | Evet | Evet | Evet | Evet | Evet | CLI | Evet | CLI | Evet |
| 22 | Sunucu Grupları / Kategorileri | Evet | Node/Nest | Node/Nest | Kısmi | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 23 | Sunucu Şablonları (Kaydet/Uygula) | Evet | Egg | Egg | Kısmi | Evet | Şablon | Profil | Config | Şablon | Hayır | Hayır |
| 24 | Sunucu İçe Aktarma (Kopya / Yerinde) | Evet | Manuel | Manuel | Evet | Evet | Evet | Evet | Manuel | Hayır | Manuel | Kısmi |
| 25 | Sunucu Sürüm Geçişi (`server-migrate`) | Evet | Manuel | Manuel | Manuel | Kısmi | Hayır | Profil | Kısmi | Hayır | Hayır | Kısmi |
| 26 | MC Sürümüne Göre Otomatik Java Önerisi | Evet | Docker Tag | Docker Tag | Hayır | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Kısmi |
| 27 | Çoklu Java Keşfi + Temurin İndirme | Evet (zip+tar.gz) | Docker ile | Docker ile | Manuel | Kısmi | Hayır | Manuel | Manuel | Manuel | Manuel | Kısmi |
| 28 | EULA Açık Kullanıcı Onayı Zorunluluğu | Evet | Egg env | Egg env | Prompt | Prompt | Manuel | Prompt | Otomatik | Prompt | Prompt | Evet |
| 29 | Port Çakışması Ön Kontrolü (EADDRINUSE) | Evet | Docker | Docker | Kısmi | Evet | Hayır | Hayır | Kısmi | Kısmi | Hayır | Kısmi |
| 30 | Paylaşımlı Dosya & Dünya `session.lock` Kilidi | Evet | Kısmi | Kısmi | Hayır | Kısmi | Hayır | Kısmi | Hayır | Hayır | Kısmi | Hayır |

### Kategori C — Mod, Modpack ve Bağımlılık Yönetimi (31–45)

| # | Kriter | VoxelHelm | Pterodactyl | Pelican | Crafty 4 | AMP | MCSManager | MineOS | LinuxGSM | PufferPanel | MSM | Lodestone |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 31 | Dahili Modrinth Arama ve İndirme | Evet | Hayır (Eklenti) | Hayır (Eklenti) | Hayır | Kısmi | Hayır | Hayır | Hayır | Hayır | Hayır | Evet |
| 32 | Resmî CurseForge Arama (Opt-in Key) | Evet | Hayır | Hayır | Hayır | Evet | Hayır | Hayır | Hayır | Şablon | Hayır | Kısmi |
| 33 | SHA-512 / SHA-1 Mod Bütünlük Doğrulaması | Evet | Hayır | Hayır | Hayır | Kısmi | Hayır | Hayır | Hayır | Hayır | Hayır | Kısmi |
| 34 | Modrinth/CurseForge Modpack Kurulumu | Evet | Egg script | Egg script | Manuel | Kısmi | Hayır | Hayır | Hayır | Kısmi | Hayır | Evet |
| 35 | Jar-in-Jar (Fabric/Forge/NeoForge) Analizi | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 36 | Çevrimdışı Bağımlılık Grafiği Çıkarma | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 37 | Client-Only Mod Dışlama / İşaretleme | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Kısmi |
| 38 | Yazar Dağıtım Kısıtı (`allowModDistribution`) | Evet | Hayır | Hayır | Hayır | Kısmi | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 39 | Yükleme Öncesi Yetkili Plan Bağlama (`planId`) | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 40 | Göç Öncesi Mod Uyumluluk Analizi | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 41 | Güncelleme Öncesi Otomatik Yedek & Geri Dönüş | Evet | Manuel | Manuel | Kısmi | Manuel | Hayır | Hayır | Hayır | Hayır | Hayır | Kısmi |
| 42 | Mod Etkinleştir/Devre Dışı Bırak (`.disabled`) | Evet | Manuel dosya | Manuel dosya | Hayır | Hayır | Manuel dosya | Hayır | Hayır | Hayır | Hayır | Evet |
| 43 | Mod Sabitleme (Pin) & Hash Tanıma | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 44 | Hatalı Mod İkili Arama İzolasyonu (Lab) | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 45 | Konteyner İçinde İzole Önyükleme Testi | Evet | Manuel | Manuel | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |

### Kategori D — Yedekleme, Kurtarma ve Dayanıklılık (46–60)

| # | Kriter | VoxelHelm | Pterodactyl | Pelican | Crafty 4 | AMP | MCSManager | MineOS | LinuxGSM | PufferPanel | MSM | Lodestone |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 46 | Doğrulanabilir Yedek Manifesti (SHA-256) | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | rdiff | Hayır | Hayır | Hayır | Hayır |
| 47 | Atomik Staging ile Kesintisiz Geri Yükleme | Evet | Hayır (Üzerine yazar) | Hayır | Hayır | Kısmi | Hayır | rdiff | Kısmi | Hayır | Hayır | Hayır |
| 48 | Yedek Öncesi Disk Alanı (ENOSPC BigInt) Kontrolü | Evet | Kota bazlı | Kota bazlı | Kısmi | Hayır | Hayır | Hayır | Evet | Hayır | Hayır | Hayır |
| 49 | Eski/Manifestsiz Yedeklere Zorunlu Onay | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 50 | Yedek Saklama Politikası & Karantina | Evet | Adet sınırı | Adet sınırı | Adet sınırı | Evet | Temel | Manuel | Kısmi | Hayır | Sayı bazlı | Hayır |
| 51 | Zamanlanmış Otomatik Yedekleme | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Cron | Hayır | Cron | Hayır |
| 52 | Çökme Algılama & Otomatik Yeniden Başlatma | Evet | Evet | Evet | Evet | Evet | Evet | Kısmi | Evet (`monitor`) | Kısmi | Cron | Evet |
| 53 | Çökme Döngüsü (Crash-Loop) Kesicisi | Evet | Basit | Basit | Hayır | Evet | Hayır | Hayır | Kısmi | Hayır | Hayır | Hayır |
| 54 | `server.properties` Tip Doğrulamalı Düzenleyici | Evet | Ham dosya | Ham dosya | Kısmi | Evet | Evet | Evet | Hayır | Temel | Hayır | Kısmi |
| 55 | Ayar Değişikliği İşlem Geçmişi & Geri Alma | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 56 | Dosya Gezgini & Çevrimiçi Metin Editörü | Evet | Evet | Evet | Evet | Evet | Evet | Kısmi | Hayır | Evet | Hayır | Evet |
| 57 | Çoklu Dünya Listeleme & Bölge (`.mca`) Denetimi | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 58 | Oyuncu Whitelist / Ban / OP / NBT Envanter | Evet | Kısmi | Kısmi | Kısmi | Evet | Hayır | Hayır | Hayır | Hayır | CLI | Kısmi |
| 59 | Boş Sunucu Uyku & TCP Uyandırma Proxy | Evet | Hayır | Hayır | Hayır | Evet (Modül) | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 60 | Sunucular Arası Klonlama & Güvenli Dağıtım | Evet | Hayır | Hayır | Kısmi | Hayır | Hayır | Evet (Import) | Hayır | Hayır | Hayır | Hayır |

### Kategori E — Gözlemlenebilirlik, Doktor ve Otomasyon (61–75)

| # | Kriter | VoxelHelm | Pterodactyl | Pelican | Crafty 4 | AMP | MCSManager | MineOS | LinuxGSM | PufferPanel | MSM | Lodestone |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 61 | Offline Sunucu Doktoru (AI Gerektirmeyen) | Evet | Hayır | Hayır | Hayır | Kısmi | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 62 | Çıktılarda Otomatik Gizli Bilgi Maskeleme | Evet | Kısmi | Kısmi | Kısmi | Kısmi | Hayır | Hayır | Hayır | Kısmi | Hayır | Hayır |
| 63 | Gerçek Zamanlı CPU / RAM İzleme | Evet | Evet | Evet | Evet | Evet | Evet | Evet | Evet (`details`) | Evet | Hayır | Evet |
| 64 | Spark TPS & MSPT Analizi | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 65 | Kalıcı/Dışa Aktarılabilir Metrik Geçmişi | Evet | Geçici | Geçici | Evet | Kısmi | Geçici | Hayır | Hayır | Geçici | Hayır | Hayır |
| 66 | Yerel `/healthz` ve Prometheus `/metrics` | Evet | Topluluk | Topluluk | Evet | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 67 | İki Sunucu Anlık Görüntü Kıyaslama (Benchmark) | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 68 | Akıllı JVM Bellek (`-Xms`/`-Xmx`) Önerici | Evet | Manuel | Manuel | Hayır | Hayır | Hayır | Manuel | Manuel | Hayır | RAMWorld | Evet |
| 69 | Olay Bazlı Otomasyon Motoru | Evet | Schedule | Schedule | Schedule | Triggers | Tasks | Hayır | Cron | Hayır | Cron | Hayır |
| 70 | Kalıcı Komut Betikleri Workspace'i | Evet | Startup | Startup | Scripts | Evet | Evet | Hayır | Hayır | Hayır | Hayır | Hayır |
| 71 | Discord Webhook + Komut Relay Köprüsü | Evet | Eklenti | Webhook | Webhook | Evet | Eklenti | Hayır | Discord Alert | Hayır | Hayır | Evet |
| 72 | Velocity/BungeeCord Backend Yardımı | Evet | Manuel | Manuel | Hayır | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 73 | playit.gg Tünel Yönetimi (Opt-in) | Evet | Egg | Egg | Harici | Harici | Harici | Harici | Harici | Harici | Harici | Evet |
| 74 | OpenSSH SFTP / systemd Uzak Yönetimi | Evet | Embedded SFTP | Embedded SFTP | Yok | Harici | Hayır | SFTP host | SSH host | SFTP | SSH | Hayır |
| 75 | Yerel Ollama / Opt-in Bulut AI Yardımı | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |

### Kategori F — Güvenlik, Yetkilendirme ve Arayüz Kalitesi (76–105)

| # | Kriter | VoxelHelm | Pterodactyl | Pelican | Crafty 4 | AMP | MCSManager | MineOS | LinuxGSM | PufferPanel | MSM | Lodestone |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 76 | Varsayılan Sadece `127.0.0.1` Dinleme | Evet | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | N/A | Hayır | N/A | Kısmi |
| 77 | Düz Metin LAN Bağlantısını Engelleme (`TLS_REQUIRED`) | Evet | Nginx ile | Caddy/Nginx | HTTPS var | HTTPS ile | Hayır | HTTPS | N/A | TLS var | N/A | Kısmi |
| 78 | Rol Bazlı Erişim Kontrolü (RBAC) | Evet | Evet | Evet | Evet | Evet | Evet | PAM Grup | Unix kullanıcı | Evet | Unix | Kısmi |
| 79 | Tek Kullanımlık / Süreli Uzak Oturum Tokenı | Evet | API Key | API Key | API Key | Oturum | API Key | PAM | Yok | OAuth/JWT | Yok | Token |
| 80 | Brute-Force Giriş Hız Sınırlama (`429`) | Evet | Evet | Evet | Evet | Evet | Kısmi | PAM/Fail2ban | N/A | Evet | N/A | Kısmi |
| 81 | Katı CSP (`script-src 'self'`, `style-src 'self'`) | Evet | Kısmi | Kısmi | Kısmi | Kısmi | Hayır | Hayır | N/A | Kısmi | N/A | Hayır |
| 82 | Host & Origin CSRF Koruması | Evet | Evet | Evet | Evet | Evet | Kısmi | Temel | N/A | Evet | N/A | Temel |
| 83 | Constant-Time Token Karşılaştırma | Evet | Evet | Evet | Evet | Evet | Kısmi | N/A | N/A | Evet | N/A | Kısmi |
| 84 | Sunucuya Kabuksuz (`shell: false`) Doğrudan Spawn | Evet | Wings exec | Wings exec | Subprocess | Native exec | PTY/spawn | Screen | Tmux | Exec | Screen | Spawn |
| 85 | Windows `.cmd`/`.bat` Java Shim Engelleme | Evet | N/A | N/A | Hayır | Kısmi | Hayır | N/A | N/A | Hayır | N/A | Hayır |
| 86 | ZIP Slip / TAR Slip ve Sembolik Bağ Koruması | Evet | Go/Archive | Go/Archive | Zip check | Zip check | Kısmi | Kısmi | Tar | Kısmi | Tar | Kısmi |
| 87 | TAR Checksum, PAX/LongName & Bomba Koruması | Evet | Stdlib | Stdlib | Stdlib | Stdlib | Kısmi | Stdlib | GNU tar | Stdlib | GNU tar | Kısmi |
| 88 | Yedek/İçerik Çakışma & Overwrite Engeli | Evet | Kısmi | Kısmi | Hayır | Kısmi | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 89 | HTTPS Yönlendirme (Redirect) Koruması | Evet (`redirect:'error'`) | Standart | Standart | Standart | Standart | Standart | Standart | curl | Standart | wget | Standart |
| 90 | OSV Bilinen Zafiyet Mod Taraması | Evet (Opt-in) | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır | Hayır |
| 91 | Electron Renderer Tam Sandbox (`nodeIntegration:false`) | Evet | Web-only | Web-only | Web-only | Web-only | Web-only | Web-only | CLI | Web-only | CLI | Kısmi |
| 92 | Otomatik Çift-Mod Aydınlık & Karanlık Tema | Evet | Dark (Eklenti) | Evet | Evet | Evet | Evet | Temel | N/A | Evet | N/A | Evet |
| 93 | İlk Kurulum Sihirbazı | Evet | Kurulum CLI | Web Installer | Basit | Kurulum Sihirbazı | Hayır | Hayır | İnteraktif | Web CLI | Hayır | Kısmi |
| 94 | Klavye Erişilebilirliği & Odak Halkaları | Evet | Kısmi | Evet | Kısmi | Kısmi | Kısmi | Hayır | CLI | Kısmi | CLI | Kısmi |
| 95 | Küçük Ekran / Mobil Responsive Düzen | Evet | Evet | Evet | Evet | Kısmi | Evet | Hayır | N/A | Evet | N/A | Kısmi |
| 96 | Tam Türkçe, İngilizce ve Rusça Arayüz | Evet (551 anahtar) | Kısmi (Harici) | Evet (Filament) | Kısmi | Kısmi | EN/ZH | Kısmi | İngilizce | Kısmi | İngilizce | Kısmi |
| 97 | Dinamik Dil Değişiminde Sıfır Sayfa Yenileme | Evet | Hayır | Evet | Kısmi | Hayır | Kısmi | Hayır | N/A | Hayır | N/A | Kısmi |
| 98 | Çoklu Node (Remote Daemon) Orkestrasyonu | **Kısmi (SSH+Machine)** | **Evet (Wings)** | **Evet (Wings)** | Hayır | **Evet (ADS)** | **Evet (Daemon)** | Hayır | Hayır | **Evet (Nodes)** | Hayır | Kısmi |
| 99 | Gömülü Panel İçi SFTP Sunucusu | Hayır (Web FM+OpenSSH) | **Evet (Port 2022)** | **Evet** | Hayır | **Evet** | Hayır | Host SFTP | Host SFTP | **Evet** | Host SFTP | Hayır |
| 100 | Kullanıcı Hesaplı 2FA / TOTP / Passkey | Hayır (Yerel Token/RBAC) | Evet | Evet | Evet | Evet | Evet | Hayır | N/A | Hayır | N/A | Kısmi |
| 101 | Gerçek Zamanlı WebSocket Konsol / Grafik | Polling (Planlı) | WebSocket | WebSocket | WebSocket | WebSocket | WebSocket | Socket.IO | tmux attach | WebSocket | screen | WebSocket |
| 102 | Bedrock Edition Tam Sunucu Yönetimi | Kısmi (Rehber) | Egg ile | Egg ile | Evet | Evet | Evet | Hayır | Evet | Şablon | Hayır | Hayır |
| 103 | Sunucu Kaynak Kota Limitleri (CPU/RAM/Disk UI) | **Geliştirilecek** | **Evet (cgroups)** | **Evet (cgroups)** | Kısmi | **Evet** | **Evet** | Hayır | Harici | **Evet** | Hayır | Kısmi |
| 104 | Etkileşimli Bildirim Merkezi & İşlem Kuyruğu | **Geliştirilecek** | Kısmi | Evet | Evet | Evet | Evet | Hayır | Alert | Kısmi | Hayır | Kısmi |
| 105 | Toplam Kurulum Karmasıklığı | **Düşük (Tek ikili)** | Yüksek | Orta | Orta | Orta | Düşük-Orta | Orta-Yüksek | Düşük | Düşük-Orta | Düşük | Düşük |

---

## 3. VoxelHelm İçin Önceliklendirilmiş Top 20 İyileştirme (1.1.0 + Maraton Yol Haritası)

| Öncelik | İyileştirme | İlham / Çözdüğü Sorun | Durum |
|---|---|---|---|
| **1 (P0)** | **Akıllı Sunucu Doktoru 100+ Gerçek Hata Örüntüsü** (Java, OOM, Mixin, Port, NBT, TPS/MSPT, Mod çakışmaları) | Crafty/AMP/Pelican'da kullanıcıların log okuyamaması | **Bu Maratonda Uygulanıyor** |
| **2 (P0)** | **Derin Mimari & Güvenlik Denetimi** (Yarış koşulları, timer sızıntıları, unbounded cache, hata yutma) | MCSManager orphan process & AMP backup timeout | **Bu Maratonda Uygulanıyor** |
| **3 (P0)** | **200+ Negatif Güvenlik & Property/Fuzz Testi** (TAR/ZIP, XSS, CSRF, SSRF, traversal, redaction) | Gerçek dünya arşiv/API istismar önleme | **Bu Maratonda Uygulanıyor** |
| **4 (P1)** | **Birleşik Bildirim Merkezi, Olay Günlüğü ve İşlem Kuyruğu API + UI** | Lodestone sessiz hata toastları & Pelican etkinlik geçmişi | **Bu Maratonda Uygulanıyor** |
| **5 (P1)** | **Sunucu Bazlı Kaynak Limitleri & Profil Yapılandırması (`-Xmx`, JVM flags, Mod profilleri)** | Crafty `.venv` / Pterodactyl kaynak limitleri | **Bu Maratonda Uygulanıyor** |
| **6 (P1)** | **Modpack Dışa Aktarma & Sunucular Arası Güvenli Dosya Aktarımı** | Çoklu sunucu bakımında kopyalama yükü | **Bu Maratonda Uygulanıyor** |
| **7 (P1)** | **Oyuncu İstatistikleri Özeti & Ağırlıklı Sunucu Sağlık Puanı (`0–100`)** | Tek bakışta sunucu durum skoru | **Bu Maratonda Uygulanıyor** |
| **8 (P1)** | **Gerçek Zamanlı Canlı SVG Grafikler & Filtrelenebilir Hata/İşlem Ekranı** | Crafty/Pelican grafik deneyimi | **Bu Maratonda Uygulanıyor** |
| **9 (P0)** | Headless Web Daemon, systemd & Docker Compose | Sunucu VPS dağıtımı | **1.1.0'da Tamamlandı** |
| **10 (P0)** | Linux/ARM64 Temurin `.tar.gz` Çıkarma & Paketleme | ARM64 Oracle/Pi desteği | **1.1.0'da Tamamlandı** |
| **11 (P0)** | Çoklu Sunucu Kaydı, Gruplar & Restart Kurtarma | Multi-server yönetimi | **1.1.0'da Tamamlandı** |
| **12 (P0)** | Crash-Loop Korumalı Otomatik Yeniden Başlatma | MCSManager/MineOS kararlılık açığı | **1.1.0'da Tamamlandı** |
| **13 (P0)** | Göç Öncesi Mod Uyumluluk Analizi | Sürüm yükseltme çökme önleme | **1.1.0'da Tamamlandı** |
| **14 (P1)** | Loopback `/healthz` ve Prometheus `/metrics` | Crafty OpenMetrics uyumu | **1.1.0'da Tamamlandı** |
| **15 (P1)** | Brute-Force Kimlik Doğrulama Sınırlandırıcı (`429`) | Panel brute-force koruması | **1.1.0'da Tamamlandı** |
| **16 (P1)** | İlk Kurulum Sihirbazı & Küçük Ekran Erişilebilirliği | Yeni kullanıcı deneyimi | **1.1.0'da Tamamlandı** |
| **17 (P2)** | Çift-Yönlü WebSocket Log/Metrik Akışı (Polling yerine düşük gecikmeli SSE/WS) | Yüksek trafikli konsol akışı | **Gelecek (v1.2)** |
| **18 (P2)** | Çoklu-Node Remote Agent İletişimi (SSH ötesi TLS agent) | Pterodactyl Wings / MCSManager node ölçeği | **Gelecek (v1.2)** |
| **19 (P2)** | SignPath / macOS Notarization Kod İmzalama | Windows SmartScreen / Gatekeeper güveni | **SignPath Onayı Bekliyor** |
| **20 (P3)** | S3/Uzak Yedek Depolama Hedefleri | Pterodactyl S3 yedekleme paritesi | **Gelecek (v1.3)** |
