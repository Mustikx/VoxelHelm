# GitHub Publication Draft — VoxelHelm 1.0.2

Tag: `v1.0.2` (do not publish or create tag without explicit user approval)  
Release title: `VoxelHelm 1.0.2`

## English Release Notes

VoxelHelm **1.0.2 Stable** combines the full integrated Core, Sandbox Lab, and Experience feature set (35 feature groups across 18 localized views) on Windows x64 with full v1.0.1 backward compatibility.

### Highlights
- **35 Integrated Feature Groups:** Unified Modrinth/CurseForge Content Store, one-click Mojang/PaperMC Fill v3/modpack installer & migrator, Sandbox Lab (cloning, offline/online dependency repair, per-trial subset isolation, isolated boot verification gate, mandatory-backup transactional deployment), file/NBT/player/world editors, empty-server idle sleep/wake proxy, durable automation, OSV scans, pinned TLS plugins, SSH profiles, Docker management, and opt-in AI troubleshooting.
- **Security Hardening:** Lossless `BigInt` Windows deployment journals, explicit Minecraft EULA gate, mandatory verified pre-deploy backups, server-side `planId`/`resolutionId` authority + JAR metadata validation, prospective `statfs` quota enforcement, unified operation locking, and TLS-enforced optional remote management UI with session revocation.
- **Verification:** `414` sequential tests (`410` pass, `0` fail, `4` Windows symlink privilege skips), live Vanilla MC sleep/wake E2E, live PaperMC/Modrinth HTTPS, live Chrome TR/EN/RU checks, and packaged NSIS + Portable CDP smoke verification.

### Artifacts & Checksums (`1.0.2`, Unsigned)
- `VoxelHelm-v1.0.2-Setup-x64.exe` (`122,954,697` bytes, **unsigned**) — SHA-256: `89f8dec88d009645240cdfb3bbacd1b9ca868df4bda93ddbb62303fa0584c610`
- `VoxelHelm-v1.0.2-Portable-x64.exe` (`377,430,561` bytes, **unsigned**) — SHA-256: `f8175e3e14f555216228a85c6b93d51c003fb6e22c47fbfd0a6d01236d17abed`
- `SHA256SUMS.txt` — SHA-256 digests for verification before launch.

> Live Docker daemon, remote SSH peer, CurseForge key, Discord token, playit binary, and live AI endpoints remain **BLOCKED** pending external runtime/credentials. Windows executables are **unsigned** (SignPath Foundation acceptance is **pending**; see [`CODE_SIGNING_POLICY.md`](../CODE_SIGNING_POLICY.md) and [`PRIVACY.md`](../PRIVACY.md)). MIT-licensed; not an official Minecraft product.

---

## Türkçe Sürüm Notları

**VoxelHelm 1.0.2 Kararlı**, v1.0.1 geriye dönük uyumluluğunu koruyarak tüm 35 Çekirdek, Sandbox Lab ve Deneyim özelliğini Windows x64 üzerinde tek bir yerel uygulamada birleştirir (`TR/EN/RU`). Yürütülebilir dosyalar **imzasızdır**; çalıştırmadan önce `SHA256SUMS.txt` ile SHA-256 doğrulaması yapın. Canlı Docker, harici SSH, CurseForge/Discord anahtarları ve `playit` harici önkoşullar nedeniyle yerel makinede `BLOCKED` durumundadır.
