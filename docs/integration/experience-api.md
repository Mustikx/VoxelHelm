# VoxelHelm 2.0 — Experience API Integration Contract

Branch: `dev/v2-experience`
Router module: `src/experience-api.js` (hooked cleanly into `src/desktop.js` via `createExperienceRouter`)

## 1. Content Center (`src/content-providers.js`, `src/content-manager.js`)

| Action | Scope | Parameters | Returns |
| --- | --- | --- | --- |
| `content-search` | Global | `{ query, provider, contentType, loader, minecraftVersion, category, sort, offset, limit, apiKey? }` | `{ combined, providers: { modrinth, curseforge } }` |
| `content-details` | Global | `{ provider, projectId, loader?, minecraftVersion? }` | `{ details, versions }` |
| `content-changelog` | Global | `{ provider, projectId, versionId }` | `{ changelog }` |
| `content-context` | Selected server | `{}` | `{ serverDir, serverType, loader, minecraftVersion, levelName, installedIds, installedFiles }` |
| `content-plan` | Selected server | `{ requests: [{ provider, projectId, contentType, versionId? }] }` | `{ context, actions, warnings, conflicts, manualDownloads }` |
| `content-execute` | Selected server | `{ plan, createBackup?, backupDestination? }` | `{ opId }` (poll via `content-op-status`, cancel via `content-op-cancel`) |
| `content-op-status` | Global | `{ opId }` | `{ opId, status, progress, error, result }` |
| `content-op-cancel` | Global | `{ opId }` | `{ cancelled: true }` |
| `content-installed` | Selected server | `{}` | `{ context, items }` (`manual: true/false`, `enabled`, `pinned`) |
| `content-toggle` | Selected server | `{ contentType, filename, enabled }` | `{ filename, enabled }` |
| `content-remove` | Selected server | `{ contentType, filename, confirmed: true }` | `{ removed }` |
| `content-pin` | Selected server | `{ filename, pinned }` | `{ filename, pinned }` |
| `content-identify` | Selected server | `{ contentType, filename }` | `{ filename, sha512, match }` |
| `content-updates` | Selected server | `{}` | `{ context, updates }` |

### Core Integration Hooks Expected from `dev/v2-core`
- `backup(serverDir, destination)` from `src/core.js` is used for pre-install snapshots when `createBackup: true`.
- `inspectServer(serverDir)` from `src/inspect.js` is used for loader/version/mod detection.
- CurseForge API keys are **never embedded** in source; stored locally in `~/.voxelhelm/experience-settings.json` (`0o600`) or `VOXELHELM_CURSEFORGE_API_KEY`.
- CurseForge `allowModDistribution === false` items return `manualDownloads[]` with official website links.

## 2. Java & Server Creation (`src/java-manager.js`, `src/server-creator.js`)
- `java-discover`: `{ minecraftVersion? }` -> `{ installations, recommended }`
- `java-install`: `{ major: 8 | 11 | 17 | 21 }` -> downloads Adoptium Temurin JRE with SHA-256 verification.
- `java-get-server` / `java-set-server`: per-server Java runtime preference in `.voxelhelm-server.json`.
- `server-create`: `{ targetDir, name, distribution, minecraftVersion, memoryMb, properties, eulaAccepted }` (never auto-accepts EULA).
- `server-import`: `{ sourceDir, targetDir?, copy? }`
- `templates-list` / `templates-save`
- `modpack-inspect`: `{ archivePath }` (`.mrpack` and CurseForge `manifest.json`)

## 3. File & Player Management (`src/file-manager.js`, `src/nbt-reader.js`, `src/player-manager.js`)
- `files-list`, `files-read`, `files-write`, `files-create`, `files-rename`, `files-delete` (`confirmed: true`)
- `players-list`, `players-profile` (reads `stats`, `advancements`, and `playerdata/*.dat` via `nbt-reader.js`), `players-mutate`

## 4. Network, Sleep-Wake, Discord, SSH (`src/network-manager.js`, `src/discord-bridge.js`, `src/ssh-remote.js`)
- `proxy-inspect`, `proxy-upsert` (Velocity `velocity.toml` & BungeeCord `config.yml`)
- `sleep-status`, `sleep-start`, `sleep-stop` (Minecraft SLP + Login handshake wake trigger)
- `playit-status`, `playit-start` (`optedIn: true`), `playit-stop`
- `discord-status`, `discord-save`, `discord-test` (opt-in, secret-redacted)
- `ssh-exec` (OpenSSH `shell: false`, strict host/port/user/key validation)

## 5. Worlds, Scripting & AI (`src/world-manager.js`, `src/scripting-tools.js`, `src/ai-cloud.js`)
- `worlds-list`, `worlds-regions`, `worlds-region-delete` (`confirmed: true`, stopped server required)
- `scripts-list`, `scripts-save`, `scripts-delete` (`confirmed: true`), `scripts-run`
- `ai-cloud-advice` (explicit `cloudOptIn: true` + `redact()` before sending)
