import net from 'node:net';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import YAML from 'yaml';

export async function inspectProxyConfig(serverDir) {
  const velocityPath = path.join(serverDir, 'velocity.toml');
  const bungeePath = path.join(serverDir, 'config.yml');

  try {
    const raw = await fs.readFile(velocityPath, 'utf8');
    const parsed = parseToml(raw);
    const servers = Object.entries(parsed.servers || {})
      .filter(([k]) => k !== 'try')
      .map(([name, address]) => ({ name, address: String(address) }));
    return {
      proxyType: 'velocity',
      configFile: 'velocity.toml',
      bind: parsed.bind || '0.0.0.0:25577',
      motd: parsed.motd || '',
      forwardingMode: parsed['player-info-forwarding-mode'] || 'none',
      servers,
      tryOrder: Array.isArray(parsed.servers?.try) ? parsed.servers.try : [],
    };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  try {
    const raw = await fs.readFile(bungeePath, 'utf8');
    const parsed = YAML.parse(raw);
    const servers = Object.entries(parsed?.servers || {}).map(([name, cfg]) => ({
      name,
      address: cfg?.address || '',
      motd: cfg?.motd || '',
      restricted: Boolean(cfg?.restricted),
    }));
    const listener = Array.isArray(parsed?.listeners) ? parsed.listeners[0] : {};
    return {
      proxyType: 'bungeecord',
      configFile: 'config.yml',
      bind: listener?.host || '0.0.0.0:25577',
      motd: listener?.motd || '',
      forwardingMode: parsed?.ip_forward ? 'legacy' : 'none',
      servers,
      tryOrder: Array.isArray(listener?.priorities) ? listener.priorities : [],
    };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  return { proxyType: null, servers: [] };
}

export async function upsertProxyBackend(serverDir, { name, address }) {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(String(name || ''))) throw Error('Invalid backend server name');
  if (!/^[A-Za-z0-9.:_-]{1,120}$/.test(String(address || ''))) throw Error('Invalid backend server address');

  const velocityPath = path.join(serverDir, 'velocity.toml');
  try {
    const raw = await fs.readFile(velocityPath, 'utf8');
    const parsed = parseToml(raw);
    parsed.servers = parsed.servers && typeof parsed.servers === 'object' ? parsed.servers : {};
    parsed.servers[name] = address;
    if (Array.isArray(parsed.servers.try) && !parsed.servers.try.includes(name)) {
      parsed.servers.try.push(name);
    }
    await fs.writeFile(velocityPath, stringifyToml(parsed), 'utf8');
    return inspectProxyConfig(serverDir);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  const bungeePath = path.join(serverDir, 'config.yml');
  const raw = await fs.readFile(bungeePath, 'utf8');
  const parsed = YAML.parse(raw) || {};
  parsed.servers = parsed.servers && typeof parsed.servers === 'object' ? parsed.servers : {};
  parsed.servers[name] = { motd: `&1${name}`, address, restricted: false };
  await fs.writeFile(bungeePath, YAML.stringify(parsed), 'utf8');
  return inspectProxyConfig(serverDir);
}

// Minecraft VarInt reader for Server List Ping / Handshake detection
function readVarInt(buf, offset = 0) {
  let numRead = 0;
  let result = 0;
  let byte;
  do {
    if (offset + numRead >= buf.length) return null;
    byte = buf[offset + numRead];
    result |= (byte & 0x7f) << (7 * numRead);
    numRead++;
    if (numRead > 5) return null;
  } while ((byte & 0x80) !== 0);
  return { value: result, bytes: numRead };
}

function writeVarInt(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let temp = v & 0x7f;
    v >>>= 7;
    if (v !== 0) temp |= 0x80;
    bytes.push(temp);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function buildSlpStatusPacket(motd = 'Server is sleeping. Connect to wake!') {
  const json = JSON.stringify({
    version: { name: 'Sleeping', protocol: -1 },
    players: { max: 0, online: 0 },
    description: { text: motd },
  });
  const strBuf = Buffer.from(json, 'utf8');
  const payload = Buffer.concat([writeVarInt(0x00), writeVarInt(strBuf.length), strBuf]);
  return Buffer.concat([writeVarInt(payload.length), payload]);
}

export function createSleepWakeProxy({ port = 25565, host = '0.0.0.0', motd, onWake }) {
  let server = null;
  let active = false;
  const openSockets = new Set();

  return {
    status() {
      return { active, port, host };
    },
    async start() {
      if (active) return { active, port, host };
      server = net.createServer((socket) => {
        openSockets.add(socket);
        socket.once('close', () => openSockets.delete(socket));
        socket.setTimeout(5000);
        socket.on('timeout', () => socket.destroy());
        socket.once('data', (chunk) => {
          // Parse Handshake packet: [length][packetId=0x00][protocol][hostLen][host][port][nextState]
          const lenInfo = readVarInt(chunk, 0);
          if (!lenInfo) return socket.destroy();
          let pos = lenInfo.bytes;
          const idInfo = readVarInt(chunk, pos);
          if (!idInfo || idInfo.value !== 0x00) return socket.destroy();
          pos += idInfo.bytes;
          const protoInfo = readVarInt(chunk, pos);
          if (!protoInfo) return socket.destroy();
          pos += protoInfo.bytes;
          const hostLen = readVarInt(chunk, pos);
          if (!hostLen) return socket.destroy();
          pos += hostLen.bytes + hostLen.value + 2; // skip host + unsigned short port
          const nextState = readVarInt(chunk, pos);
          if (!nextState) return socket.destroy();

          if (nextState.value === 1) {
            // Status Ping
            socket.write(buildSlpStatusPacket(motd));
            socket.end();
          } else if (nextState.value === 2) {
            // Login attempt -> trigger wake!
            const disconnectJson = JSON.stringify({ text: 'Server is waking up! Please reconnect in a few seconds.' });
            const strBuf = Buffer.from(disconnectJson, 'utf8');
            const payload = Buffer.concat([writeVarInt(0x00), writeVarInt(strBuf.length), strBuf]);
            const packet = Buffer.concat([writeVarInt(payload.length), payload]);
            socket.write(packet);
            socket.end();
            if (typeof onWake === 'function') Promise.resolve(onWake()).catch(() => {});
          } else {
            socket.destroy();
          }
        });
        socket.on('error', () => {});
      });

      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen({ port, host, exclusive: true }, resolve);
      });
      active = true;
      return { active, port, host };
    },
    async stop() {
      if (!server) {
        active = false;
        return { active: false };
      }
      for (const s of openSockets) {
        s.destroy();
      }
      openSockets.clear();
      await new Promise((resolve) => server.close(() => resolve()));
      server = null;
      active = false;
      return { active: false };
    },
  };
}

export function createPlayitManager() {
  let proc = null;
  let logs = [];
  let claimUrl = null;
  let tunnelAddress = null;

  return {
    status() {
      return {
        running: Boolean(proc),
        claimUrl,
        tunnelAddress,
        logs: logs.slice(-50),
      };
    },
    start({ binaryPath = process.platform === 'win32' ? 'playit.exe' : 'playit', optedIn = false } = {}) {
      if (optedIn !== true) throw Error('playit.gg integration requires explicit user opt-in');
      if (proc) return this.status();
      if (/[\r\n;&|]/.test(binaryPath)) throw Error('Invalid playit binary path');

      logs = [];
      claimUrl = null;
      tunnelAddress = null;
      proc = spawn(binaryPath, [], { stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
      const onData = (buf) => {
        const text = buf.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue;
          logs.push(line);
          if (logs.length > 200) logs.shift();
          const claim = /https:\/\/playit\.gg\/claim\/[A-Za-z0-9_-]+/.exec(line);
          if (claim) claimUrl = claim[0];
          const addr = /([a-z0-9-]+\.(?:gl\.)?joinmc\.link(?::\d+)?)/i.exec(line);
          if (addr) tunnelAddress = addr[1];
        }
      };
      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);
      proc.on('exit', () => {
        proc = null;
      });
      proc.on('error', (err) => {
        logs.push(`playit error: ${err.message}`);
        proc = null;
      });
      return this.status();
    },
    stop() {
      if (proc) {
        proc.kill();
        proc = null;
      }
      return this.status();
    },
  };
}

export function createIdleSleepMonitor({ onIdleSleep } = {}) {
  const onlinePlayers = new Set();
  let enabled = false;
  let idleTimeoutMs = 15 * 60 * 1000;
  let port = 25565;
  let motd = 'Server is sleeping. Connect to wake!';
  let timer = null;
  let serverActive = false;

  function clearTimer() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function armIfEmpty() {
    clearTimer();
    if (!enabled || !serverActive || onlinePlayers.size > 0) return;
    timer = setTimeout(() => {
      timer = null;
      if (enabled && serverActive && onlinePlayers.size === 0 && typeof onIdleSleep === 'function') {
        Promise.resolve(onIdleSleep({ port, motd })).catch(() => {});
      }
    }, idleTimeoutMs);
    timer.unref?.();
  }

  return {
    configure({ enabled: nextEnabled, idleMinutes = 15, port: nextPort = 25565, motd: nextMotd } = {}) {
      enabled = Boolean(nextEnabled);
      const mins = Number(idleMinutes);
      if (Number.isFinite(mins) && mins >= 0.01 && mins <= 1440) {
        idleTimeoutMs = Math.round(mins * 60 * 1000);
      }
      if (Number.isInteger(Number(nextPort)) && Number(nextPort) >= 1 && Number(nextPort) <= 65535) {
        port = Number(nextPort);
      }
      if (typeof nextMotd === 'string' && nextMotd.trim()) {
        motd = nextMotd.trim().slice(0, 120);
      }
      armIfEmpty();
      return this.status();
    },
    setServerRunning(isRunning) {
      serverActive = Boolean(isRunning);
      if (!serverActive) {
        onlinePlayers.clear();
        clearTimer();
      } else {
        armIfEmpty();
      }
    },
    consumeConsoleLine(line) {
      const text = String(line || '').trim();
      const joinMatch = /:\s+([A-Za-z0-9_]{1,16})\s+joined the game$/.exec(text);
      if (joinMatch) {
        onlinePlayers.add(joinMatch[1]);
        clearTimer();
        return;
      }
      const leaveMatch = /:\s+([A-Za-z0-9_]{1,16})\s+left the game$/.exec(text);
      if (leaveMatch) {
        onlinePlayers.delete(leaveMatch[1]);
        armIfEmpty();
      }
    },
    status() {
      return {
        enabled,
        idleMinutes: Math.round((idleTimeoutMs / 60000) * 100) / 100,
        port,
        motd,
        onlinePlayers: [...onlinePlayers],
        timerArmed: Boolean(timer),
      };
    },
    stop() {
      clearTimer();
      onlinePlayers.clear();
      serverActive = false;
    },
  };
}
