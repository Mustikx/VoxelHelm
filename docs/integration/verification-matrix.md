# VoxelHelm 2.0 — Feature-by-Feature Verification Matrix

Branch: `dev/v2-experience`
Note: Mocked integrations are explicitly marked `Unit/Mocked` and are **not** claimed as live-environment verified.

| # | Feature Group | Implementation | Verification Scope | Status |
| --- | --- | --- | --- | --- |
| 1 | Integrated file manager & editor | `src/file-manager.js`, `v2-views.js` | Path traversal, Windows reserved names, >2 MiB guard, CRUD, atomic writes | **Verified (Real FS + Router E2E)** |
| 2 | Unified Modrinth & CurseForge Content Center | `src/content-providers.js`, `src/content-manager.js`, `v2-views.js` | Live Modrinth search, dependency resolution, SHA-512 download, toggle/remove; CurseForge search/plan/manual-link/429 retry | **Modrinth: Live E2E Verified**; **CurseForge: Unit/Mocked (requires user API key)** |
| 3 | Player profiles, stats & NBT inventory | `src/player-manager.js`, `src/nbt-reader.js` | Real gzipped NBT `playerdata/*.dat`, `stats/*.json`, `advancements/*.json`, whitelist/op/ban mutations | **Verified (Real FS + Binary NBT)** |
| 4 | Empty-server sleep & connection-triggered wake | `src/network-manager.js`, `src/desktop.js` | Real TCP localhost SLP 0x00 ping + Login handshake waking real child process | **Live Local TCP/Process Verified** |
| 5 | Discord bot, notifications & bidirectional chat | `src/discord-bridge.js` | Webhook URL validation, secret redaction, chat line parsing, mocked HTTP relay | **Unit/Mocked (no live Discord token)** |
| 6 | Velocity & BungeeCord network management | `src/network-manager.js` | Real `velocity.toml` & `config.yml` parsing and backend upsert | **Verified (Real Config Files)** |
| 7 | Secure responsive web dashboard | `src/desktop.js`, `src/experience-api.js`, `src/ui/` | Loopback HTTP, Host/Origin/CSP/token auth, opt-in setting | **Live HTTP E2E Verified** |
| 8 | Integrated authenticated SSH terminal | `src/ssh-remote.js` | Strict host/port/user/key validation, `shell: false` | **Unit Verified (no live SSH server)** |
| 9 | Automatic Java installation & version selection | `src/java-manager.js`, `src/desktop.js` | Real local Java discovery + MC version mapping + startup preference; Adoptium download | **Local Discovery: Live Verified**; **Adoptium Download: Unit/Guard Verified** |
| 10 | One-click server creation & import | `src/server-creator.js` | Vanilla/Paper/Purpur/Folia/Fabric/Quilt/Forge/NeoForge/Velocity/BungeeCord + EULA guard | **Paper/Purpur/Quilt/Forge/NeoForge: Unit/Mocked** |
| 11 | Optional playit.gg integration | `src/network-manager.js` | Explicit opt-in gate (`optedIn: true`), `shell: false` | **Unit Verified (no live playit binary)** |
| 12 | Modpack import & version migration | `src/server-creator.js` | Real `.mrpack` extraction (`overrides/` + `server-overrides/`), Zip Slip rejection, SHA-512 verification, `migrateServerVersion` | **Verified (Real ZIP + Mocked CDN)** |
| 13 | Integrated scripting workspace & automation | `src/scripting-tools.js` | Script CRUD, command sanitization, execution | **Verified (Real FS)** |
| 14 | Server migration wizard | `src/server-creator.js` | `importExistingServer` & `migrateServerVersion` with pre-migration `backup()` | **Verified (Real FS)** |
| 15 | World, NBT & chunk management | `src/world-manager.js`, `src/nbt-reader.js` | Real `level.dat` NBT + `.mca` region header chunk counting + guarded delete | **Verified (Real Binary Files)** |
| 16 | Reusable server templates | `src/server-creator.js` | Built-in + custom template persistence | **Verified (Real FS)** |
| 17 | Local Ollama & optional cloud AI assistant | `src/ai.js`, `src/ai-cloud.js` | Opt-in gate + `redact()` secret stripping | **Unit/Mocked (no live AI endpoint)** |
| 18 | 18-section UI/UX & TR/EN/RU localization | `src/ui/index.html`, `src/ui/strings.js`, `src/ui/v2-views.js` | All 18 nav/view sections present, 100% TR/EN/RU key parity, zero `innerHTML`/unsafe sinks | **Verified (Automated DOM & Static Audit)** |
