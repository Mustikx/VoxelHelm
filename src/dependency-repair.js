import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { readModJar } from './archive.js';
import { inspectServer, matchesVersion } from './inspect.js';
import { createSandboxCloneService } from './sandbox-clone.js';
import { requirePermission } from './authorization.js';

function failure(code, message) { return Object.assign(new Error(message), { code }); }
function cancel(signal) { if (signal?.aborted) throw failure('CANCELLED', 'Repair cancelled'); }
function validName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 180 && name !== '.' && name !== '..' &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}
async function realDirectory(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw failure('INVALID_ARGUMENT', 'Invalid configured directory');
  const st = await fs.lstat(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw failure('INVALID_ARGUMENT', 'Expected a real directory');
  return fs.realpath(dir);
}
function overlaps(a, b) {
  const inside = (root, target) => { const rel = path.relative(root, target); return !rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)); };
  return inside(a, b) || inside(b, a);
}
function issueKey(item) { return JSON.stringify([item.kind, item.mod, item.dependency, item.range]); }
const blockingKinds = new Set(['potential-missing', 'version-mismatch', 'potential-breaks', 'potential-conflicts', 'duplicate', 'unreadable', 'environment-version-mismatch']);
export function hasBlockingRegression(before, after) {
  const counts = items => {
    const result = new Map();
    for (const item of items.filter(item => blockingKinds.has(item.kind))) {
      const key = issueKey(item);
      result.set(key, (result.get(key) || 0) + 1);
    }
    return result;
  };
  const previous = counts(before), updated = counts(after);
  return [...updated].some(([key, count]) => count > (previous.get(key) || 0));
}
async function copyCandidate(source, target, expected, signal) {
  const input = await fs.open(source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  let output;
  const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
  try {
    if (!same(expected, await input.stat())) throw failure('SOURCE_CHANGED', 'Candidate changed');
    output = await fs.open(target, 'wx', 0o600);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let size = 0;
    for (;;) {
      cancel(signal);
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > expected.size || size > 64 * 1024 * 1024) throw failure('SOURCE_CHANGED', 'Candidate changed');
      let offset = 0;
      while (offset < bytesRead) {
        const { bytesWritten } = await output.write(buffer, offset, bytesRead - offset, null);
        if (!bytesWritten) throw failure('REPAIR_FAILED', 'Candidate copy failed');
        offset += bytesWritten;
      }
    }
    await output.sync();
    if (size !== expected.size || !same(expected, await input.stat()) || !same(expected, await fs.lstat(source))) throw failure('SOURCE_CHANGED', 'Candidate changed');
  } finally { await output?.close(); await input.close(); }
}
async function digestFile(file, signal) {
  const h = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const digest = createHash('sha256'), buffer = Buffer.allocUnsafe(64 * 1024);
    let size = 0;
    for (;;) {
      cancel(signal);
      const { bytesRead } = await h.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > 64 * 1024 * 1024) throw failure('LIMIT_EXCEEDED', 'Candidate is too large');
      digest.update(buffer.subarray(0, bytesRead));
    }
    return { size, sha256: digest.digest('hex') };
  } finally { await h.close(); }
}

