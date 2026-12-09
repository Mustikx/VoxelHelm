import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { verifyBackup, restore } from './backup.js';
import { requirePermission } from './authorization.js';

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function error(code, message) { return Object.assign(new Error(message), { code }); }
function checkName(name) {
  if (typeof name !== 'string' || !NAME.test(name) || name.endsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw error('INVALID_ARGUMENT', 'Invalid recovery name');
}
function checkAbort(signal) { if (signal?.aborted) throw error('CANCELLED', 'Recovery cancelled'); }
function overlaps(a, b) {
  const inside = (root, target) => {
    const relative = path.relative(root, target);
    return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
  };
  return inside(a, b) || inside(b, a);
}
async function rootPath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw error('INVALID_ARGUMENT', 'Invalid configured directory');
  const stat = await fs.lstat(value);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw error('INVALID_ARGUMENT', 'Configured directory must be a real directory');
  return fs.realpath(value);
}

/** Create a recovery service backed by trusted resource and principal resolvers. */
export function createBackupRecovery({ resolveServerPaths, resolvePrincipal }) {
  if (typeof resolveServerPaths !== 'function' || typeof resolvePrincipal !== 'function') throw error('INVALID_ARGUMENT', 'Invalid recovery dependencies');
  return async function recover(request, { signal, onProgress = () => {} } = {}) {
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw error('INVALID_ARGUMENT', 'Invalid recovery request');
    const { principal, serverId, snapshotName, destinationName } = request;
    if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' || serverId.length > 256) throw error('INVALID_ARGUMENT', 'Invalid server ID');
    if (typeof onProgress !== 'function') throw error('INVALID_ARGUMENT', 'Invalid progress observer');
    requirePermission(principal, 'backup.restore', serverId);
    checkName(snapshotName);
    checkName(destinationName);
    const ownerId = principal.id;
    const operationId = randomUUID();
    let lockPath, lockOwned = false;
    const emit = phase => {
      try { Promise.resolve(onProgress({ operationId, serverId, phase })).catch(() => {}); } catch {}
    };
    const authorize = async () => {
      let current;
      try { current = await resolvePrincipal(ownerId); } catch { throw error('FORBIDDEN', 'Authorization unavailable'); }
      if (!current || current.id !== ownerId) throw error('FORBIDDEN', 'Authorization unavailable');
      requirePermission(current, 'backup.restore', serverId);
    };
    try {
      checkAbort(signal);
      await authorize();
      checkAbort(signal);
      const paths = await resolveServerPaths(serverId);
      const serverRoot = await rootPath(paths?.serverRoot);
      const backupRoot = await rootPath(paths?.backupRoot);
      const recoveryRoot = await rootPath(paths?.recoveryRoot);
      if (overlaps(serverRoot, recoveryRoot) || overlaps(backupRoot, recoveryRoot)) throw error('INVALID_ARGUMENT', 'Recovery directory must be separate from server and backup directories');
      checkAbort(signal);
      const lockKey = process.platform === 'win32' ? destinationName.toLowerCase() : destinationName;
      lockPath = path.join(recoveryRoot, '.vh-recovery-' + createHash('sha256').update(lockKey).digest('hex') + '.lock');
      try { await fs.writeFile(lockPath, operationId, { flag: 'wx', mode: 0o600, flush: true }); lockOwned = true; }
      catch (cause) { if (cause.code === 'EEXIST') throw error('RECOVERY_BUSY', 'Recovery destination is locked'); throw cause; }
      const snapshot = path.join(backupRoot, snapshotName);
      const snapshotStat = await fs.lstat(snapshot);
      if (!snapshotStat.isDirectory() || snapshotStat.isSymbolicLink()) throw error('INVALID_ARGUMENT', 'Snapshot must be a real directory');
      const realSnapshot = await fs.realpath(snapshot);
      const rel = path.relative(backupRoot, realSnapshot);
      if (!rel || path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep) || path.dirname(rel) !== '.') {
        throw error('INVALID_ARGUMENT', 'Snapshot is outside its configured root');
      }
      checkAbort(signal);
      emit('verifying');
      checkAbort(signal);
      const verified = await verifyBackup(realSnapshot);
      if (!verified.verified) throw error('NOT_VERIFIED', 'Backup has no verified manifest');
      checkAbort(signal);
      const destination = path.join(recoveryRoot, destinationName);
      const result = await restore(realSnapshot, destination, { hooks: {
        onStageCreated() { checkAbort(signal); emit('copying'); checkAbort(signal); },
        beforeCopyEntry() { checkAbort(signal); },
        beforeVerify() { checkAbort(signal); emit('verifying-copy'); checkAbort(signal); },
        async beforePromote() { checkAbort(signal); await authorize(); checkAbort(signal); emit('promoting'); checkAbort(signal); },
      } });
      emit('completed');
      return { operationId, destination: result };
    } catch (cause) {
      const code = ['FORBIDDEN', 'INVALID_ARGUMENT', 'NOT_VERIFIED', 'CANCELLED', 'ENOSPC', 'EEXIST', 'RECOVERY_BUSY'].includes(cause?.code) ? cause.code : 'RECOVERY_FAILED';
      emit(code === 'CANCELLED' ? 'cancelled' : 'failed');
      if (code === cause?.code) throw cause;
      throw error(code, 'Backup recovery failed');
    } finally {
      if (lockOwned) {
        try {
          const stat = await fs.lstat(lockPath);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 || await fs.readFile(lockPath, 'utf8') !== operationId) throw Error('Recovery lock changed');
          await fs.unlink(lockPath);
        } catch { emit('cleanup-warning'); }
      }
    }
  };
}
