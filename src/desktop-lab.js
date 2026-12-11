import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { requirePermission } from './authorization.js';
import { acquireServerLock } from './server-lock.js';
import { createSandboxCloneService } from './sandbox-clone.js';
import { createDependencyRepair } from './dependency-repair.js';
import { createModrinthCandidates } from './modrinth-candidates.js';
import { verifyRevision } from './revision-integrity.js';
import { createSandboxUpdate } from './sandbox-update.js';

const owner = { id: 'local-owner', grants: [{ role: 'administrator', serverId: '*' }] };
const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
function safeName(value) { return typeof value === 'string' && value.length > 0 && value.length <= 180 && value !== '.' && value !== '..' && !/[<>:"/\\|?*\x00-\x1f]/.test(value) && !/[. ]$/.test(value) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value); }
function overlap(a, b) { const inside = (x, y) => { const r = path.relative(x, y); return !r || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)); }; return inside(a, b) || inside(b, a); }
function check(signal) { if (signal.aborted) fail('CANCELLED', 'Lab job cancelled'); }
function same(a, b) { return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs; }
async function rejectLinks(file) {
  const absolute = path.resolve(file), parsed = path.parse(absolute);
  let current = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if ((await fs.lstat(current)).isSymbolicLink()) fail('INVALID_ARGUMENT', 'Candidate path must not use links');
  }
}

