import { promises as fs, constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { requirePermission } from './authorization.js';
import { createSandboxCloneService } from './sandbox-clone.js';
import { verifyRevision } from './revision-integrity.js';
import { readModJar } from './archive.js';
import { inspectServer } from './inspect.js';
import { hasBlockingRegression } from './dependency-repair.js';

const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const cancel = signal => { if (signal?.aborted) fail('CANCELLED', 'Update preparation cancelled'); };
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const safeName = name => typeof name === 'string' && name.length > 0 && name.length <= 180 && name !== '.' && name !== '..' && !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
const overlaps = (a, b) => { const inside = (x, y) => { const r = path.relative(x, y); return !r || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)); }; return inside(a, b) || inside(b, a); };
async function directory(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) fail('INVALID_ARGUMENT', 'Invalid configured directory');
  const st = await fs.lstat(value);
  if (!st.isDirectory() || st.isSymbolicLink()) fail('INVALID_ARGUMENT', 'Expected a real directory');
  return fs.realpath(value);
}
async function copyCandidate(source, target, expected, signal) {
  const input = await fs.open(source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); let output;
  try {
    if (!same(expected, await input.stat())) fail('SOURCE_CHANGED', 'Candidate changed');
    output = await fs.open(target, 'wx', 0o600);
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(64 * 1024); let size = 0;
    for (;;) {
      cancel(signal);
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null); if (!bytesRead) break;
      size += bytesRead; if (size > expected.size || size > 64 * 1024 * 1024) fail('SOURCE_CHANGED', 'Candidate changed');
      hash.update(buffer.subarray(0, bytesRead));
      let offset = 0; while (offset < bytesRead) { const result = await output.write(buffer, offset, bytesRead - offset, null); if (!result.bytesWritten) fail('UPDATE_FAILED', 'Candidate copy failed'); offset += result.bytesWritten; }
    }
    await output.sync();
    if (size !== expected.size || !same(expected, await input.stat()) || !same(expected, await fs.lstat(source))) fail('SOURCE_CHANGED', 'Candidate changed');
    return { size, sha256: hash.digest('hex') };
  } finally { await output?.close(); await input.close(); }
}
function rootFabric(metadata) { return metadata.filter(item => item.loader === 'fabric' && !item.nestedIn && ['*', 'server'].includes(item.environment) && !item.parentClientOnly); }

