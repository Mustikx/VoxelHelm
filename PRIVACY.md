# VoxelHelm Privacy Policy & Network Disclosure

**Effective Version:** `1.0.2`  
**License:** MIT License

VoxelHelm is a **local-first, offline-capable** desktop application for managing Minecraft Java Edition servers.

---

## 1. Zero Telemetry & Default-Offline Behavior

- VoxelHelm collects **no telemetry**, **no analytics**, **no crash reporting**, and **no usage metrics**.
- VoxelHelm performs **no automatic update checks** and, under default settings, makes **no background network connections** on startup or while idle.
- **Optional Integrations:** Integrations that are disabled by default (such as the Discord bridge, scheduled SSH/remote automation, or `playit.gg` tunnel) **may make periodic or persistent network connections after explicit user opt-in and configuration**.
- All server configurations, worlds, backups, rollback journals, and local logs stay on the user's machine.

## 2. Optional User-Initiated External Network Requests

External HTTPS/network requests occur **only** when explicitly initiated or opted into by the user:

| Feature / Module | Destination Host(s) | Data Sent | Opt-In / Trigger |
| --- | --- | --- | --- |
| **Content Center & Dependency Resolver** (`src/content-providers.js`, `src/modrinth.js`, `src/modrinth-candidates.js`, `src/dependency-resolver.js`) | `api.modrinth.com`, `cdn.modrinth.com` | Search query, Minecraft version, loader type, or file SHA-512 hash | User-initiated search/download/repair |
| **CurseForge Provider** (`src/content-providers.js`, `src/dependency-resolver.js`, `src/server-creator.js`) | `api.curseforge.com` | Search query / mod ID + user-supplied CurseForge API key | Only if user supplies own API key & searches/imports |
| **Mod Advisory Lookup (OSV.dev)** (`src/mod-security.js`) | `api.osv.dev` (`POST /v1/querybatch`) | Maven coordinates (`groupId:artifactId`, `version`) parsed from local `mods/*.jar` `META-INF/maven/*/*/pom.properties` | Requires `security.read` permission + explicit user scan action |
| **Server & Java Runtime Downloads** (`src/server-creator.js`, `src/java-manager.js`) | `piston-meta.mojang.com`, `fill.papermc.io`, `api.purpurmc.org`, `meta.fabricmc.net`, `meta.quiltmc.org`, `maven.quiltmc.org`, `files.minecraftforge.net`, `maven.minecraftforge.net`, `maven.neoforged.net`, `ci.md-5.net`, `api.adoptium.net` | Standard HTTPS GET requests (`User-Agent: VoxelHelm/1.0.2`, `credentials: 'omit'`) | User-initiated server creation or Java install |
| **Discord Bridge** (`src/discord-bridge.js`) | `discord.com` (`api/v10`) | Configured channel messages + user-supplied bot token | Disabled by default; explicit user configuration |
| **OpenSSH / Distributed Machines** | User-configured SSH hosts | Host-key-pinned SFTP/SSH commands | Disabled by default; explicit user enrollment |
| **playit.gg Tunnel** | User-installed `playit` binary | Tunnel configuration | Disabled by default; explicit user opt-in |
| **Local / Cloud AI Assistant** (`src/ai-cloud.js`) | Local `127.0.0.1:11434` (Ollama) or user-configured HTTPS endpoint (default `api.openai.com`) | Redacted diagnostic context (IPs, tokens, paths stripped) | Disabled by default; explicit session opt-in required |

## 3. Remote Web Dashboard

- **Disabled by default** and bound strictly to loopback (`127.0.0.1`) unless explicitly configured.
- LAN exposure requires a valid TLS certificate and private key (`TLS_REQUIRED`), scoped role credentials, and revocable tokens.

## 4. Credential Storage

Optional user-provided secrets (CurseForge API key, Discord bot token, Cloud AI key, remote tokens) are stored locally in the user's private VoxelHelm state directory (`~/.voxelhelm`) with restricted permissions and are redacted from logs, UI exports, and error messages.
