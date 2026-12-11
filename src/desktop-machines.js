import { promises as fs, constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { openMachineRegistry, machineProfileDigest } from './machine-registry.js';
import { validateRemoteServiceTarget, remoteOperation } from './remote.js';
import { stripControlChars } from './doctor.js';

const owner = { id: 'local-owner', grants: [{ role: 'administrator', serverId: '*' }] };
const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
async function fingerprint(file, secret) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) fail('INVALID_ARGUMENT', 'Choose an absolute SSH file path');
  const absolute = path.resolve(file), parsed = path.parse(absolute); let partPath = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) { partPath = path.join(partPath, part); if ((await fs.lstat(partPath)).isSymbolicLink()) fail('INVALID_ARGUMENT', 'SSH paths must not use links'); }
  const before = await fs.lstat(absolute);
  if (!before.isFile() || before.isSymbolicLink() || before.size < 1 || before.size > 2 * 1024 * 1024 || (process.platform !== 'win32' && (before.uid !== process.getuid() || (before.mode & (secret ? 0o077 : 0o022))))) fail('INVALID_ARGUMENT', 'SSH files must be private, bounded and owned by the current user');
  const handle = await fs.open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!same(before, await handle.stat())) fail('SSH_CONFIG_CHANGED', 'SSH configuration changed');
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(64 * 1024); let size = 0;
    for (;;) { const { bytesRead } = await handle.read(buffer, 0, buffer.length, null); if (!bytesRead) break; size += bytesRead; if (size > before.size) fail('SSH_CONFIG_CHANGED', 'SSH configuration changed'); hash.update(buffer.subarray(0, bytesRead)); }
    if (size !== before.size || !same(before, await handle.stat()) || !same(before, await fs.lstat(absolute))) fail('SSH_CONFIG_CHANGED', 'SSH configuration changed');
    return hash.digest('hex');
  } finally { await handle.close(); }
}
function strictSsh(program, args, { timeout = 30_000 } = {}) {
  if (program !== 'ssh') fail('INVALID_ARGUMENT', 'Unsupported SSH operation');
  const executable = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') : '/usr/bin/ssh';
  const env = process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : { LANG: 'C' };
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, { shell: false, timeout, maxBuffer: 256 * 1024, windowsHide: true, env }, (error, stdout) => {
      if (error) return reject(Object.assign(Error('SSH operation failed'), { code: 'REMOTE_FAILED' }));
      resolve(stripControlChars(stdout).trim());
    });
    child.stdin.on('error', () => {});
    child.stdin.end();
  });
}

