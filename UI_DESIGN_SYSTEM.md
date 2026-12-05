# VoxelHelm — Desktop UI Design System & Architecture

> Applies to: VoxelHelm (formerly MineServer Toolkit) Windows Desktop (`Electron` + local web UI served by `src/desktop.js`)
> Reference Inspiration: **GitHub Desktop** (workspace discipline & 1px borders), **JetBrains New UI** (dense desktop hierarchy, vector SVG icons, 28px status strip), **Crafty Controller** (server operational summary), **Pterodactyl** (console-first terminal & resource rail)

---

## 1. Design Philosophy & Desktop Principles

1. **Tool First, Zero Marketing Fluff:** Every pixel serves server diagnostics, safe configuration, lifecycle control, backup discipline, or remote operations. No hero banners, decorative illustrations, blur/glassmorphism, neon glows, or continuous ambient animations.
2. **Flat Surfaces Separated by Crisp `1px` Hairlines:** Depth comes from deliberate tonal stepping (`#141619` -> `#1B1E22` -> `#22262B`) and crisp `1px solid #343A40` borders — never heavy drop shadows or cards nested inside cards.
3. **Calm Default, Semantic Signal Only When Earned:** Neutral slate-charcoal dominates 95% of the viewport. Accent `#579B78` highlights only primary actions, active navigation focus, and healthy running status. Amber and red appear solely for actionable warnings, overloaded metrics, destructive actions, and errors.
4. **Honesty Over Fake Telemetry:** Unknown metrics display crisp muted dashes (`—`), JAR-name guesses state their evidence explicitly, and no synthetic graphs, fake TPS numbers, or disabled placeholder buttons exist.
5. **Windows Desktop Ergonomics (100%, 125%, 150% DPI):** Designed for `1280×720`, `1366×768`, and `1920×1080` displays as well as 125%–150% Windows DPI scaling (`~853×480` effective viewport at 150% on `1280×720`) with zero horizontal scroll overflow and legible `>= 12px` functional UI text.

---

## 2. Color Tokens

### Dark Theme (Default)
| Token | Hex | Role |
|---|---|---|
| `--bg-app` | `#141619` | Main canvas / workspace background |
| `--bg-sidebar` | `#1B1E22` | Navigation sidebar, top workspace bar, status footer |
| `--bg-surface` | `#22262B` | Elevated structural panels, inputs, table headers, modals |
| `--bg-surface-hover` | `#282D33` | Interactive row / control hover state |
| `--bg-terminal` | `#0F1114` | Live console viewport & diagnostic log excerpts |
| `--border` | `#343A40` | Primary structural 1px borders & dividers |
| `--border-subtle` | `#292E33` | Inner table row separators |
| `--accent` | `#579B78` | Primary CTA fill, active indicator bar, running state |
| `--accent-hover` | `#64AB86` | Primary button hover |
| `--accent-soft` | `rgba(87, 155, 120, 0.14)` | Selected nav tint & subtle active badge background |
| `--accent-text` | `#84C9A4` | Accessible green text on dark surfaces (AA+ contrast) |
| `--text-primary` | `#E5E7EB` | Headings, values, body copy (`> 11:1` on `--bg-app`) |
| `--text-secondary` | `#9CA3AF` | Field labels, helper descriptions, timestamps (`> 5.5:1`) |
| `--text-muted` | `#6E7681` | Muted placeholders, inactive dashes, section captions |
| `--warn` | `#D4A14B` | Warnings, moderate lag, cautious repair notices |
| `--warn-soft` | `rgba(212, 161, 75, 0.14)` | Warning pill tint |
| `--danger` | `#D96B6B` | Errors, crash traces, stop/restore confirmations |
| `--danger-soft` | `rgba(217, 107, 107, 0.14)` | Error pill & banner tint |
| `--focus-ring` | `#6FB691` | `2px` high-visibility keyboard `:focus-visible` outline |

### Light Theme (`[data-theme="light"]`)
- `--bg-app: #F6F7F9`, `--bg-sidebar: #ECEFF2`, `--bg-surface: #FFFFFF`, `--bg-surface-hover: #F1F4F7`, `--bg-terminal: #141619` (terminal stays high-contrast dark for Minecraft log legibility)
- `--border: #D0D7DE`, `--border-subtle: #E2E7EC`
- `--accent: #2E7D57`, `--accent-hover: #256647`, `--accent-text: #1F6040`
- `--text-primary: #1B2026`, `--text-secondary: #4E5966`, `--text-muted: #768390`

---

## 3. Typography & Spacing Scale