/** Prepare a replacement revision offline; this never executes a JAR or modifies production. */
export function createSandboxUpdate({ resolveRoots, resolvePrincipal }) {
  if (typeof resolveRoots !== 'function' || typeof resolvePrincipal !== 'function') fail('INVALID_ARGUMENT', 'Invalid update dependencies');
  return async function prepare(request, { signal, onProgress = () => {} } = {}) {
    const { principal, serverId, cloneName, revisionName, targetName, candidateName } = request || {};
    if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' || serverId.length > 256 || ![cloneName, revisionName, targetName, candidateName].every(safeName) || !targetName.toLowerCase().endsWith('.jar') || !candidateName.toLowerCase().endsWith('.jar') || typeof onProgress !== 'function') fail('INVALID_ARGUMENT', 'Invalid update request');
    requirePermission(principal, 'sandbox.run', serverId);
    const operationId = randomUUID(), ownerId = principal.id;
    const emit = phase => { try { Promise.resolve(onProgress({ operationId, serverId, phase })).catch(() => {}); } catch {} };
    const authorize = async () => { let current; try { current = await resolvePrincipal(ownerId); } catch { fail('FORBIDDEN', 'Authorization unavailable'); } if (!current || current.id !== ownerId) fail('FORBIDDEN', 'Authorization unavailable'); requirePermission(current, 'sandbox.run', serverId); };
    let stageRoot, revisionRoot, lockPath, lockOwned = false;
    try {
      cancel(signal); await authorize();
      const configured = await resolveRoots(serverId);
      const productionRoot = await directory(configured?.productionRoot), sandboxRoot = await directory(configured?.sandboxRoot), candidates = await directory(configured?.candidateRoot);
      revisionRoot = await directory(configured?.revisionRoot);
      const roots = [productionRoot, sandboxRoot, revisionRoot, candidates];
      for (let i = 0; i < roots.length; i++) for (let j = i + 1; j < roots.length; j++) if (overlaps(roots[i], roots[j])) fail('INVALID_ARGUMENT', 'Update directories must be separate');
      const cloneRoot = await directory(path.join(sandboxRoot, cloneName));
      if (path.dirname(path.relative(sandboxRoot, cloneRoot)) !== '.') fail('INVALID_ARGUMENT', 'Invalid clone');
      const base = await verifyRevision(cloneRoot, { signal });
      const candidate = path.join(candidates, candidateName), candidateStat = await fs.lstat(candidate);
      if (!candidateStat.isFile() || candidateStat.isSymbolicLink() || candidateStat.size > 64 * 1024 * 1024) fail('INVALID_ARGUMENT', 'Candidate must be a bounded regular JAR');
      const candidateMeta = rootFabric(await readModJar(candidate));
      const targetMeta = rootFabric(await readModJar(path.join(cloneRoot, 'mods', targetName)));
      if (candidateMeta.length !== 1 || targetMeta.length !== 1 || candidateMeta[0].id !== targetMeta[0].id || candidateMeta[0].sha512 === targetMeta[0].sha512) fail('INCOMPATIBLE_CANDIDATE', 'Candidate must replace the same Fabric mod with different bytes');
      const lockKey = process.platform === 'win32' ? revisionName.toLowerCase() : revisionName;
      lockPath = path.join(revisionRoot, '.vh-update-' + createHash('sha256').update(lockKey).digest('hex') + '.lock');
      try { await fs.writeFile(lockPath, operationId, { flag: 'wx', mode: 0o600, flush: true }); lockOwned = true; }
      catch (error) { if (error.code === 'EEXIST') fail('UPDATE_BUSY', 'Revision destination is locked'); throw error; }
      const destination = path.join(revisionRoot, revisionName);
      try { await fs.lstat(destination); fail('EEXIST', 'Revision already exists'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      stageRoot = await fs.mkdtemp(path.join(revisionRoot, '.vh-update-stage-'));
      if (path.dirname(stageRoot) !== revisionRoot) fail('INVALID_ARGUMENT', 'Invalid staging directory');
      emit('cloning'); cancel(signal);
      const clone = createSandboxCloneService({ resolveRoots: async () => ({ serverRoot: cloneRoot, sandboxRoot: stageRoot }), resolvePrincipal });
      const staged = await clone({ principal, serverId, serverJar: base.serverJar, cloneName: 'revision' }, { signal });
      const fingerprint = files => JSON.stringify(files.map(file => [file.path, file.size, file.sha256]).sort((a, b) => a[0].localeCompare(b[0], 'en')));
      if (fingerprint(staged.files) !== fingerprint(base.files)) fail('SOURCE_CHANGED', 'Clone changed during preparation');
      emit('analyzing'); cancel(signal);
      const before = await inspectServer(staged.path, { offline: true });
      if (before.items.some(item => item.error || (item.meta?.loader === 'fabric' && !['*', 'server', 'client'].includes(item.meta.environment)))) fail('ANALYSIS_INCOMPLETE', 'Clone metadata is unreadable or ambiguous');
      const mods = path.join(staged.path, 'mods'), target = path.join(mods, targetName), temp = path.join(mods, '.vh-update-' + randomUUID() + '.tmp');
      emit('copying'); cancel(signal);
      const replacement = await copyCandidate(candidate, temp, candidateStat, signal);
      const stagedMeta = rootFabric(await readModJar(temp));
      if (stagedMeta.length !== 1 || stagedMeta[0].sha512 !== candidateMeta[0].sha512 || stagedMeta[0].id !== targetMeta[0].id) fail('SOURCE_CHANGED', 'Candidate changed during copy');
      await fs.rename(temp, target);
      emit('verifying'); cancel(signal);
      const after = await inspectServer(staged.path, { offline: true });
      if (after.items.some(item => item.error || (item.meta?.loader === 'fabric' && !['*', 'server', 'client'].includes(item.meta.environment))) || hasBlockingRegression(before.findings, after.findings)) fail('UPDATE_REGRESSION', 'Candidate introduces unresolved metadata findings');
      const manifestPath = path.join(staged.path, 'sandbox-manifest.json');
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      const baseFiles = structuredClone(manifest.files), index = manifest.files.findIndex(file => file.path === 'mods/' + targetName);
      if (index < 0) fail('INVALID_REVISION', 'Target mod is not in the clone');
      manifest.files[index] = { path: 'mods/' + targetName, ...replacement };
      manifest.update = { serverId, targetName, candidateName, baseFiles };
      const manifestTemp = path.join(staged.path, '.vh-update-manifest.tmp');
      await fs.writeFile(manifestTemp, JSON.stringify(manifest), { flag: 'wx', mode: 0o600, flush: true });
      await fs.rename(manifestTemp, manifestPath);
      const verified = await verifyRevision(staged.path, { signal });
      cancel(signal); await authorize(); cancel(signal); emit('promoting'); cancel(signal);
      try { await fs.lstat(destination); fail('EEXIST', 'Revision already exists'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await fs.rename(staged.path, destination);
      emit('completed');
      return { operationId, revisionName, revisionDigest: verified.revisionDigest, targetName, candidateName, modId: targetMeta[0].id, beforeVersion: targetMeta[0].version, afterVersion: candidateMeta[0].version, findings: after.findings };
    } catch (error) {
      const known = ['INVALID_ARGUMENT', 'FORBIDDEN', 'CANCELLED', 'LIMIT_EXCEEDED', 'INCOMPATIBLE_CANDIDATE', 'ANALYSIS_INCOMPLETE', 'SOURCE_CHANGED', 'UPDATE_REGRESSION', 'UPDATE_BUSY', 'EEXIST', 'ENOSPC', 'INVALID_REVISION', 'VERIFY_FAILED', 'REVISION_CHANGED'];
      const code = known.includes(error?.code) ? error.code : 'UPDATE_FAILED';
      emit(code === 'CANCELLED' ? 'cancelled' : 'failed');
      if (code === error?.code) throw error;
      fail(code, 'Update preparation failed');
    } finally {
      if (stageRoot && path.dirname(stageRoot) === revisionRoot) { try { await fs.rm(stageRoot, { recursive: true, force: true }); } catch { emit('cleanup-warning'); } }
      if (lockOwned) { try { const st = await fs.lstat(lockPath); if (!st.isFile() || st.isSymbolicLink() || st.size > 128 || await fs.readFile(lockPath, 'utf8') !== operationId) throw Error('Update lock changed'); await fs.unlink(lockPath); } catch { emit('cleanup-warning'); } }
    }
  };
}
