# Using VoxelHelm

## 1. Start and stop a server

1. Install the Java version required by your Minecraft server. Set `JAVA_HOME` to that Java installation before opening VoxelHelm if your system has multiple Java versions.
2. Use **Browse** in the top bar to select a folder containing a trusted server `.jar` file, then choose **Open server**.
3. Open **Console**, select the server `.jar`, and click **Start**.
4. Read Mojang's Minecraft EULA (`eula.txt`) and accept it yourself if you agree to its terms. Wait for status **Running** before sending console commands.
5. Use **Stop** (or type `stop`) and wait for **Stopped** before closing VoxelHelm or copying world files.

## 2. Monitor performance and diagnose issues

- **Console:** `INFO`, `WARN`, and `ERROR` lines are visually separated. Use `Copy` to copy visible output or `Clear view` to reset only the local viewport without deleting log files.
- **Performance:** Displays live managed server CPU/RAM, host CPU/RAM, and time-indexed SVG history charts collected solely from real active session samples. When a managed server running `spark` is active, click **Measure with spark** for 1-minute TPS and median/p95 MSPT, then preview conservative distance recommendations if needed.
- **Server doctor:** Inspects `logs/latest.log` or a chosen crash report offline while redacting IPs and common credential tokens. Preview and confirm safe view/simulation distance repairs while the server is stopped.
- **Mods & compatibility:** Lists top-level and nested JAR metadata, runs user-requested Modrinth SHA-512 hash or search queries, and highlights metadata dependency conflicts or client-only Fabric mods.

## 3. Configure `server.properties` safely

- Browse existing settings in **Configuration** or filter by key/value.
- Controls adapt automatically to boolean switches, choice dropdowns (`difficulty`, `gamemode`, `level-type`), bounded integers (`view-distance`, `simulation-distance`, `max-players`, `server-port`), or text values with localized descriptions.
- Saving creates a backup file first and records rollback metadata under `~/.voxelhelm/transactions`. Use **Undo** while the server is stopped to restore a previous verified version (including legacy `.mst-backup-` files migrated from `~/.mineserver-toolkit`).

## 4. Back up and restore

- Stop **all** processes accessing the world folder before creating a backup or restoring.
- Choose a **new** folder outside the server directory (`Backup`), or select an existing completed backup folder as **Source** and a new unused folder as **Destination** (`Restore`). Every file is verified via SHA-256.
- **Automatic backups** run only while VoxelHelm is open with that server folder selected and defer while VoxelHelm's managed server process is running.

## 5. Remote servers (OpenSSH) and optional local AI

- **Remote servers** requires Windows OpenSSH Client (`ssh.exe` / `sftp.exe`), key-based authentication, and a pre-verified `known_hosts` file. Never disable host key verification.
- **Local AI assistant** requires Ollama running locally on `127.0.0.1:11434`. When enabled for a session, installed local models are listed automatically; only your submitted excerpt (best-effort redacted) is sent locally.
