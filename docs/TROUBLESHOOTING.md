# VoxelHelm — Troubleshooting Guide

## Server fails to start or immediately shows `Crashed`

- **Java not found / `UnsupportedClassVersionError`:** Install the Java version required by your Minecraft version (for modern Minecraft 1.20.5+/1.21+/26.x, Java 21 or 25 is usually required; older 1.16.5 servers often need Java 8 or 16). Point `JAVA_HOME` to the target JDK/JRE before starting VoxelHelm.
- **`You need to agree to the EULA`:** Open `eula.txt` in your server folder, read the Minecraft EULA, and set `eula=true` only if you agree. VoxelHelm intentionally never alters `eula.txt` automatically.
- **`FAILED TO BIND TO PORT` / `Address already in use`:** Another server or application is already using `server-port` (default `25565`). Stop the conflicting process or change `server-port` in **Configuration**.
- **Corrupt or missing `.jar`:** Re-select a valid server JAR from the **Console** dropdown or re-download from the official server/loader project.

## Performance charts stay empty or show "Server stopped"

- VoxelHelm never fabricates telemetry. Host charts appear after 2 real polling cycles (~6 seconds). Managed Server RAM & CPU graphs appear only once the server is launched through VoxelHelm and `>= 2` active process samples are collected.

## Backups or configuration edits are blocked

- Stop the managed server before editing `server.properties`, applying repairs/tuning, backing up, or restoring.
- Ensure backup/restore destination folders **do not already exist** and are **strictly outside** the server directory.
- Symlinks and Windows directory junctions inside server or backup trees are intentionally blocked for data safety.

## Remote SSH / SFTP errors

- Confirm OpenSSH Client is installed (`%SystemRoot%\System32\OpenSSH\ssh.exe` and `sftp.exe`).
- Ensure the target server's public host key is already in your `known_hosts` file (`ssh-keyscan` verified independently before trusting) and public-key authentication is configured.

## Local Ollama assistant shows unavailable

- Verify Ollama is installed and serving locally on `127.0.0.1:11434`. Remote/cloud models are blocked by policy; click **Refresh** in the AI panel after starting Ollama.
