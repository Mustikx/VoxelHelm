import { promises as fs, constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { createDockerManager } from './docker-manager.js';
import { requirePermission } from './authorization.js';

const owner = { id: 'local-owner', grants: [{ role: 'administrator', serverId: '*' }] };
const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
async function inspectExecutable(executable) {
  if (typeof executable !== 'string' || !path.isAbsolute(executable) || /\.(cmd|bat)$/i.test(executable) || (process.platform === 'win32' && !/\.exe$/i.test(executable))) fail('INVALID_CONFIG', 'Choose a trusted executable');
  const full = path.resolve(executable), parsed = path.parse(full); let component = parsed.root;
  for (const part of full.slice(parsed.root.length).split(path.sep).filter(Boolean)) { component = path.join(component, part); if ((await fs.lstat(component)).isSymbolicLink()) fail('INVALID_CONFIG', 'Executable path must not use links'); }
  const expected = await fs.lstat(full);
  if (!expected.isFile() || expected.isSymbolicLink() || expected.size > 128 * 1024 * 1024 || (process.platform !== 'win32' && !(expected.mode & 0o111))) fail('INVALID_CONFIG', 'Executable must be a bounded regular executable');
  const handle = await fs.open(full, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!same(expected, await handle.stat())) fail('BINARY_CHANGED', 'Executable changed');
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(64 * 1024); let size = 0;
    for (;;) { const { bytesRead } = await handle.read(buffer, 0, buffer.length, null); if (!bytesRead) break; size += bytesRead; if (size > expected.size) fail('BINARY_CHANGED', 'Executable changed'); hash.update(buffer.subarray(0, bytesRead)); }
    if (size !== expected.size || !same(expected, await handle.stat()) || !same(expected, await fs.lstat(full))) fail('BINARY_CHANGED', 'Executable changed');
    return { executable: full, sha256: hash.digest('hex'), size };
  } finally { await handle.close(); }
}

/** Explicitly approved pre-existing containers only; not an untrusted-code sandbox. */
export function createDesktopDocker({ selectedServer, resolvePrincipal, runner = promisify(execFile) }) {
  if (typeof selectedServer !== 'function' || typeof resolvePrincipal !== 'function' || typeof runner !== 'function') fail('INVALID_CONFIG', 'Invalid Docker dependencies');
  const enrolled = new Map();
  async function context(actor = owner) {
    const selected = selectedServer();
    if (!selected) fail('SERVER_UNAVAILABLE', 'Select a server first');
    const serverId = createHash('sha256').update(selected).digest('hex');
    requirePermission(actor, 'container.manage', serverId);
    let current; try { current = actor.id === owner.id ? owner : await resolvePrincipal(actor.id); } catch { fail('FORBIDDEN', 'Authorization unavailable'); }
    if (!current || current.id !== actor.id) fail('FORBIDDEN', 'Authorization unavailable');
    requirePermission(current, 'container.manage', serverId);
    return { selected, serverId, current };
  }
  return {
    async preview(data, actor = owner) {
      const ctx = await context(actor);
      if (actor.id !== owner.id) fail('FORBIDDEN', 'Only the local owner may trust an executable');
      const result = await inspectExecutable(data?.executable);
      await context(actor);
      if (selectedServer() !== ctx.selected) fail('SERVER_UNAVAILABLE', 'Server changed');
      return result;
    },
    async enroll(data, actor = owner) {
      const ctx = await context(actor);
      if (actor.id !== owner.id) fail('FORBIDDEN', 'Only the local owner may enroll a container');
      if (!data || data.confirmed !== true || !/^[a-f0-9]{64}$/.test(data.containerId) || !/^[a-f0-9]{64}$/.test(data.sha256)) fail('INVALID_CONFIG', 'Confirm the container and executable hash');
      const executable = await inspectExecutable(data.executable);
      if (executable.sha256 !== data.sha256) fail('BINARY_CHANGED', 'Executable hash does not match');
      if ([...enrolled].some(([id, entry]) => id !== ctx.serverId && entry.containerId === data.containerId)) fail('INVALID_CONFIG', 'Container already enrolled');
      await context(actor);
      if (selectedServer() !== ctx.selected) fail('SERVER_UNAVAILABLE', 'Server changed');
      enrolled.set(ctx.serverId, { ...executable, containerId: data.containerId });
      return { serverId: ctx.serverId, containerId: data.containerId, sha256: executable.sha256 };
    },
    async info(actor = owner) { const ctx = await context(actor), entry = enrolled.get(ctx.serverId); return entry ? { configured: true, containerId: entry.containerId, sha256: entry.sha256 } : { configured: false }; },
    async remove(data, actor = owner) {
      const ctx = await context(actor);
      if (actor.id !== owner.id) fail('FORBIDDEN', 'Only the local owner may remove an enrollment');
      if (data?.confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm enrollment removal');
      if ((data.expectedContainerId !== undefined && enrolled.get(ctx.serverId)?.containerId !== data.expectedContainerId) || (data.expectedSha256 !== undefined && enrolled.get(ctx.serverId)?.sha256 !== data.expectedSha256)) fail('ENROLLMENT_CHANGED', 'Container enrollment changed');
      enrolled.delete(ctx.serverId);
      return { ok: true };
    },
    async manage(data, actor = owner) {
      const ctx = await context(actor), entry = enrolled.get(ctx.serverId);
      if (!entry) fail('NOT_FOUND', 'No container is enrolled');
      if ((data?.expectedContainerId !== undefined && data.expectedContainerId !== entry.containerId) || (data?.expectedSha256 !== undefined && data.expectedSha256 !== entry.sha256)) fail('ENROLLMENT_CHANGED', 'Container enrollment changed');
      if (!data || !['status', 'start', 'stop'].includes(data.operation)) fail('INVALID_OPERATION', 'Invalid container operation');
      if (data.operation !== 'status' && data.confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm the container operation');
      const manager = createDockerManager({ executable: entry.executable, containers: [{ serverId: ctx.serverId, containerId: entry.containerId, trusted: true }], resolvePrincipal: async principal => principal.id === owner.id ? owner : resolvePrincipal(principal.id), runner: async (executable, args, options) => {
        const current = await inspectExecutable(executable);
        if (current.sha256 !== entry.sha256) fail('BINARY_CHANGED', 'Executable changed');
        const refreshed = await context(actor);
        if (refreshed.serverId !== ctx.serverId || enrolled.get(ctx.serverId) !== entry) fail('FORBIDDEN', 'Enrollment changed');
        return runner(executable, args, options);
      } });
      return manager.manage(ctx.current, ctx.serverId, data.operation);
    },
    shutdown() { enrolled.clear(); },
  };
}
