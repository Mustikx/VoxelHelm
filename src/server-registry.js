import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const MAX_SERVERS = 100;
const MAX_STATE_BYTES = 256 * 1024;
const GROUP_RE = /^[a-zA-Z0-9 _.-]{1,40}$/;

function fail(code, message) {
  throw Object.assign(Error(message), { code });
}

export function normalizeGroupName(group) {
  if (typeof group !== 'string' || !group.trim()) return 'default';
  const clean = group.trim();
  if (!GROUP_RE.test(clean)) {
    fail('INVALID_ARGUMENT', 'Server group name must be 1-40 alphanumeric, space, ., _, or - characters');
  }
  return clean;
}

export function createAutoRestartPolicy(input = {}) {
  const enabled = Boolean(input.enabled);
  const maxRestarts = Math.max(1, Math.min(20, Math.floor(Number(input.maxRestarts ?? 3) || 3)));
  const windowMs = Math.max(60_000, Math.min(86_400_000, Math.floor(Number(input.windowMs ?? 600_000) || 600_000)));
  const cooldownMs = Math.max(100, Math.min(300_000, Math.floor(Number(input.cooldownMs ?? 3000) || 3000)));
  return { enabled, maxRestarts, windowMs, cooldownMs };
}

/**
 * Tracks registered servers, named groups, last selected folder, and bounded crash auto-restart policy.
 * Persists safely inside private stateRoot with atomic writes and symlink checks.
 */