/** Offline preparation only; never launches JARs or accepts the Minecraft EULA. */
export function createDesktopLab({ stateRoot, selectedServer, serverRunning, acquireMutation, resolvePrincipal, fetcher = fetch }) {
  if (!path.isAbsolute(stateRoot) || typeof selectedServer !== 'function' || typeof serverRunning !== 'function' || typeof acquireMutation !== 'function' || typeof resolvePrincipal !== 'function') fail('INVALID_ARGUMENT', 'Invalid lab dependencies');
  const jobs = new Map();
  const modrinth = createModrinthCandidates({ fetcher });
  let active = null, closed = false;
  const resolve = async id => id === owner.id ? owner : resolvePrincipal(id);
  async function authorize(actor, serverId) {
    let current; try { current = await resolve(actor.id); } catch { fail('FORBIDDEN', 'Authorization unavailable'); }
    if (!current || current.id !== actor.id) fail('FORBIDDEN', 'Authorization unavailable');
    requirePermission(current, 'sandbox.run', serverId);
  }
  function current(actor = owner) {
    if (closed) fail('LAB_UNAVAILABLE', 'Lab is closed');
    const server = selectedServer();
    if (!server) fail('SERVER_UNAVAILABLE', 'Select a server first');
    const serverId = createHash('sha256').update(server).digest('hex');
    requirePermission(actor, 'sandbox.run', serverId);
    return { actor, server, serverId };
  }
  async function roots(server, serverId) {
    const rootStat = await fs.lstat(stateRoot);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || (process.platform !== 'win32' && (rootStat.mode & 0o077))) fail('INVALID_ARGUMENT', 'Invalid private state root');
    const state = await fs.realpath(stateRoot), serverReal = await fs.realpath(server), base = path.join(state, 'lab', serverId);
    if (overlap(serverReal, base)) fail('INVALID_ARGUMENT', 'Lab must be separate from the server');
    for (const dir of [path.join(state, 'lab'), base, path.join(base, 'clones'), path.join(base, 'revisions'), path.join(base, 'candidates')]) {
      await fs.mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const st = await fs.lstat(dir);
      if (!st.isDirectory() || st.isSymbolicLink() || (process.platform !== 'win32' && (st.mode & 0o077))) fail('INVALID_ARGUMENT', 'Lab directory must be private and real');
    }
    return { productionRoot: serverReal, sandboxRoot: path.join(base, 'clones'), revisionRoot: path.join(base, 'revisions'), candidateRoot: path.join(base, 'candidates') };
  }
  function snapshot(job) { return { jobId: job.id, kind: job.kind, status: job.status, phase: job.phase, completed: job.completed, total: job.total, result: structuredClone(job.result), errorCode: job.errorCode }; }
  function lookup(id, serverId) { const job = jobs.get(id); if (!job || job.serverId !== serverId) fail('NOT_FOUND', 'Lab job not found'); return job; }
  async function importCandidate(data, dirs, signal, actor, serverId) {
    if (actor.id !== owner.id) fail('FORBIDDEN', 'Only the local owner may import candidates');
    if (!data || data.confirmed !== true || typeof data.source !== 'string' || !path.isAbsolute(data.source) || !safeName(data.candidateName) || !data.candidateName.toLowerCase().endsWith('.jar')) fail('INVALID_ARGUMENT', 'Confirm a local candidate JAR');
    await rejectLinks(data.source);
    const stat = await fs.lstat(data.source);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 * 1024) fail('INVALID_ARGUMENT', 'Candidate must be a bounded regular file');
    const input = await fs.open(data.source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const temporary = path.join(dirs.candidateRoot, '.vh-import-' + randomUUID()), target = path.join(dirs.candidateRoot, data.candidateName);
    let output;
    try {
      if (!same(stat, await input.stat())) fail('SOURCE_CHANGED', 'Candidate changed');
      output = await fs.open(temporary, 'wx', 0o600);
      const buffer = Buffer.allocUnsafe(64 * 1024), hash = createHash('sha256'); let count = 0;
      for (;;) {
        check(signal);
        const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
        if (!bytesRead) break;
        count += bytesRead;
        if (count > stat.size || count > 64 * 1024 * 1024) fail('SOURCE_CHANGED', 'Candidate changed');
        hash.update(buffer.subarray(0, bytesRead));
        let offset = 0; while (offset < bytesRead) { const written = await output.write(buffer, offset, bytesRead - offset, null); if (!written.bytesWritten) fail('IMPORT_FAILED', 'Candidate copy failed'); offset += written.bytesWritten; }
      }
      await output.sync();
      if (count !== stat.size || !same(stat, await input.stat()) || !same(stat, await fs.lstat(data.source))) fail('SOURCE_CHANGED', 'Candidate changed');
      check(signal); await authorize(actor, serverId); check(signal);
      await fs.link(temporary, target);
      return { candidateName: data.candidateName, size: count, sha256: hash.digest('hex') };
    } finally { await output?.close(); await input.close(); await fs.unlink(temporary).catch(() => {}); }
  }
  return {
    async candidateOptions(data, actor = owner) {
      const ctx = current(actor);
      if (actor.id !== owner.id) fail('FORBIDDEN', 'Only the local owner may search candidates');
      await authorize(actor, ctx.serverId);
      const result = await modrinth.list(data);
      await authorize(actor, ctx.serverId);
      if (selectedServer() !== ctx.server) fail('SERVER_UNAVAILABLE', 'Server changed');
      return result;
    },
    async list(actor = owner) {
      const ctx = current(actor); await authorize(actor, ctx.serverId);
      const dirs = await roots(ctx.server, ctx.serverId);
      const names = async (dir, directory) => (await fs.readdir(dir, { withFileTypes: true })).filter(item => !item.name.startsWith('.') && safeName(item.name) && (directory ? item.isDirectory() : item.isFile() && item.name.toLowerCase().endsWith('.jar'))).map(item => item.name).sort();
      const result = { clones: await names(dirs.sandboxRoot, true), revisions: await names(dirs.revisionRoot, true), candidates: await names(dirs.candidateRoot, false) };
      await authorize(actor, ctx.serverId);
      if (selectedServer() !== ctx.server) fail('SERVER_UNAVAILABLE', 'Server changed');
      return result;
    },
    start(kind, data, actor = owner) {
      const ctx = current(actor);
      if (!['clone', 'repair', 'update', 'import', 'download', 'verify'].includes(kind) || !data || data.confirmed !== true) fail('INVALID_ARGUMENT', 'Confirm the lab operation');
      if (['import', 'download'].includes(kind) && actor.id !== owner.id) fail('FORBIDDEN', 'Only the local owner may add candidates');
      try { data = structuredClone(data); } catch { fail('INVALID_ARGUMENT', 'Invalid lab operation'); }
      if (serverRunning()) fail('SERVER_RUNNING', 'Stop the managed server before lab operations');
      if (active) fail('LAB_BUSY', 'A lab job is already running');
      const release = acquireMutation();
      for (const [id, item] of jobs) { if (jobs.size < 16) break; if (item.status !== 'running') jobs.delete(id); }
      const job = { id: randomUUID(), serverId: ctx.serverId, kind, status: 'running', phase: 'queued', completed: 0, total: 0, result: null, errorCode: null, controller: new AbortController(), settled: null };
      jobs.set(job.id, job); active = job;
      job.settled = (async () => {
        let lock;
        try {
          await authorize(actor, ctx.serverId); check(job.controller.signal);
          if (selectedServer() !== ctx.server || serverRunning()) fail('SERVER_UNAVAILABLE', 'Server changed');
          const dirs = await roots(ctx.server, ctx.serverId);
          lock = await acquireServerLock(ctx.server, stateRoot);
          check(job.controller.signal);
          const options = { signal: job.controller.signal, onProgress: event => { job.phase = event.phase; job.completed = event.completed ?? 0; job.total = event.total ?? 0; } };
          if (kind === 'import') return await importCandidate(data, dirs, job.controller.signal, actor, ctx.serverId);
          if (kind === 'download') return await modrinth.download({ ...data, candidateRoot: dirs.candidateRoot }, { ...options, authorize: () => authorize(actor, ctx.serverId) });
          if (kind === 'verify') {
            if (!safeName(data.revisionName)) fail('INVALID_ARGUMENT', 'Invalid revision name');
            const result = await verifyRevision(path.join(dirs.revisionRoot, data.revisionName), options);
            await authorize(actor, ctx.serverId); check(job.controller.signal);
            return { revisionName: data.revisionName, ...result };
          }
          if (kind === 'clone') {
            const clone = createSandboxCloneService({ resolveRoots: async () => ({ serverRoot: ctx.server, sandboxRoot: dirs.sandboxRoot }), resolvePrincipal: resolve });
            const result = await clone({ principal: actor, serverId: ctx.serverId, serverJar: data.serverJar, cloneName: data.cloneName }, options);
            return { operationId: result.operationId, cloneName: data.cloneName, files: result.files };
          }
          if (kind === 'update') {
            const update = createSandboxUpdate({ resolveRoots: async () => dirs, resolvePrincipal: resolve });
            const result = await update({ principal: actor, serverId: ctx.serverId, cloneName: data.cloneName, revisionName: data.revisionName, targetName: data.targetName, candidateName: data.candidateName }, options);
            return { ...result, findings: result.findings.slice(0, 200), findingsTruncated: result.findings.length > 200 };
          }
          const repair = createDependencyRepair({ resolveRoots: async () => dirs, resolvePrincipal: resolve });
          const result = await repair({ principal: actor, serverId: ctx.serverId, cloneName: data.cloneName, revisionName: data.revisionName, candidateName: data.candidateName, dependency: data.dependency }, options);
          const verified = await verifyRevision(result.path, options);
          await authorize(actor, ctx.serverId); check(job.controller.signal);
          return { operationId: result.operationId, revisionName: data.revisionName, revisionDigest: verified.revisionDigest, dependency: result.dependency, candidate: result.candidate, findings: result.findings.slice(0, 200), findingsTruncated: result.findings.length > 200 };
        } finally { try { await lock?.release(); } finally { release(); } }
      })().then(result => { job.result = result; job.status = 'succeeded'; job.phase = 'completed'; }, error => { job.errorCode = typeof error?.code === 'string' && /^[A-Z_]{1,40}$/.test(error.code) ? error.code : 'LAB_FAILED'; job.status = job.errorCode === 'CANCELLED' ? 'cancelled' : 'failed'; job.phase = job.status; }).finally(() => { if (active === job) active = null; });
      return snapshot(job);
    },
    status(id, actor = owner) { const ctx = current(actor); return snapshot(lookup(id, ctx.serverId)); },
    cancel(id, actor = owner) { const ctx = current(actor), job = lookup(id, ctx.serverId); if (job.status !== 'running') fail('NOT_RUNNING', 'Lab job is no longer running'); job.controller.abort(); return { accepted: true }; },
    async shutdown() { closed = true; if (active) { active.controller.abort(); await active.settled; } },
  };
}