/** Create a new lab revision with a locally supplied Fabric dependency candidate. */
export function createDependencyRepair({ resolveRoots, resolvePrincipal }) {
  if (typeof resolveRoots !== 'function' || typeof resolvePrincipal !== 'function') throw failure('INVALID_ARGUMENT', 'Invalid repair dependencies');
  return async function repair(request, options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw failure('INVALID_ARGUMENT', 'Invalid repair options');
    const { signal, onProgress = () => {} } = options;
    if (!request || typeof request !== 'object' || Array.isArray(request) || typeof onProgress !== 'function') throw failure('INVALID_ARGUMENT', 'Invalid repair request');
    const { principal, serverId, cloneName, revisionName, candidateName, dependency } = request;
    if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' || serverId.length > 256 ||
        !validName(cloneName) || !validName(revisionName) || !validName(candidateName) || !candidateName.toLowerCase().endsWith('.jar') ||
        typeof dependency !== 'string' || !/^[a-z][a-z0-9_-]{1,63}$/.test(dependency)) throw failure('INVALID_ARGUMENT', 'Invalid repair request');
    requirePermission(principal, 'sandbox.run', serverId);
    const ownerId = principal.id, operationId = randomUUID();
    let stageRoot, lockPath, lockOwned = false;
    const emit = phase => { try { Promise.resolve(onProgress({ operationId, serverId, phase })).catch(() => {}); } catch {} };
    const authorize = async () => {
      let current;
      try { current = await resolvePrincipal(ownerId); } catch { throw failure('FORBIDDEN', 'Authorization unavailable'); }
      if (!current || current.id !== ownerId) throw failure('FORBIDDEN', 'Authorization unavailable');
      requirePermission(current, 'sandbox.run', serverId);
    };
    try {
      cancel(signal); await authorize();
      const roots = await resolveRoots(serverId);
      const productionRoot = await realDirectory(roots?.productionRoot), sandboxRoot = await realDirectory(roots?.sandboxRoot), revisionRoot = await realDirectory(roots?.revisionRoot), candidateRoot = await realDirectory(roots?.candidateRoot);
      if (overlaps(productionRoot, sandboxRoot) || overlaps(productionRoot, revisionRoot) || overlaps(productionRoot, candidateRoot) || overlaps(sandboxRoot, revisionRoot) || overlaps(candidateRoot, revisionRoot) || overlaps(candidateRoot, sandboxRoot)) throw failure('INVALID_ARGUMENT', 'Repair directories must be separate');
      const source = await realDirectory(path.join(sandboxRoot, cloneName));
      if (path.dirname(path.relative(sandboxRoot, source)) !== '.') throw failure('INVALID_ARGUMENT', 'Invalid clone');
      const manifestPath = path.join(source, 'sandbox-manifest.json');
      const manifestStat = await fs.lstat(manifestPath);
      if (!manifestStat.isFile() || manifestStat.isSymbolicLink() || manifestStat.size > 1024 * 1024) throw failure('INVALID_ARGUMENT', 'Invalid clone manifest');
      let sourceManifest;
      try { sourceManifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')); } catch { throw failure('INVALID_ARGUMENT', 'Invalid clone manifest'); }
      if (sourceManifest?.version !== 1 || !validName(sourceManifest.serverJar) || !sourceManifest.serverJar.toLowerCase().endsWith('.jar')) throw failure('INVALID_ARGUMENT', 'Invalid clone manifest');
      const candidate = path.join(candidateRoot, candidateName), candidateStat = await fs.lstat(candidate);
      if (!candidateStat.isFile() || candidateStat.isSymbolicLink() || candidateStat.size > 64 * 1024 * 1024) throw failure('INVALID_ARGUMENT', 'Candidate must be a regular bounded JAR');
      const candidateMetas = await readModJar(candidate);
      const providers = candidateMetas.filter(meta => meta.loader === 'fabric' && ['*', 'server'].includes(meta.environment) && !meta.parentClientOnly && (meta.id === dependency || meta.provides?.includes(dependency)));
      if (providers.length !== 1) throw failure('INCOMPATIBLE_CANDIDATE', 'Candidate does not uniquely provide the dependency');
      const lockKey = process.platform === 'win32' ? revisionName.toLowerCase() : revisionName;
      lockPath = path.join(revisionRoot, '.vh-repair-' + createHash('sha256').update(lockKey).digest('hex') + '.lock');
      try { await fs.writeFile(lockPath, operationId, { flag: 'wx', mode: 0o600, flush: true }); lockOwned = true; }
      catch (cause) { if (cause.code === 'EEXIST') throw failure('REPAIR_BUSY', 'Revision destination is locked'); throw cause; }
      const destination = path.join(revisionRoot, revisionName);
      try { await fs.lstat(destination); throw failure('EEXIST', 'Revision already exists'); }
      catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
      cancel(signal);
      stageRoot = await fs.mkdtemp(path.join(revisionRoot, '.vh-repair-stage-'));
      const clone = createSandboxCloneService({ resolveRoots: async () => ({ serverRoot: source, sandboxRoot: stageRoot }), resolvePrincipal });
      emit('cloning');
      const staged = await clone({ principal, serverId, serverJar: sourceManifest.serverJar, cloneName: 'revision' }, { signal });
      cancel(signal); emit('analyzing');
      const before = await inspectServer(staged.path, { offline: true });
      if (before.items.some(item => item.error || (item.meta?.loader === 'fabric' && !['*', 'server', 'client'].includes(item.meta.environment)))) throw failure('ANALYSIS_INCOMPLETE', 'Clone metadata is unreadable or ambiguous');
      const missing = before.findings.filter(item => item.kind === 'potential-missing' && item.dependency === dependency);
      if (!missing.length || missing.some(item => matchesVersion(providers[0].version, item.range) !== true)) throw failure('INCOMPATIBLE_CANDIDATE', 'Candidate does not satisfy detected requirements');
      const mods = path.join(staged.path, 'mods');
      await fs.mkdir(mods, { recursive: true, mode: 0o700 });
      if ((await fs.readdir(mods)).some(name => name.toLowerCase() === candidateName.toLowerCase())) throw failure('EEXIST', 'Mod filename already exists');
      cancel(signal); emit('adding'); cancel(signal);
      const target = path.join(mods, candidateName);
      await copyCandidate(candidate, target, candidateStat, signal);
      const stagedMetas = await readModJar(target);
      if (!stagedMetas.length || stagedMetas[0].sha512 !== candidateMetas[0]?.sha512) throw failure('SOURCE_CHANGED', 'Candidate changed during copy');
      cancel(signal); emit('verifying');
      const after = await inspectServer(staged.path, { offline: true });
      if (after.items.some(item => item.error || (item.meta?.loader === 'fabric' && !['*', 'server', 'client'].includes(item.meta.environment))) ||
          after.findings.some(item => item.kind === 'potential-missing' && item.dependency === dependency) ||
          hasBlockingRegression(before.findings, after.findings)) throw failure('REPAIR_REGRESSION', 'Candidate introduces unresolved metadata findings');
      const manifest = JSON.parse(await fs.readFile(path.join(staged.path, 'sandbox-manifest.json'), 'utf8'));
      manifest.repair = { serverId, dependency, candidateName, baseFiles: structuredClone(manifest.files) };
      manifest.files.push({ path: 'mods/' + candidateName, ...(await digestFile(target, signal)) });
      const tempManifest = path.join(staged.path, '.repair-manifest.tmp');
      await fs.writeFile(tempManifest, JSON.stringify(manifest), { flag: 'wx', mode: 0o600, flush: true });
      await fs.rename(tempManifest, path.join(staged.path, 'sandbox-manifest.json'));
      cancel(signal); await authorize(); cancel(signal); emit('promoting'); cancel(signal);
      try { await fs.lstat(destination); throw failure('EEXIST', 'Revision already exists'); }
      catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
      await fs.rename(staged.path, destination);
      emit('completed');
      return { operationId, path: destination, dependency, candidate: candidateName, findings: after.findings };
    } catch (cause) {
      const code = ['INVALID_ARGUMENT', 'FORBIDDEN', 'CANCELLED', 'LIMIT_EXCEEDED', 'INCOMPATIBLE_CANDIDATE', 'ANALYSIS_INCOMPLETE', 'SOURCE_CHANGED', 'REPAIR_REGRESSION', 'REPAIR_BUSY', 'EEXIST', 'ENOSPC'].includes(cause?.code) ? cause.code : 'REPAIR_FAILED';
      emit(code === 'CANCELLED' ? 'cancelled' : 'failed');
      if (code === cause?.code) throw cause;
      throw failure(code, 'Dependency repair failed');
    } finally {
      if (stageRoot) { try { await fs.rm(stageRoot, { recursive: true, force: true }); } catch { emit('cleanup-warning'); } }
      if (lockOwned) {
        try { const stat = await fs.lstat(lockPath); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 || await fs.readFile(lockPath, 'utf8') !== operationId) throw Error('Repair lock changed'); await fs.unlink(lockPath); }
        catch { emit('cleanup-warning'); }
      }
    }
  };
}
