import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { requirePermission } from './authorization.js';
import { isIP } from 'node:net';

export const machineProfileDigest = record => createHash('sha256').update(JSON.stringify([record.serverId, record.machineId, record.connection ?? null])).digest('hex');

const identifier = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const failure = (code, message) => Object.assign(new Error(message), { code });
const sameFile = (a, b) => a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const validConnection = value => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === 'host,identityFile,identitySha256,knownHostsFile,knownHostsSha256,port,service,user' &&
  typeof value.host === 'string' && value.host.length <= 253 && (isIP(value.host) || /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*$/i.test(value.host)) &&
  typeof value.user === 'string' && /^[a-z_][a-z\d_.-]{0,63}$/i.test(value.user) && Number.isInteger(value.port) && value.port >= 1 && value.port <= 65535 &&
  [value.identityFile, value.knownHostsFile].every(file => typeof file === 'string' && path.isAbsolute(file) && file.length <= 4096 && !/[\0\r\n"$%]/.test(file)) &&
  [value.identitySha256, value.knownHostsSha256].every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)) &&
  typeof value.service === 'string' && /^[a-z0-9][a-z0-9_.@-]{0,100}\.service$/i.test(value.service);
const validRecord = item => item && typeof item === 'object' && !Array.isArray(item) &&
  (Object.keys(item).sort().join(',') === 'machineId,serverId' || Object.keys(item).sort().join(',') === 'connection,machineId,serverId' && validConnection(item.connection)) &&
  identifier(item.machineId) && identifier(item.serverId);

/** stateDir must be a trusted private directory; its Windows ACL is managed by the caller. */
export async function openMachineRegistry(options) {
  if (!options || typeof options.stateDir !== 'string' || !path.isAbsolute(options.stateDir) || typeof options.resolvePrincipal !== 'function') throw failure('INVALID_CONFIG', 'Invalid registry configuration');
  const stat = await fs.lstat(options.stateDir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.platform !== 'win32' && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()))) throw failure('INVALID_CONFIG', 'Registry directory must be private and owned by the current user');
  const root = await fs.realpath(options.stateDir);
  const lockPath = path.join(root, '.machine-registry.lock');
  const file = path.join(root, 'machine-registry.json');
  let lock;
  try { lock = await fs.open(lockPath, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') throw failure('REGISTRY_LOCKED', 'Registry is locked'); throw error; }
  let records = [];
  try {
    try {
      const info = await fs.lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024 || (process.platform !== 'win32' && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid()))) throw failure('CORRUPT_STATE', 'Invalid registry file');
      let handle;
      try { handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); }
      catch (error) { if (error.code === 'ELOOP') throw failure('CORRUPT_STATE', 'Invalid registry file'); throw error; }
      let bytes;
      try {
        const opened = await handle.stat();
        if (!sameFile(info, opened) || opened.size > 1024 * 1024) throw failure('CORRUPT_STATE', 'Invalid registry file');
        const buffer = Buffer.alloc(1024 * 1024 + 1);
        let length = 0;
        while (length < buffer.length) {
          const result = await handle.read(buffer, length, buffer.length - length, null);
          if (!result.bytesRead) break;
          length += result.bytesRead;
        }
        if (length > 1024 * 1024) throw failure('CORRUPT_STATE', 'Invalid registry file');
        const after = await handle.stat();
        const pathAfter = await fs.lstat(file);
        if (pathAfter.isSymbolicLink() || !sameFile(opened, after) || !sameFile(opened, pathAfter)) throw failure('CORRUPT_STATE', 'Invalid registry file');
        bytes = buffer.subarray(0, length);
      } finally { await handle.close(); }
      const state = JSON.parse(bytes.toString('utf8'));
      if (!state || Object.keys(state).sort().join(',') !== 'machines,version' || state.version !== 1 || !Array.isArray(state.machines) || state.machines.length > 4096 || state.machines.some(item => !validRecord(item)) || new Set(state.machines.map(item => item.machineId)).size !== state.machines.length) throw failure('CORRUPT_STATE', 'Invalid registry state');
      records = state.machines;
    } catch (error) { if (error.code !== 'ENOENT') { if (error instanceof SyntaxError) throw failure('CORRUPT_STATE', 'Invalid registry state'); throw error; } }
  } catch (error) { await lock.close(); await fs.unlink(lockPath); throw error; }
  let queue = Promise.resolve();
  let closed = false;
  function serial(fn) {
    const job = queue.then(() => { if (closed) throw failure('REGISTRY_CLOSED', 'Registry is closed'); return fn(); });
    queue = job.catch(() => {});
    return job;
  }
  async function authorized(principal, serverId) {
    if (!identifier(serverId)) throw failure('INVALID_ARGUMENT', 'Invalid server ID');
    requirePermission(principal, 'remote.manage', serverId);
    let current;
    try { current = await options.resolvePrincipal(principal); } catch { throw failure('AUTHORIZATION_UNAVAILABLE', 'Authorization unavailable'); }
    if (!current || current.id !== principal.id) throw failure('FORBIDDEN', 'Permission denied');
    requirePermission(current, 'remote.manage', serverId);
  }
  async function persist(next, principal, serverId) {
    const data = JSON.stringify({ version: 1, machines: next });
    if (next.length > 4096 || Buffer.byteLength(data) > 1024 * 1024) throw failure('LIMIT_EXCEEDED', 'Registry is full');
    const temp = path.join(root, '.machine-registry-' + randomUUID() + '.tmp');
    try {
      await fs.writeFile(temp, data, { flag: 'wx', mode: 0o600, flush: true });
      try { const info = await fs.lstat(file); if (!info.isFile() || info.isSymbolicLink()) throw failure('CORRUPT_STATE', 'Invalid registry file'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await authorized(principal, serverId);
      await fs.rename(temp, file);
    } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
    records = next;
  }
  return Object.freeze({
    list(principal, serverId) { return serial(async () => { await authorized(principal, serverId); return records.filter(item => item.serverId === serverId).map(item => structuredClone(item)); }); },
    enroll(principal, item) { return serial(async () => {
      if (!validRecord(item)) throw failure('INVALID_ARGUMENT', 'Invalid machine enrollment');
      const record = structuredClone(item);
      await authorized(principal, record.serverId);
      if (records.some(existing => existing.machineId === record.machineId)) throw failure('ALREADY_ENROLLED', 'Machine already enrolled');
      await authorized(principal, record.serverId);
      await persist([...records, record], principal, record.serverId);
      return structuredClone(record);
    }); },
    remove(principal, serverId, machineId, expectedProfile) { return serial(async () => {
      if (!identifier(machineId)) throw failure('INVALID_ARGUMENT', 'Invalid machine ID');
      await authorized(principal, serverId);
      if (!records.some(item => item.machineId === machineId && item.serverId === serverId)) throw failure('NOT_FOUND', 'Machine not enrolled');
      const record = records.find(item => item.machineId === machineId && item.serverId === serverId);
      if (expectedProfile !== undefined && expectedProfile !== machineProfileDigest(record)) throw failure('PROFILE_CHANGED', 'Machine profile changed');
      await authorized(principal, serverId);
      await persist(records.filter(item => item.machineId !== machineId), principal, serverId);
    }); },
    close() { const job = queue.then(async () => { if (closed) return; closed = true; await lock.close(); await fs.unlink(lockPath); }); queue = job.catch(() => {}); return job; },
  });
}
