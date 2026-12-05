# GitHub publication draft

Target repository: `Mustikx/MineServer-Toolkit` (public)

Tag: `v1.0.0`  
Release title: `MineServer Toolkit 1.0.0`

## English release description

MineServer Toolkit 1.0.0 is the first stable Windows x64 release of a desktop toolkit for managing Minecraft Java Edition servers. It combines server controls, live process metrics, diagnostics, verified backups, configuration history and remote administration in one application.

### Highlights

- Measure one-minute TPS and median/p95 MSPT from spark.
- Schedule SHA-256-verified backups while Toolkit is open; restore into a new folder.
- Review and roll back eligible configuration edits with recorded backups.
- Preview conservative performance changes and supported server-property repairs.
- Use OpenSSH SFTP for remote file listing and transfers. Linux systemd controls are available for authorized accounts.
- Optionally request text-only advice from an installed local Ollama model.
- Use the interface and CLI in English, Turkish or Russian.

### Downloads

- `MineServer-Toolkit-1.0.0-Setup.exe` — Windows x64 installer.
- `MineServer-Toolkit-1.0.0-Portable.exe` — Windows x64 portable application.
- `MineServer-Toolkit-1.0.0-Source.zip` — source, documentation, tests and screenshots.
- `SHA256SUMS.txt` — SHA-256 checksums for the three files above.

Compare each downloaded file with `SHA256SUMS.txt`. The Windows executables are unsigned. The Linux systemd command path was tested with a local SSH fixture; validation against an isolated real Linux systemd service was not completed. Linux and macOS desktop builds are not provided. Mod compatibility analysis is metadata-based and partial for Forge, NeoForge and Quilt; a report does not guarantee that a mod set will load. Automatic backups run only while the application is open and defer while the managed server process is running. Stop all external processes that use a world before copying it.

See `README.md`, `docs/USAGE.md`, `THIRD_PARTY_NOTICES.md` and `RELEASE_READINESS.md`. The project is MIT-licensed. No independent security audit is claimed.

## Türkçe sürüm açıklaması

MineServer Toolkit 1.0.0, Minecraft Java Edition sunucularını yönetmeye yönelik Windows x64 masaüstü aracının ilk kararlı sürümüdür. Sunucu kontrollerini, canlı süreç ölçümlerini, tanılamayı, doğrulanmış yedekleri, yapılandırma geçmişini ve uzak yönetimi tek uygulamada birleştirir.

### Öne çıkanlar

- spark üzerinden bir dakikalık TPS ile ortanca ve yüzde 95 MSPT değerlerini ölçer.
- Uygulama açıkken SHA-256 ile doğrulanan yedekleri zamanlar ve yeni klasöre geri yükler.
- Kaydedilmiş yedeği bulunan uygun yapılandırma değişikliklerini inceleyip geri alır.
- Temkinli performans değişikliklerini ve desteklenen sunucu özelliği onarımlarını önizletir.
- Uzak dosyaları OpenSSH SFTP ile listeler ve aktarır. Yetkili hesaplarda Linux systemd kontrolleri sunar.
- İsteğe bağlı olarak kurulu yerel Ollama modelinden yalnızca metin biçiminde öneri alır.
- Arayüz ve CLI İngilizce, Türkçe ve Rusça kullanılabilir.

### İndirmeler

- `MineServer-Toolkit-1.0.0-Setup.exe` — Windows x64 kurulum paketi.
- `MineServer-Toolkit-1.0.0-Portable.exe` — Windows x64 taşınabilir uygulama.
- `MineServer-Toolkit-1.0.0-Source.zip` — kaynak kodu, belgeler, testler ve ekran görüntüleri.
- `SHA256SUMS.txt` — yukarıdaki üç dosyanın SHA-256 özetleri.

İndirdiğiniz dosyaları `SHA256SUMS.txt` ile karşılaştırın. Windows çalıştırılabilir dosyaları imzasızdır. Linux systemd komut yolu yerel SSH test düzeneğinde denendi; gerçek bir izole Linux systemd hizmeti üzerinde doğrulama tamamlanmadı. Linux ve macOS masaüstü paketleri sunulmamaktadır. Mod uyumluluk analizi metadata tabanlıdır; Forge, NeoForge ve Quilt desteği kısmi düzeydedir. Rapor, bir mod grubunun yükleneceğini garanti etmez. Otomatik yedekleme yalnızca uygulama açıkken çalışır ve uygulamanın yönettiği sunucu süreci çalışırken bekler. Dünya dosyalarını kopyalamadan önce dışarıdan çalışan süreçleri de durdurun.

`README.md`, `docs/USAGE.md`, `THIRD_PARTY_NOTICES.md` ve `RELEASE_READINESS.md` dosyalarına bakın. Proje MIT lisanslıdır. Bağımsız güvenlik denetimi yapıldığı iddia edilmemektedir.
