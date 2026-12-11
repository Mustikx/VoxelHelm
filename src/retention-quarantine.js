import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { requirePermission } from './authorization.js';
import { planBackupRetention } from './retention.js';
import { verifyBackup } from './backup.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PREFIX = '.vh-retention-';
const JOURNAL = '.retention.json';
function fail(code, message) { throw Object.assign(Error(message), { code }); }
function inside(root, target) { const rel = path.relative(root, target); return !rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)); }
function nameValid(name) { return typeof name === 'string' && name.length > 0 && name.length <= 255 && name !== '.' && name !== '..' && name !== JOURNAL && !name.includes('/') && !name.includes('\\') && !name.includes('\0'); }
function digest(manifest) { return createHash('sha256').update(JSON.stringify(manifest)).digest('hex'); }

/** Owner-controlled roots must remain private and stable; no concurrent external writers. */
export function createRetentionQuarantine({ resolvePrincipal, clock = Date.now }) {
  if (typeof resolvePrincipal !== 'function' || typeof clock !== 'function') fail('INVALID_ARGUMENT', 'Invalid retention service');
  const tickets = new Map();
  async function authorize(principal, serverId) {
    const current = await resolvePrincipal(principal?.id);
    if (!current || current.id !== principal?.id) fail('FORBIDDEN', 'Principal unavailable');
    requirePermission(current, 'backup.delete', serverId);
    requirePermission(current, 'backup.read', serverId);
  }
  async function roots(serverRoot, root, serverId) {
    if (typeof serverRoot !== 'string' || !path.isAbsolute(serverRoot) || typeof root !== 'string' || !path.isAbsolute(root)) fail('INVALID_ARGUMENT', 'Invalid retention roots');
    for (const entry of [serverRoot, root]) { const st = await fs.lstat(entry); if (!st.isDirectory() || st.isSymbolicLink()) fail('INVALID_ARGUMENT', 'Retention roots must be real directories'); }
    const server = await fs.realpath(serverRoot), backupRoot = await fs.realpath(root);
    if (inside(server, backupRoot) || inside(backupRoot, server)) fail('INVALID_ARGUMENT', 'Backup root overlaps server');
    if (createHash('sha256').update(server).digest('hex') !== serverId) fail('FORBIDDEN', 'Server binding changed');
    return backupRoot;
  }
  async function verified(root, item, serverId) {
    if (!nameValid(item.name)) fail('INVALID_ARGUMENT', 'Invalid snapshot name');
    const target = path.join(root, item.name), st = await fs.lstat(target);
    if (!st.isDirectory() || st.isSymbolicLink()) fail('PLAN_CHANGED', 'Snapshot changed');
    const result = await verifyBackup(target);
    if (!result.verified || result.manifest.sourceServerId !== serverId) fail('PLAN_CHANGED', 'Snapshot is no longer eligible');
    return { name: item.name, digest: digest(result.manifest), dev: st.dev, ino: st.ino };
  }
  async function sameSnapshot(root, entry, serverId) {
    const current = await verified(root, entry, serverId);
    if (current.digest !== entry.digest || current.dev !== entry.dev || current.ino !== entry.ino) fail('PLAN_CHANGED', 'Snapshot changed');
  }
  async function journal(root, id, serverId) {
    if (typeof id !== 'string' || !ID.test(id)) fail('INVALID_ARGUMENT', 'Invalid quarantine ID');
    const directory = path.join(root, PREFIX + id), st = await fs.lstat(directory);
    if (!st.isDirectory() || st.isSymbolicLink()) fail('INVALID_ARGUMENT', 'Invalid quarantine directory');
    const file = path.join(directory, JOURNAL), fileStat = await fs.lstat(file);
    if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size > 256 * 1024) fail('CORRUPT_STATE', 'Invalid quarantine record');
    let data; try { data = JSON.parse(await fs.readFile(file, 'utf8')); } catch { fail('CORRUPT_STATE', 'Invalid quarantine record'); }
    if (data?.version !== 1 || data.id !== id || data.serverId !== serverId || !Array.isArray(data.entries) || data.entries.length > 512 || !data.entries.every(entry => nameValid(entry.name) && typeof entry.digest === 'string' && /^[a-f0-9]{64}$/.test(entry.digest)) || new Set(data.entries.map(entry => entry.name)).size !== data.entries.length) fail('CORRUPT_STATE', 'Invalid quarantine record');
    return { directory, data };
  }
  return {
    async preview({ principal, serverId, serverRoot, root, policy }) {
      await authorize(principal, serverId);
      const backupRoot = await roots(serverRoot, root, serverId);
      const plan = await planBackupRetention({ principal, serverId, root: backupRoot, policy }, { requireSourceMatch: true });
      if (plan.candidates.length > 512) fail('LIMIT_EXCEEDED', 'Too many candidates');
      const entries = [];
      for (const item of plan.candidates) entries.push(await verified(backupRoot, item, serverId));
      await authorize(principal, serverId);
      const id = randomUUID(), now = clock();
      if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + 300_000)) fail('INVALID_ARGUMENT', 'Invalid clock');
      while (tickets.size >= 32) tickets.delete(tickets.keys().next().value);
      tickets.set(id, { ownerId: principal.id, serverId, serverRoot, root: backupRoot, policy: structuredClone(policy), entries, keep: plan.keep.map(item => item.name), createdAt: now, expiresAt: now + 300_000 });
      return { ...plan, ticket: id, expiresAt: now + 300_000 };
    },
    async apply({ principal, serverId, ticket, confirmed }) {
      if (confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm retention candidates');
      const saved = tickets.get(ticket); tickets.delete(ticket);
      const now = clock();
      if (!saved || saved.ownerId !== principal?.id || saved.serverId !== serverId || !Number.isSafeInteger(now) || now < saved.createdAt || now >= saved.expiresAt) fail('PLAN_EXPIRED', 'Retention preview expired');
      await authorize(principal, serverId);
      const root = await roots(saved.serverRoot, saved.root, serverId);
      if (root !== saved.root) fail('PLAN_CHANGED', 'Backup root changed');
      const plan = await planBackupRetention({ principal, serverId, root, policy: saved.policy }, { requireSourceMatch: true });
      const sameNames = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
      if (!sameNames(plan.keep.map(item => item.name), saved.keep) || !sameNames(plan.candidates.map(item => item.name), saved.entries.map(item => item.name))) fail('PLAN_CHANGED', 'Retention candidates changed');
      for (const entry of saved.entries) await sameSnapshot(root, entry, serverId);
      if (!saved.entries.length) return { quarantineId: null, moved: [] };
      const id = randomUUID(), directory = path.join(root, PREFIX + id), moved = [];
      await fs.mkdir(directory, { mode: 0o700 });
      try {
        await fs.writeFile(path.join(directory, JOURNAL), JSON.stringify({ version: 1, id, serverId, entries: saved.entries }), { flag: 'wx', mode: 0o600, flush: true });
        for (const entry of saved.entries) {
          await authorize(principal, serverId);
          await sameSnapshot(root, entry, serverId);
          await fs.rename(path.join(root, entry.name), path.join(directory, entry.name));
          moved.push(entry.name);
        }
        return { quarantineId: id, moved };
      } catch (cause) {
        let failed = false;
        for (const name of moved.reverse()) {
          try { await fs.lstat(path.join(root, name)); failed = true; }
          catch (error) { if (error.code !== 'ENOENT') failed = true; else try { await fs.rename(path.join(directory, name), path.join(root, name)); } catch { failed = true; } }
        }
        if (failed) fail('RECOVERY_REQUIRED', 'Retention interrupted; inspect quarantine ' + id);
        try {
          const names = await fs.readdir(directory);
          if (names.some(name => name !== JOURNAL)) fail('RECOVERY_REQUIRED', 'Retention interrupted; inspect quarantine ' + id);
          if (names.includes(JOURNAL)) await fs.unlink(path.join(directory, JOURNAL));
          await fs.rmdir(directory);
        } catch { fail('RECOVERY_REQUIRED', 'Retention interrupted; inspect quarantine ' + id); }
        throw cause;
      }
    },
    async list({ principal, serverId, serverRoot, root }) {
      await authorize(principal, serverId);
      const base = await roots(serverRoot, root, serverId), results = [];
      for (const item of await fs.readdir(base, { withFileTypes: true })) {
        if (!item.isDirectory() || !item.name.startsWith(PREFIX) || !ID.test(item.name.slice(PREFIX.length))) continue;
        const id = item.name.slice(PREFIX.length);
        try {
          const { directory, data } = await journal(base, id, serverId);
          const names = new Set(await fs.readdir(directory));
          results.push({ quarantineId: id, snapshots: data.entries.filter(entry => names.has(entry.name)).map(entry => entry.name) });
        } catch { /* Preserve and omit foreign or corrupt quarantine records. */ }
      }
      return results;
    },
    async restore({ principal, serverId, serverRoot, root, quarantineId, confirmed }) {
      if (confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm quarantine recovery');
      await authorize(principal, serverId);
      const base = await roots(serverRoot, root, serverId), { directory, data } = await journal(base, quarantineId, serverId);
      const restored = [], alreadyRestored = [], pending = [];
      for (const entry of data.entries) {
        const from = path.join(directory, entry.name);
        let present = true;
        try { await fs.lstat(from); } catch (error) { if (error.code === 'ENOENT') present = false; else throw error; }
        if (!present) {
          let existing;
          try { existing = await verified(base, entry, serverId); } catch { fail('RECOVERY_REQUIRED', 'A quarantined snapshot is missing'); }
          if (existing.digest !== entry.digest) fail('RECOVERY_REQUIRED', 'A recovered snapshot has changed');
          alreadyRestored.push(entry.name);
          continue;
        }
        const check = await verified(directory, entry, serverId);
        if (check.digest !== entry.digest) fail('PLAN_CHANGED', 'Quarantined snapshot changed');
        try { await fs.lstat(path.join(base, entry.name)); fail('EEXIST', 'Original snapshot name is occupied'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        pending.push(entry);
      }
      for (const entry of pending) {
        await authorize(principal, serverId);
        await fs.rename(path.join(directory, entry.name), path.join(base, entry.name));
        restored.push(entry.name);
      }
      const left = await fs.readdir(directory);
      if (left.length === 1 && left[0] === JOURNAL) { await fs.unlink(path.join(directory, JOURNAL)); await fs.rmdir(directory); }
      return { restored, alreadyRestored };
    },
    async purge({ principal, serverId, serverRoot, root, quarantineId, confirmed }) {
      if (confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm permanent backup deletion');
      await authorize(principal, serverId);
      const base = await roots(serverRoot, root, serverId), { directory, data } = await journal(base, quarantineId, serverId);
      const plan = await planBackupRetention({ principal, serverId, root: base, policy: { keepLast: 1, daily: 0, weekly: 0, monthly: 0 } }, { requireSourceMatch: true });
      if (!plan.keep.length) fail('LAST_BACKUP', 'A verified backup must remain outside quarantine');
      const allowed = new Set([JOURNAL, ...data.entries.map(entry => entry.name)]);
      const present = await fs.readdir(directory);
      if (present.some(name => !allowed.has(name))) fail('CORRUPT_STATE', 'Quarantine has unexpected entries');
      for (const entry of data.entries.filter(item => present.includes(item.name))) {
        const check = await verified(directory, entry, serverId);
        if (check.digest !== entry.digest) fail('PLAN_CHANGED', 'Quarantined snapshot changed');
      }
      const removed = [];
      try {
        for (const entry of data.entries.filter(item => present.includes(item.name))) {
          await authorize(principal, serverId);
          await fs.rm(path.join(directory, entry.name), { recursive: true });
          removed.push(entry.name);
        }
        await fs.unlink(path.join(directory, JOURNAL));
        await fs.rmdir(directory);
      } catch { fail('PURGE_INCOMPLETE', 'Permanent deletion was interrupted; inspect quarantine ' + quarantineId); }
      return { removed };
    },
  };
}
