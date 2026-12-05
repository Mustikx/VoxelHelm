# Changelog

All notable changes to **VoxelHelm** (formerly MineServer Toolkit) are documented in this file.

## 1.0.0 — 2026-12-06

### Added & Rebranded
- Rebranded application, desktop window, CLI (`voxelhelm`, keeping `mst` compatibility alias), Electron packaging (`VoxelHelm Setup 1.0.0.exe` / `VoxelHelm 1.0.0.exe`), and data directory (`~/.voxelhelm`).
- Added non-destructive legacy migration (`src/migration.js`) copying schedules and transaction records from `~/.mineserver-toolkit` without overwriting newer files and retaining rollback support for legacy `.mst-backup-` files.
- Designed bespoke isometric SVG brand emblem and multi-resolution Windows icon (`build/icon.ico`, `src/assets/icon.png`).
- Redesigned full dark/light desktop workspace (`UI_DESIGN_SYSTEM.md`): hairline-divided layouts, `INFO`/`WARN`/`ERROR` console highlighting, full server lifecycle state tracking (`Starting`, `Running`, `Stopping`, `Stopped`, `Crashed`), Start-while-running lock, and responsive `%125`/`%150`/`%200` DPI layout.
- Added structured `server.properties` browser + typed editor (boolean toggles, enum dropdowns, bounded numeric fields) with localized key descriptions across English, Turkish, and Russian.
- Added real-sample CPU, Host RAM, and dedicated Managed Server RAM SVG history charts with time and scale axes (`0` synthetic data).
- Added native Windows graphical file and folder pickers (`choose` / `choose-file`) across Console, Doctor, Backups, and Remote views, plus local Ollama model listing (`ollama-models`).

### Security Hardening
- Enforced `fs.lstat` regular-file/no-symlink checks and stream byte caps across log diagnostics, environment detection, property reading, JAR inspection, and backup source roots.
- Replaced polynomial backtracking regex in diagnostic `missing-dependency` matching with bounded linear regex.
- Switched interactive browser launch (`--open`) to single-use expiring `?launch=` bootstrap exchanged for an `HttpOnly; SameSite=Strict` session cookie instead of exposing long-lived tokens on command-line arguments.
- Resolved `powershell.exe` and `rundll32.exe` via explicit Windows `SystemRoot\System32` paths, added Electron `devTools: false`, `will-redirect` guard, `setPermissionCheckHandler`, and CSP `object-src 'none'; form-action 'none'`.
- Added `redirect: 'error'` and 2 MiB response caps to Modrinth API calls, fixed archive decompression budget tracking to count actual decompressed bytes, and extended log redaction/ANSI/bidi stripping.

## 0.9.0-beta.3 — 2026-12-02
- Resolved Oracle Java launcher to its actual JVM for managed process metrics; verified Vanilla and Fabric lifecycle and stopped-server backup/restore locally.

## 0.9.0-beta.2
- Desktop navigation, visual hierarchy, dark theme, server selector, and status bar redesign.

## 0.9.0-beta.1
- Experimental beta with managed server CPU/RAM metrics, backed-up property editing, and log diagnostics. See git history for `0.5.2` and earlier.
