import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { acquireServerLock } from './server-lock.js';
import { requirePermission } from './authorization.js';
import { createBenchmarkStore } from './benchmark.js';

const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

/** Persist bounded benchmark samples in a private directory with current scoped authorization. */
export async function openDurableBenchmark({ stateDir, readSample, resolvePrincipal, clock = Date.now }) {
  if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir) || typeof readSample !== 'function' || typeof resolvePrincipal !== 'function' || typeof clock !== 'function') fail('INVALID_ARGUMENT', 'Invalid benchmark configuration');
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(stateDir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.platform !== 'win32' && ((stat.mode & 0o077) || stat.uid !== process.getuid()))) fail('INVALID_ARGUMENT', 'Benchmark directory must be private');
  const root = await fs.realpath(stateDir), locks = path.join(root, 'locks');
  await fs.mkdir(locks, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const lockStat = await fs.lstat(locks);
  if (!lockStat.isDirectory() || lockStat.isSymbolicLink() || (process.platform !== 'win32' && ((lockStat.mode & 0o077) || lockStat.uid !== process.getuid()))) fail('INVALID_ARGUMENT', 'Benchmark lock directory must be private');
  const file = path.join(root, 'benchmark-samples.json');
  async function load() {
    let initialSamples = [];
    let existed = false;
    try {
      const before = await fs.lstat(file);
      existed = true;
      if (!before.isFile() || before.isSymbolicLink() || before.size > 256 * 1024 || (process.platform !== 'win32' && ((before.mode & 0o077) || before.uid !== process.getuid()))) fail('CORRUPT_STATE', 'Invalid benchmark state');
      const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      let bytes;
      try {
        if (!same(before, await handle.stat())) fail('CORRUPT_STATE', 'Benchmark state changed');
        const buffer = Buffer.alloc(256 * 1024 + 1); let length = 0;
        while (length < buffer.length) { const result = await handle.read(buffer, length, buffer.length - length, null); if (!result.bytesRead) break; length += result.bytesRead; }
        if (length !== before.size || length > 256 * 1024 || !same(before, await handle.stat()) || !same(before, await fs.lstat(file))) fail('CORRUPT_STATE', 'Benchmark state changed');
        bytes = buffer.subarray(0, length);
      } finally { await handle.close(); }
      let saved; try { saved = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { fail('CORRUPT_STATE', 'Invalid benchmark state'); }
      if (!saved || Object.keys(saved).sort().join(',') !== 'samples,version' || saved.version !== 1 || !Array.isArray(saved.samples) || saved.samples.length > 50) fail('CORRUPT_STATE', 'Invalid benchmark state');
      initialSamples = saved.samples;
    } catch (error) { if (error.code !== 'ENOENT') throw error; if (existed) fail('CORRUPT_STATE', 'Benchmark state changed'); }
    return createBenchmarkStore({ readSample, clock, initialSamples });
  }
  let tail = Promise.resolve(), closed = false;
  const serial = fn => { const task = tail.then(() => { if (closed) fail('STORE_CLOSED', 'Benchmark store is closed'); return fn(); }); tail = task.catch(() => {}); return task; };
  async function authorize(principal, serverId) {
    requirePermission(principal, 'server.read', serverId);
    let current; try { current = await resolvePrincipal(principal.id); } catch { fail('FORBIDDEN', 'Authorization unavailable'); }
    if (!current || current.id !== principal.id) fail('FORBIDDEN', 'Authorization unavailable');
    requirePermission(current, 'server.read', serverId);
    return current;
  }
  async function persist(samples, principal, serverId) {
    const data = JSON.stringify({ version: 1, samples });
    if (Buffer.byteLength(data) > 256 * 1024) fail('LIMIT_EXCEEDED', 'Benchmark state is too large');
    const temp = path.join(root, '.benchmark-' + randomUUID() + '.tmp');
    let handle, owned = false;
    try {
      handle = await fs.open(temp, 'wx', 0o600); owned = true;
      try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); handle = null; }
      try { const st = await fs.lstat(file); if (!st.isFile() || st.isSymbolicLink()) fail('CORRUPT_STATE', 'Invalid benchmark state'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await authorize(principal, serverId);
      await fs.rename(temp, file);
    } finally { await handle?.close().catch(() => {}); if (owned) await fs.unlink(temp).catch(() => {}); }
  }
  async function withStore(request, fn) {
    await authorize(request?.principal, request?.serverId);
    const currentRoot = await fs.lstat(root), currentLocks = await fs.lstat(locks);
    if (!currentRoot.isDirectory() || currentRoot.isSymbolicLink() || !currentLocks.isDirectory() || currentLocks.isSymbolicLink() || (process.platform !== 'win32' && ((currentRoot.mode & 0o077) || (currentLocks.mode & 0o077) || currentRoot.uid !== process.getuid() || currentLocks.uid !== process.getuid()))) fail('CORRUPT_STATE', 'Benchmark directory changed');
    const lock = await acquireServerLock(root, root);
    try { const store = await load(); const actor = await authorize(request?.principal, request?.serverId); return await fn(store, actor); } finally { await lock.release(); }
  }
  return {
    capture(request) { return serial(() => withStore(request, async (store, actor) => {
      const sample = store.capture({ ...request, principal: actor });
      await persist(store.exportTrustedSnapshot(), actor, request.serverId);
      return sample;
    })); },
    list(request) { return serial(() => withStore(request, async (store, actor) => store.list({ ...request, principal: actor }))); },
    compare(request) { return serial(() => withStore(request, async (store, actor) => store.compare({ ...request, principal: actor }))); },
    close() { const task = tail.then(() => { closed = true; }); tail = task.catch(() => {}); return task; },
  };
}