export async function openServerRegistry(stateRoot) {
  await fs.mkdir(stateRoot, { recursive: true, mode: 0o700 });
  const filePath = path.join(stateRoot, 'desktop-state.json');

  let state = {
    version: 1,
    selected: null,
    lastStartedJar: null,
    servers: [],
    autoRestart: createAutoRestartPolicy(),
  };
  let crashTimestamps = [];

  try {
    const st = await fs.lstat(filePath);
    if (!st.isSymbolicLink() && st.isFile() && st.size <= MAX_STATE_BYTES) {
      const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
      if (parsed && parsed.version === 1) {
        if (typeof parsed.selected === 'string' && path.isAbsolute(parsed.selected)) {
          state.selected = parsed.selected;
        }
        if (typeof parsed.lastStartedJar === 'string' && parsed.lastStartedJar.endsWith('.jar')) {
          state.lastStartedJar = parsed.lastStartedJar;
        }
        if (Array.isArray(parsed.servers)) {
          state.servers = parsed.servers
            .filter((s) => s && typeof s.path === 'string' && path.isAbsolute(s.path))
            .slice(0, MAX_SERVERS)
            .map((s) => ({
              path: s.path,
              name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 80) : path.basename(s.path),
              group: GROUP_RE.test(String(s.group || '')) ? String(s.group).trim() : 'default',
              addedAt: typeof s.addedAt === 'string' ? s.addedAt : new Date().toISOString(),
              lastSelectedAt: typeof s.lastSelectedAt === 'string' ? s.lastSelectedAt : null,
            }));
        }
        if (parsed.autoRestart && typeof parsed.autoRestart === 'object') {
          state.autoRestart = createAutoRestartPolicy(parsed.autoRestart);
        }
      }
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      // Corrupt persisted UI registry falls back cleanly to empty defaults rather than crashing daemon startup.
    }
  }

  let writeChain = Promise.resolve();
  async function persist() {
    const snapshot = JSON.stringify(state, null, 2);
    writeChain = writeChain.then(async () => {
      const tmp = path.join(stateRoot, `.desktop-state-${randomUUID()}.tmp`);
      let handle = null;
      try {
        handle = await fs.open(tmp, 'wx', 0o600);
        await handle.writeFile(snapshot, 'utf8');
        await handle.sync();
        await handle.close();
        handle = null;
        const existing = await fs.lstat(filePath).catch(() => null);
        if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
          fail('CORRUPT_STATE', 'desktop-state.json must be a regular non-symlink file');
        }
        await fs.rename(tmp, filePath);
      } finally {
        await handle?.close().catch(() => {});
        await fs.unlink(tmp).catch(() => {});
      }
    });
    return writeChain;
  }

  function findIndex(serverPath) {
    const norm = process.platform === 'win32' ? serverPath.toLowerCase() : serverPath;
    return state.servers.findIndex((s) => (process.platform === 'win32' ? s.path.toLowerCase() : s.path) === norm);
  }

  return {
    getSelected: () => state.selected,
    getLastStartedJar: () => state.lastStartedJar,
    getPolicy: () => ({ ...state.autoRestart }),
    list() {
      const groups = [...new Set(['default', ...state.servers.map((s) => s.group)])].sort();
      return {
        selected: state.selected,
        servers: state.servers.map((s) => ({ ...s })),
        groups,
        autoRestart: { ...state.autoRestart },
      };
    },
    async markSelected(serverPath, { name, group, jar } = {}) {
      if (serverPath && !path.isAbsolute(serverPath)) fail('INVALID_ARGUMENT', 'Server path must be absolute');
      if (serverPath) {
        state.selected = serverPath;
        if (jar) state.lastStartedJar = jar;
        const idx = findIndex(serverPath);
        const now = new Date().toISOString();
        if (idx >= 0) {
          state.servers[idx] = {
            ...state.servers[idx],
            name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : state.servers[idx].name,
            group: group !== undefined ? normalizeGroupName(group) : state.servers[idx].group,
            lastSelectedAt: now,
          };
        } else {
          if (state.servers.length >= MAX_SERVERS) state.servers.shift();
          state.servers.push({
            path: serverPath,
            name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : path.basename(serverPath),
            group: normalizeGroupName(group),
            addedAt: now,
            lastSelectedAt: now,
          });
        }
      } else {
        state.selected = null;
      }
      await persist();
      return this.list();
    },
    async upsertServer({ path: serverPath, name, group } = {}) {
      if (typeof serverPath !== 'string' || !path.isAbsolute(serverPath)) {
        fail('INVALID_ARGUMENT', 'Server path must be absolute');
      }
      const st = await fs.lstat(serverPath);
      if (st.isSymbolicLink() || !st.isDirectory()) fail('INVALID_ARGUMENT', 'Server path must be a real directory');
      const resolved = await fs.realpath(serverPath);
      const idx = findIndex(resolved);
      const entry = {
        path: resolved,
        name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : (idx >= 0 ? state.servers[idx].name : path.basename(resolved)),
        group: group !== undefined ? normalizeGroupName(group) : (idx >= 0 ? state.servers[idx].group : 'default'),
        addedAt: idx >= 0 ? state.servers[idx].addedAt : new Date().toISOString(),
        lastSelectedAt: idx >= 0 ? state.servers[idx].lastSelectedAt : null,
      };
      if (idx >= 0) state.servers[idx] = entry;
      else {
        if (state.servers.length >= MAX_SERVERS) fail('INVALID_ARGUMENT', 'Maximum registered servers limit reached');
        state.servers.push(entry);
      }
      await persist();
      return this.list();
    },
    async removeServer(serverPath) {
      if (typeof serverPath !== 'string' || !serverPath) fail('INVALID_ARGUMENT', 'Server path is required');
      const idx = findIndex(serverPath);
      if (idx < 0) fail('NOT_FOUND', 'Server not registered');
      state.servers.splice(idx, 1);
      if (state.selected && (process.platform === 'win32' ? state.selected.toLowerCase() === serverPath.toLowerCase() : state.selected === serverPath)) {
        state.selected = null;
      }
      await persist();
      return this.list();
    },
    async setLastJar(jar) {
      if (typeof jar === 'string' && jar.endsWith('.jar')) {
        state.lastStartedJar = jar;
        await persist();
      }
    },
    async configureAutoRestart(patch = {}) {
      state.autoRestart = createAutoRestartPolicy({ ...state.autoRestart, ...patch });
      crashTimestamps = [];
      await persist();
      return { ...state.autoRestart };
    },
    recordCrash(now = Date.now()) {
      const policy = state.autoRestart;
      crashTimestamps = crashTimestamps.filter((t) => now - t <= policy.windowMs);
      crashTimestamps.push(now);
      if (!policy.enabled) return { shouldRestart: false, reason: 'disabled', recentCrashes: crashTimestamps.length };
      if (crashTimestamps.length > policy.maxRestarts) {
        return { shouldRestart: false, reason: 'crash-loop-limit', recentCrashes: crashTimestamps.length };
      }
      return {
        shouldRestart: true,
        delayMs: policy.cooldownMs,
        recentCrashes: crashTimestamps.length,
        maxRestarts: policy.maxRestarts,
      };
    },
    resetCrashWindow() {
      crashTimestamps = [];
    },
    async flush() {
      await writeChain;
    },
  };
}
