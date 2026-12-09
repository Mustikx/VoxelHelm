import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { requirePermission } from './authorization.js';

const MAX_FILES = 256;
const MAX_FILE_SIZE = 256 * 1024 * 1024;
const MAX_TOTAL_SIZE = 2 * 1024 * 1024 * 1024;
function failure(code, message) { return Object.assign(new Error(message), { code }); }
function cancel(signal) { if (signal?.aborted) throw failure('CANCELLED', 'Clone cancelled'); }
function nameValid(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 180 && name !== '.' && name !== '..' &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}
function separate(a, b) {
  const inside = (root, target) => { const rel = path.relative(root, target); return !rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)); };
  return !inside(a, b) && !inside(b, a);
}
async function realDirectory(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw failure('INVALID_ARGUMENT', 'Invalid configured directory');
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw failure('INVALID_ARGUMENT', 'Expected a real directory');
  return fs.realpath(dir);
}
function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}
async function copyJar(source, target, expected, signal) {
  const handle = await fs.open(source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  let output;
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !sameFile(expected, opened)) throw failure('SOURCE_CHANGED', 'Source file changed');
    output = await fs.open(target, 'wx', 0o600);
    const hash = createHash('sha256');
    let bytes = 0;
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      cancel(signal);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      bytes += bytesRead;
      if (bytes > expected.size || bytes > MAX_FILE_SIZE) throw failure('SOURCE_CHANGED', 'Source file changed');
      hash.update(buffer.subarray(0, bytesRead));
      let written = 0;
      while (written < bytesRead) {
        const part = await output.write(buffer, written, bytesRead - written, null);
        if (!part.bytesWritten) throw failure('IO_ERROR', 'Clone write failed');
        written += part.bytesWritten;
      }
    }
    await output.sync();
    if (bytes !== expected.size || !sameFile(expected, await handle.stat()) || !sameFile(expected, await fs.lstat(source))) throw failure('SOURCE_CHANGED', 'Source file changed');
    return { size: bytes, sha256: hash.digest('hex') };
  } finally {
    await output?.close();
    await handle.close();
  }
}
async function verifyFile(file, expected, signal) {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== expected.size) throw failure('VERIFY_FAILED', 'Clone verification failed');
    const hash = createHash('sha256');
    let bytes = 0;
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      cancel(signal);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      bytes += bytesRead;
      if (bytes > expected.size) throw failure('VERIFY_FAILED', 'Clone verification failed');
      hash.update(buffer.subarray(0, bytesRead));
    }
    if (bytes !== expected.size || hash.digest('hex') !== expected.sha256) throw failure('VERIFY_FAILED', 'Clone verification failed');
  } finally { await handle.close(); }
}

