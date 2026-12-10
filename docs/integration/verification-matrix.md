# VoxelHelm 2.0 — Feature-by-Feature Verification Matrix (Audit Remediation Pass)

Branch: `dev/v2-experience`
Policy: Real E2E, Unit/Mocked, Static Checks, and Blocked external verifications are strictly separated.

| # | Feature Group | Implementation | Verification Scope & Evidence | Status |
| --- | --- | --- | --- | --- |
| 1 | Integrated file manager & editor | `src/file-manager.js`, `v2-views.js` | Real FS CRUD, path traversal, Windows reserved names (`CON`/`NUL`), symlink/junction blocks, >2 MiB cap, confirmation gate | **Real FS + Router E2E Verified** |
| 2 | Unified Modrinth & CurseForge Content Center | `src/content-providers.js`, `src/content-manager.js`, `src/experience-api.js`, `src/operation-lock.js` | Server-bound `planId` (wrong-session & wrong-server rejected), immediate pre-promotion revalidation (state/auth/context/paths), shared operation lock, backup-before-install + `verifyBackup`, rollback recovery preservation; live Modrinth download/install/toggle/remove | **Modrinth: Live E2E Verified**; **CurseForge: BLOCKED (no live API key; Unit/Mocked verified)** |
| 3 | Player profiles, stats & NBT inventory | `src/player-manager.js`, `src/nbt-reader.js` | Real gzipped NBT `playerdata/*.dat`, `stats/*.json`, `advancements/*.json`, whitelist/op/ban mutations | **Real FS + Binary NBT Verified** |
| 4 | Empty-server sleep & connection-triggered wake | `src/network-manager.js`, `src/desktop.js` | Real TCP SLP ping + Login handshake waking real Mojang Vanilla 1.16.5 Java 8 server (`Done!`) + idle-sleep monitor awaiting child exit before proxy | **Live Real MC Server E2E Verified** |
| 5 | Discord bot, notifications & bidirectional chat | `src/discord-bridge.js`, `src/desktop.js`, `src/experience-api.js` | Console line/state hooks, automatic polling with `allowedUserIds` auth & rate limiter (5/10s), webhook validation, secret redaction | **BLOCKED (no live Discord token; Unit/Hook Verified)** |
| 6 | Velocity & BungeeCord network management | `src/network-manager.js` | Real `velocity.toml` & `config.yml` parsing and backend upsert | **Real Config File Verified** |
| 7 | Secure responsive web dashboard | `src/desktop.js`, `src/experience-api.js`, `src/ui/` | Loopback HTTP + real opt-in authenticated remote HTTP listener (`remoteServer`, 403 unauth, Bearer/token auth), Host/Origin/CSP | **Live HTTP + Remote Listener E2E Verified** |
| 8 | Integrated authenticated SSH terminal | `src/ssh-remote.js` | Strict host/port/user/key validation, `shell: false` | **BLOCKED (no live SSH target; Unit Verified)** |
| 9 | Automatic Java installation & version selection | `src/java-manager.js`, `src/desktop.js` | Real local Java 8 discovery (`1.8.0_511`) + per-server Java preference on startup; Adoptium download | **Local Discovery: Live Verified**; **Adoptium Download: Unit/Guard Verified** |
| 10 | One-click server creation & import | `src/server-creator.js` | Live Mojang Vanilla `1.16.5` download/boot + live PaperMC Fill v3 (`fill.papermc.io/v3`) SHA-256 build resolution; Forge/NeoForge/Quilt/Purpur mocked | **Vanilla & PaperMC Fill v3: Live Verified**; **Others: Unit/Mocked** |
| 11 | Optional playit.gg integration | `src/network-manager.js` | Explicit opt-in gate (`optedIn: true`), `shell: false` | **BLOCKED (no playit binary; Unit Verified)** |
| 12 | Modpack import & version migration | `src/server-creator.js` | Transactional `promoteStagedTree` with original-file preservation, mid-promotion rollback + recovery record, Zip Slip rejection, SHA-512 verification | **Real ZIP + Transactional Promotion Verified** |
| 13 | Integrated scripting workspace & automation | `src/scripting-tools.js` | Real FS script CRUD, command sanitization, execution | **Real FS Verified** |
| 14 | Server migration wizard | `src/server-creator.js` | `importExistingServer` & `migrateServerVersion` with `verifyBackup` | **Real FS Verified** |
| 15 | World, NBT & chunk management | `src/world-manager.js`, `src/nbt-reader.js` | Real `level.dat` NBT + `.mca` region header chunk counting + guarded delete | **Real Binary File Verified** |
| 16 | Reusable server templates | `src/server-creator.js` | Built-in + custom template persistence | **Real FS Verified** |
| 17 | Local Ollama & optional cloud AI assistant | `src/ai.js`, `src/ai-cloud.js` | Opt-in gate + `redact()` secret stripping | **BLOCKED (no live AI key/endpoint; Unit/Mocked Verified)** |
| 18 | 18-section UI/UX & TR/EN/RU localization | `src/ui/index.html`, `src/ui/strings.js`, `src/ui/v2-views.js` | All 18 nav/view sections present, 100% TR/EN/RU key parity, real headless Chrome rendered language switching (`tr`->`en`->`ru`), zero `innerHTML`/unsafe sinks | **Live Headless Chrome + Static Audit Verified** |
