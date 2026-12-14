# VoxelHelm Linux & Headless Server Setup Guide

VoxelHelm `1.1.0` supports full headless operation on Linux (`x64` and `ARM64` / `aarch64`), Windows, and macOS without requiring Electron or a graphical desktop environment.

---

## 1. Prerequisites & Linux Dependencies

### Runtime Requirements
- **Node.js `>=24.0.0`** (tested on Node 24 LTS & 26)
- **Java Runtime**: VoxelHelm can automatically discover `/usr/lib/jvm`, `/usr/lib64/jvm`, `/usr/java`, `/opt/java`, `/opt/jdk`, and `$HOME/.sdkman/candidates/java`, or download Temurin JRE `.tar.gz` (`linux/x64` or `linux/aarch64`) via `voxelhelm java-install 21`.

### Installing Node.js 24 & System Dependencies

**Ubuntu / Debian:**
```bash
sudo apt-get update && sudo apt-get install -y ca-certificates curl openjdk-21-jre-headless
# Install Node 24 LTS via NodeSource or nvm, then verify:
node -v
```

**Fedora / RHEL-compatible:**
```bash
sudo dnf install -y ca-certificates java-21-openjdk-headless nodejs
```

---

## 2. Headless Web Panel Mode

Start VoxelHelm without Electron on loopback (`127.0.0.1`) with a persistent data directory (`--data-dir` or `VOXELHELM_DATA_DIR`):

```bash
VOXELHELM_DATA_DIR=/var/lib/voxelhelm \
VOXELHELM_PORT=48721 \
  node src/desktop.js --headless --port=48721 --data-dir=/var/lib/voxelhelm
```

Or via the CLI wrapper:
```bash
voxelhelm --data-dir /var/lib/voxelhelm headless --port 48721
```

### Security Model & Token Handling
- By default, `--headless` binds **strictly to `127.0.0.1`** and refuses `--host=0.0.0.0`.
- The session URL with owner token is written with `0600` permissions to `<VOXELHELM_DATA_DIR>/headless-url.txt` instead of being printed to system logs (pass `--print-token` only when interactive stdout printing is desired).
- Repeated authentication failures trigger rate limiting (`HTTP 429` after 10 bad attempts in 60s).
- Health & OpenMetrics probes on loopback:
  - `voxelhelm health-check http://127.0.0.1:48721/healthz`
  - `curl -s http://127.0.0.1:48721/metrics`

### Remote Access over HTTPS TLS (Opt-In Only)
1. Forward the panel safely over an **SSH tunnel** for single-admin management:
   ```bash
   ssh -L 48721:127.0.0.1:48721 user@your-vps
   ```
2. Or enable **Remote Web Dashboard** inside **Security**, supplying verified TLS PEM certificate & private key files and selecting the scoped role (`viewer`, `operator`, or `administrator`) with token TTL and instant revocation. Non-loopback plaintext HTTP is rejected (`TLS_REQUIRED`).

---

## 3. Terminal CLI Commands (No Browser Required)

```bash
voxelhelm --data-dir /var/lib/voxelhelm java-list
voxelhelm --data-dir /var/lib/voxelhelm java-install 21
voxelhelm create /opt/minecraft/survival paper 1.21.4 --eula
voxelhelm doctor /opt/minecraft/survival
voxelhelm jvm-memory 20 15
voxelhelm backup /opt/minecraft/survival /var/backups/mc-snap-1
voxelhelm verify-backup /var/backups/mc-snap-1
voxelhelm run /opt/minecraft/survival paper.jar
```

---

## 4. Hardened systemd Service Deployment

A ready-to-use least-privilege unit file is provided at [`deploy/systemd/voxelhelm.service`](../deploy/systemd/voxelhelm.service):

```bash
sudo useradd --system --home-dir /var/lib/voxelhelm --shell /usr/sbin/nologin voxelhelm
sudo mkdir -p /opt/voxelhelm /var/lib/voxelhelm /opt/minecraft
sudo chown -R voxelhelm:voxelhelm /var/lib/voxelhelm /opt/minecraft
sudo cp deploy/systemd/voxelhelm.service /etc/systemd/system/voxelhelm.service
sudo systemctl daemon-reload
sudo systemctl enable --now voxelhelm.service
sudo systemctl status voxelhelm.service
```

Look up the one-time owner session URL cleanly from the `0600` state file:
```bash
sudo cat /var/lib/voxelhelm/headless-url.txt
```

### Graceful Shutdown & Restart Recovery
- `SIGTERM` stops the active Minecraft child gracefully (`stop` stdin -> bounded timeout -> cleanup), flushes durable journals/schedules/benchmarks, closes keep-alive sockets, and releases world/server locks.
- On restart, VoxelHelm automatically restores the previously selected server from `<VOXELHELM_DATA_DIR>/desktop-state.json` (only if it remains a valid non-symlink directory) and resumes configured backup schedules and health monitoring.

---

## 5. Docker & Docker Compose Deployment

Multi-arch container definitions (`linux/x64` & `linux/arm64`) are included in [`Dockerfile`](../Dockerfile) and [`docker-compose.yml`](../docker-compose.yml):

```bash
docker compose up -d --build
docker compose ps
```

- Runs as non-root `voxelhelm` user with `no-new-privileges:true`.
- Exposes port strictly on `127.0.0.1:48721` (put TLS reverse proxy such as Caddy or Nginx in front if exposing externally).
- Built-in `HEALTHCHECK` runs `node src/cli.js health-check http://127.0.0.1:48721/healthz`.