export function createSandboxCloneService({ resolveRoots, resolvePrincipal }) {
  if (typeof resolveRoots !== 'function' || typeof resolvePrincipal !== 'function') throw failure('INVALID_ARGUMENT', 'Invalid clone dependencies');
  return async function clone(request, { signal, onProgress = () => {} } = {}) {
    if (!request || typeof request !== 'object' || Array.isArray(request) || typeof onProgress !== 'function') throw failure('INVALID_ARGUMENT', 'Invalid clone request');
    const { principal, serverId, serverJar, cloneName } = request;
    if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' || serverId.length > 256 || !nameValid(serverJar) || !serverJar.toLowerCase().endsWith('.jar') || !nameValid(cloneName)) throw failure('INVALID_ARGUMENT', 'Invalid clone request');
    requirePermission(principal, 'sandbox.run', serverId);
    const ownerId = principal.id, operationId = randomUUID();
    let stage, lockPath, lockOwned = false, promoted = false;
    const emit = (phase, completed = 0, total = 0) => { try { Promise.resolve(onProgress({ operationId, serverId, phase, completed, total })).catch(() => {}); } catch {} };
    const authorize = async () => {
      let current;
      try { current = await resolvePrincipal(ownerId); } catch { throw failure('FORBIDDEN', 'Authorization unavailable'); }
      if (!current || current.id !== ownerId) throw failure('FORBIDDEN', 'Authorization unavailable');
      requirePermission(current, 'sandbox.run', serverId);
    };
    try {
      cancel(signal);
      await authorize();
      const roots = await resolveRoots(serverId);
      const source = await realDirectory(roots?.serverRoot), targetRoot = await realDirectory(roots?.sandboxRoot);
      if (!separate(source, targetRoot)) throw failure('INVALID_ARGUMENT', 'Sandbox root must be separate from server');
      const lockKey = process.platform === 'win32' ? cloneName.toLowerCase() : cloneName;
      lockPath = path.join(targetRoot, '.vh-clone-' + createHash('sha256').update(lockKey).digest('hex') + '.lock');
      try { await fs.writeFile(lockPath, operationId, { flag: 'wx', mode: 0o600, flush: true }); lockOwned = true; }
      catch (cause) { if (cause.code === 'EEXIST') throw failure('CLONE_BUSY', 'Clone destination is locked'); throw cause; }
      const destination = path.join(targetRoot, cloneName);
      try { await fs.lstat(destination); throw failure('EEXIST', 'Clone destination already exists'); }
      catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
      const entries = [{ relative: serverJar, source: path.join(source, serverJar) }];
      const modDir = path.join(source, 'mods');
      try {
        const stat = await fs.lstat(modDir);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw failure('INVALID_ARGUMENT', 'Mods directory must be a real directory');
        for (const entry of await fs.readdir(modDir, { withFileTypes: true })) {
          if (!entry.name.toLowerCase().endsWith('.jar')) continue;
          if (!nameValid(entry.name)) throw failure('INVALID_ARGUMENT', 'Invalid mod JAR name');
          entries.push({ relative: 'mods/' + entry.name, source: path.join(modDir, entry.name) });
        }
      } catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
      if (entries.length > MAX_FILES) throw failure('LIMIT_EXCEEDED', 'Too many JAR files');
      const seen = new Set(); let total = 0;
      for (const entry of entries) {
        const key = entry.relative.toLowerCase();
        if (seen.has(key)) throw failure('INVALID_ARGUMENT', 'Case-colliding JAR names');
        seen.add(key);
        entry.stat = await fs.lstat(entry.source);
        if (!entry.stat.isFile() || entry.stat.isSymbolicLink()) throw failure('INVALID_ARGUMENT', 'JAR must be a regular file');
        if (entry.stat.size > MAX_FILE_SIZE) throw failure('LIMIT_EXCEEDED', 'JAR is too large');
        total += entry.stat.size;
        if (total > MAX_TOTAL_SIZE) throw failure('LIMIT_EXCEEDED', 'Clone is too large');
      }
      cancel(signal);
      stage = await fs.mkdtemp(path.join(targetRoot, '.vh-clone-stage-'));
      if (entries.length > 1) await fs.mkdir(path.join(stage, 'mods'), { mode: 0o700 });
      const files = [];
      emit('copying', 0, entries.length);
      for (const entry of entries) {
        cancel(signal);
        const target = path.join(stage, ...entry.relative.split('/'));
        const info = await copyJar(entry.source, target, entry.stat, signal);
        files.push({ path: entry.relative, ...info });
        emit('copying', files.length, entries.length);
      }
      emit('verifying', 0, files.length);
      for (const [index, file] of files.entries()) {
        await verifyFile(path.join(stage, ...file.path.split('/')), file, signal);
        emit('verifying', index + 1, files.length);
      }
      await fs.writeFile(path.join(stage, 'sandbox-manifest.json'), JSON.stringify({ version: 1, serverJar, files }), { flag: 'wx', mode: 0o600, flush: true });
      cancel(signal);
      await authorize();
      cancel(signal);
      emit('promoting', files.length, files.length);
      cancel(signal);
      try { await fs.lstat(destination); throw failure('EEXIST', 'Clone destination already exists'); }
      catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
      await fs.rename(stage, destination);
      promoted = true;
      emit('completed', files.length, files.length);
      return { operationId, path: destination, files };
    } catch (cause) {
      const code = ['INVALID_ARGUMENT', 'FORBIDDEN', 'CANCELLED', 'CLONE_BUSY', 'LIMIT_EXCEEDED', 'SOURCE_CHANGED', 'VERIFY_FAILED', 'EEXIST', 'ENOSPC'].includes(cause?.code) ? cause.code : 'CLONE_FAILED';
      emit(code === 'CANCELLED' ? 'cancelled' : 'failed');
      if (code === cause?.code) throw cause;
      throw failure(code, 'Sandbox clone failed');
    } finally {
      if (stage && !promoted) { try { await fs.rm(stage, { recursive: true, force: true }); } catch { emit('cleanup-warning'); } }
      if (lockOwned) {
        try { const stat = await fs.lstat(lockPath); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 || await fs.readFile(lockPath, 'utf8') !== operationId) throw Error('Clone lock changed'); await fs.unlink(lockPath); }
        catch { emit('cleanup-warning'); }
      }
    }
  };
}