- **UI Font Stack:** `"Segoe UI", system-ui, -apple-system, sans-serif`
- **Monospace Stack (Paths, Logs, JARs, Versions, Console):** `"Cascadia Mono", Consolas, "Courier New", monospace`
- **Type Scale:**
  - Page Heading (`h1`): `18px`, weight `600`, tracking `-0.01em`
  - Section Heading (`h2`): `13px`, weight `600`, text-primary
  - Group Eyebrow / Table Header: `11px`, weight `600`, uppercase, `0.06em` letter-spacing, `--text-secondary`
  - Body / Form Controls: `13px`, weight `400`, line-height `1.45`
  - Dense Table / Meta: `12px`, `font-variant-numeric: tabular-nums` for percentages, CPU/RAM, MSPT, TPS, timestamps
  - Terminal Log Text: `12.5px` monospace, line-height `1.5`, crisp line-wrapping (`overflow-wrap: anywhere`)
- **Spacing Scale:** `4px`, `8px`, `12px`, `16px`, `24px`
- **Border Radius:**
  - Buttons, inputs, small badges, nav rows: `4px`
  - Panels, terminal frame, dialogs: `6px`
  - Status dots: `999px`

---

## 4. Layout Grid & Navigation Architecture

```
+-------------------------------------------------------------------------+
| Workspace Bar (52px): [Selected Server Identity & Path] [Folder/Browse/Open] |
+-----------------+-------------------------------------------------------+
| Sidebar (224px) | Notice Banner (dismissible inline status when active) |
| - Server        |-------------------------------------------------------|
|   Overview      | Main Scrollable Workspace                             |
|   Console       |   Page Header (Title + concise purpose + Page Actions)|
|   Performance   |   Structured Grid / Split Panels / Tables             |
| - Diagnostics   |                                                       |
|   Doctor        |                                                       |
|   Mods          |                                                       |
|   Compatibility |                                                       |
| - Operations    |                                                       |
|   Configuration |                                                       |
|   Backups       |                                                       |
|   Remote        |                                                       |
| [Settings]      |                                                       |
+-----------------+-------------------------------------------------------+
| Status Strip (28px): ● Status · Active Loader/Server | Backend · Locale |
+-------------------------------------------------------------------------+
```

- **Collapsible Sidebar:** `224px` expanded, `56px` icon-only collapsed (`#collapse` toggle with accessible `aria-expanded`), smoothly fitting smaller viewports (`< 960px` automatically tightens sidebar/gaps; responsive multi-column grids drop to `1fr` cleanly).
- **Single Source of Truth Top Bar:** Eliminates duplicate path text. When a server folder is active, the left identity chip displays server type/folder name + single truncated monospace path (with full path `title` tooltip + active indicator dot), while the right action cluster houses the path input, Browse button, Open button, and quick Refresh button cleanly aligned in one horizontal bar.

---

## 5. Screen Specifications (Mapped 1:1 to Existing Capabilities)

1. **Overview (`Genel bakış`):**
   - Empty state: Structured welcome panel explaining offline-safe inspection + primary action to pick or paste a server directory (no dead status text).
   - Loaded state:
     - 4-column top operational strip: Server State (`Stopped/Running`), Detected Platform (`Fabric/Paper/Vanilla/...`), Managed CPU, Managed RAM.
     - 2-column workspace (`minmax(0, 1.4fr) minmax(260px, 0.9fr)`):
       - **Left:** **Environment & Evidence Table** (Server type + verification note, Java version/path in monospace, Minecraft version, Loader version, Top-level JARs) + **Quick Health Summary** (Counts of installed mods/JARs, compatibility findings, recent log analysis status).
       - **Right:** **Quick Actions** panel (Open Console, Analyze `latest.log`, Inspect Compatibility, Edit `server.properties`, Create Backup) cleanly navigating or invoking real workflows.
2. **Console (`Sunucu konsolu`):** Pterodactyl-inspired workspace:
   - Control strip: Launch JAR selector, Primary `Start`, Secondary `Restart`, Danger-outline `Stop`, plus live status badge.
   - 2-column split (`1fr` + `250px` inspector rail on desktop; stacked on compact screens):
     - **Left:** Dedicated dark `#0F1114` terminal enclosure with utility strip (`Live Output` + buffer line count + `Auto-scroll` checkbox + `Copy` + `Clear view`), scrollable `<pre id="console">`, and `$`-prefixed `#command` bar + `Send`.
     - **Right:** Real-time Resource & Runtime Rail (Status, Selected JAR, Managed CPU bar + value, Managed RAM bar + value, Host CPU, Host RAM).
3. **Doctor (`Sunucu doktoru`):**
   - Header CTA `Analyze latest.log` + compact file path bar `Analyze file`.
   - Structured **Diagnostic Findings** list: severity dot/pill + confidence level + clear title + corrective guidance + monospace log evidence box (`Line N: ...`).
   - 2-column bottom grid: **Safe Automatic Repair** (scan properties, preview `before -> after` changes table, confirm-guarded Apply button) + **Local AI Assistant (Ollama)** cleanly gated inside a toggleable surface panel.