/** Connections are owner-approved; private key bytes are never persisted in the registry. */
export async function openDesktopMachines({ stateDir, selectedServer, resolvePrincipal, execute = strictSsh }) {
  if (!path.isAbsolute(stateDir) || typeof selectedServer !== 'function' || typeof resolvePrincipal !== 'function' || typeof execute !== 'function') fail('INVALID_ARGUMENT', 'Invalid machine service');
  const parent = path.dirname(stateDir);
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  const parentStat = await fs.lstat(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || (process.platform !== 'win32' && (parentStat.mode & 0o077))) fail('INVALID_ARGUMENT', 'Machine state root must be private and real');
  await fs.mkdir(stateDir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const registry = await openMachineRegistry({ stateDir, resolvePrincipal: async principal => principal.id === owner.id ? owner : resolvePrincipal(principal.id) });
  function context(actor = owner) {
    const server = selectedServer();
    if (!server) fail('SERVER_UNAVAILABLE', 'Select a server first');
    return { actor, server, serverId: createHash('sha256').update(server).digest('hex') };
  }
  async function checkedFiles(data) {
    try { await validateRemoteServiceTarget(data); } catch { fail('INVALID_ARGUMENT', 'Invalid SSH service target'); }
    return { knownHostsSha256: await fingerprint(data.knownHostsFile, false), identitySha256: await fingerprint(data.identityFile, true) };
  }
  function publicRecord(record) {
    if (!record.connection) return { machineId: record.machineId, configured: false, profileDigest: machineProfileDigest(record) };
    const { host, user, port, service, knownHostsSha256 } = record.connection;
    return { machineId: record.machineId, configured: true, host, user, port, service, knownHostsSha256, profileDigest: machineProfileDigest(record) };
  }
  return {
    async preview(data, actor = owner) {
      const ctx = context(actor);
      if (actor.id !== owner.id) fail('FORBIDDEN', 'Only the local owner may enroll machines');
      const hashes = await checkedFiles(data);
      if (selectedServer() !== ctx.server) fail('SERVER_UNAVAILABLE', 'Server changed');
      return { host: data.host, user: data.user, port: data.port, service: data.service, ...hashes };
    },
    async enroll(data, actor = owner) {
      const ctx = context(actor);
      if (actor.id !== owner.id) fail('FORBIDDEN', 'Only the local owner may enroll machines');
      if (!data || data.confirmed !== true || typeof data.machineId !== 'string') fail('CONFIRMATION_REQUIRED', 'Confirm the machine enrollment');
      const hashes = await checkedFiles(data);
      if (hashes.knownHostsSha256 !== data.knownHostsSha256 || hashes.identitySha256 !== data.identitySha256) fail('SSH_CONFIG_CHANGED', 'SSH configuration changed since review');
      if (selectedServer() !== ctx.server) fail('SERVER_UNAVAILABLE', 'Server changed');
      const connection = { host: data.host, user: data.user, port: data.port, service: data.service, knownHostsFile: data.knownHostsFile, identityFile: data.identityFile, ...hashes };
      return publicRecord(await registry.enroll(actor, { machineId: data.machineId, serverId: ctx.serverId, connection }));
    },
    async list(actor = owner) { const ctx = context(actor); return (await registry.list(actor, ctx.serverId)).map(publicRecord); },
    async remove(data, actor = owner) {
      const ctx = context(actor);
      if (actor.id !== owner.id) fail('FORBIDDEN', 'Only the local owner may remove machines');
      if (data?.confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm machine removal');
      await registry.remove(actor, ctx.serverId, data.machineId, data.expectedProfileDigest);
      return { ok: true };
    },
    async manage(data, actor = owner) {
      const ctx = context(actor);
      if (!data || typeof data.machineId !== 'string' || !['status', 'start', 'stop', 'restart'].includes(data.operation)) fail('INVALID_ARGUMENT', 'Invalid machine operation');
      if (data.operation !== 'status' && data.confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm the remote operation');
      const lookup = async () => (await registry.list(actor, ctx.serverId)).find(item => item.machineId === data.machineId);
      const record = await lookup();
      if (!record?.connection) fail('NOT_FOUND', 'Machine connection not found');
      if (data.expectedProfileDigest !== undefined && data.expectedProfileDigest !== machineProfileDigest(record)) fail('PROFILE_CHANGED', 'Machine profile changed');
      const ensure = async () => {
        if (selectedServer() !== ctx.server) fail('SERVER_UNAVAILABLE', 'Server changed');
        const current = await lookup();
        if (!current || JSON.stringify(current.connection) !== JSON.stringify(record.connection)) fail('FORBIDDEN', 'Machine enrollment changed');
        const hashes = await checkedFiles(record.connection);
        if (hashes.knownHostsSha256 !== record.connection.knownHostsSha256 || hashes.identitySha256 !== record.connection.identitySha256) fail('SSH_CONFIG_CHANGED', 'SSH configuration changed');
        const final = await lookup();
        if (selectedServer() !== ctx.server || !final || JSON.stringify(final.connection) !== JSON.stringify(record.connection)) fail('FORBIDDEN', 'Machine enrollment changed');
      };
      await ensure();
      return remoteOperation('remote-service', { ...record.connection, operation: data.operation, confirmed: data.confirmed }, async (...args) => { await ensure(); return execute(...args); });
    },
    close() { return registry.close(); },
  };
}