4. **Mods & Plugins (`Modlar ve eklentiler`):**
   - Clean client-side filter input (`Filter installed mods/files...`) + count badge + 2-column split (or stacked when zoomed):
     - **Installed Inventory Table:** Filename / Mod ID + version badge + loader/nested indicator + right-aligned `Modrinth SHA-512` lookup button (only for inspectable top-level archive JARs).
     - **Modrinth Search & Compatibility Check Panel:** Query, MC version filter, loader filter, Search CTA, structured results grid.
5. **Compatibility (`Uyumluluk analizi`):**
   - Summary bar with real breakdown (`Possible Issues`, `Informational`) + instant severity filter pills (`All`, `Warnings`, `Info`).
   - Structured bordered findings list with clear severity badge, involved mod(s), required version range, and localized reason.
6. **Performance (`Performans`):**
   - 4-column live usage grid with linear percentage fill bars (`Managed CPU`, `Managed RAM`, `Host CPU`, `Host RAM` in tabular monospace).
   - 2-column workspace: **Spark TPS / MSPT Profiler** (`TPS 1m`, `Median MSPT`, `p95 MSPT`, `Measure with spark`, backend footprint) + **Performance Tuning Review** (`Review suggestion` + `Apply` confirmation).
7. **Configuration (`Yapılandırma`):**
   - 2-column desktop workspace (`minmax(280px, 1fr) minmax(320px, 1.3fr)`):
     - **Property Editor:** Property key + quick common property helper chips (`motd`, `max-players`, `view-distance`, `simulation-distance`, `difficulty`, `pvp`), new value, `Save property` CTA with backup assurance note.
     - **Change History & Rollback Table:** Refresh CTA, clean timestamped history rows showing key, change summary, and `Undo` button guarded by in-app confirmation modal.
8. **Backups (`Yedekleme`):**
   - Balanced 2-column layout fitting cleanly at `1280×720`: **Manual Backup & Restore** (Create new backup / Restore into new folder) on left, **Automatic Schedule** (outside destination, interval minutes, enable/disable toggle, current status indicator) on right.
9. **Remote Servers (`Uzak sunucular`):**
   - Clean 2-column layout: **SSH Target & Authentication** (2-column compact field pairs for Host/Port, User/Service, optional `known_hosts` & identity key) + **SFTP File Ops & Systemd Control** + terminal-styled monospace output box (`#remoteOutput`).
10. **Settings (`Ayarlar`):**
    - Clean preference rows (Language `en`/`tr`/`ru`, Theme Dark/Light with explicit descriptive toggle) + **Application & Security Architecture** summary card (version `1.0.0`, localhost loopback, `contextIsolation`, offline-first guarantee).

---

## 6. Interactive Safety & Feedback Patterns

- **Brand Identity & Windows Packaging:** Bespoke beveled voxel/server-rack + terminal chevron SVG emblem rendered cleanly into the sidebar brand header and multi-resolution (`16px`–`256px`) [icon.ico](build/icon.ico) / [icon.png](src/assets/icon.png).
- **Structured Configuration Editor:** Reads `server.properties` via symlink-safe `properties-read`, exposes a live filterable key/value browser, and renders typed native controls (`true`/`false` segmented switch, `difficulty`/`gamemode`/`level-type` dropdowns, bounded numeric inputs, and text fields) wired to transaction-backed `property` saves and rollbacks.
- **Honest Resource History Charts:** Performance renders inline CSS-styled SVG line charts strictly from observed session `poll()` samples (`perfHistory`), displaying explicit empty/stopped states rather than synthetic curves.
- **In-App Confirmation Modal (`<dialog id="confirmDialog">`):** Replaces jarring browser-native `window.confirm()` dialogs for server Stop/Restart, Repair Apply, Performance Tuning Apply, Backup Restore, Property Undo, Schedule Disable, and Remote Service control. Supports `Escape`, Focus Trap via native `<dialog>.showModal()`, Enter/Space keyboard semantics, and preserves every warning message across all 3 locales.
- **Non-Intrusive Notice Banner (`#notice`):** Compact contextual status strip above workspace content with semantic tone (`info`, `warn`, `danger`, `success`) and an explicit Dismiss (`×`) button.
- **CSP & Security Compliance:** Strictly compatible with `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'`: zero inline scripts, zero inline `style="..."` markup attributes, zero external CDNs or fonts. All SVG icons are local DOM symbols/markup; all text insertion uses `.textContent` (never unsafe HTML concatenation for dynamic/log/server strings).
