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
import { createSandboxLabManager } from './sandbox-lab-manager.js';
import { createModIsolation } from './mod-isolation.js';
import { diagnoseDependenciesOffline, extractDependencyGraph, createDependencyResolver } from './dependency-resolver.js';
import { inspectServer } from './inspect.js';
import { createBootVerification } from './boot-verification.js';
import { probeIsolatedRuntime, createContainerBootRunner, createBootReceiptRegistry, DEFAULT_ISOLATED_IMAGE } from './isolated-runtime.js';
import { createRepairDeployment } from './repair-deployment.js';
import { createSafeModUpdatePipeline } from './safe-mod-update.js';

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

/** Desktop Lab coordinator wiring Sandbox, Isolation, Dependency Repair, Boot Verification, Deployment, and Safe Updates. */
export function createDesktopLab({
  stateRoot,
  selectedServer,
  serverRunning,
  acquireMutation,
  resolvePrincipal,
  getCurseForgeKey = async () => '',
  runtimePolicy = {},
  labLimits,
  runInVerifiedSandbox: customSandboxRunner = null,
  fetcher = fetch,
}) {
  if (!path.isAbsolute(stateRoot) || typeof selectedServer !== 'function' || typeof serverRunning !== 'function' || typeof acquireMutation !== 'function' || typeof resolvePrincipal !== 'function') fail('INVALID_ARGUMENT', 'Invalid lab dependencies');
  const jobs = new Map();
  const modrinth = createModrinthCandidates({ fetcher });
  const receiptRegistry = createBootReceiptRegistry();
  let active = null, closed = false;
  const resolve = async id => id === owner.id ? owner : resolvePrincipal(id);
  async function authorize(actor, serverId, permission = 'sandbox.run') {
    let current; try { current = await resolve(actor.id); } catch { fail('FORBIDDEN', 'Authorization unavailable'); }
    if (!current || current.id !== actor.id) fail('FORBIDDEN', 'Authorization unavailable');
    requirePermission(current, permission, serverId);
  }
  function current(actor = owner, permission = 'sandbox.run') {
    if (closed) fail('LAB_UNAVAILABLE', 'Lab is closed');
    const server = selectedServer();
    if (!server) fail('SERVER_UNAVAILABLE', 'Select a server first');
    const serverId = createHash('sha256').update(server).digest('hex');
    requirePermission(actor, permission, serverId);
    return { actor, server, serverId };
  }
  async function roots(server, serverId) {
    const rootStat = await fs.lstat(stateRoot);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || (process.platform !== 'win32' && (rootStat.mode & 0o077))) fail('INVALID_ARGUMENT', 'Invalid private state root');
    const state = await fs.realpath(stateRoot), serverReal = await fs.realpath(server), base = path.join(state, 'lab', serverId);
    if (overlap(serverReal, base)) fail('INVALID_ARGUMENT', 'Lab must be separate from the server');
    for (const dir of [
      path.join(state, 'lab'),
      base,
      path.join(base, 'clones'),
      path.join(base, 'revisions'),
      path.join(base, 'candidates'),
      path.join(base, 'backups'),
      path.join(base, 'deploy-state'),
    ]) {
      await fs.mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const st = await fs.lstat(dir);
      if (!st.isDirectory() || st.isSymbolicLink() || (process.platform !== 'win32' && (st.mode & 0o077))) fail('INVALID_ARGUMENT', 'Lab directory must be private and real');
    }
    return {
      productionRoot: serverReal,
      serverRoot: serverReal,
      sandboxRoot: path.join(base, 'clones'),
      revisionRoot: path.join(base, 'revisions'),
      candidateRoot: path.join(base, 'candidates'),
      backupRoot: path.join(base, 'backups'),
      stateRoot: path.join(base, 'deploy-state'),
    };
  }
  async function rootsForBoundServer(expectedServerId) {
    const server = selectedServer();
    if (!server) fail('SERVER_UNAVAILABLE', 'Select a server first');
    const actualId = createHash('sha256').update(server).digest('hex');
    if (actualId !== expectedServerId) fail('SERVER_UNAVAILABLE', 'Server selection changed');
    return roots(server, expectedServerId);
  }
  const labManager = createSandboxLabManager({ resolveRoots: rootsForBoundServer, resolvePrincipal: resolve, ...(labLimits ? { limits: labLimits } : {}) });
  const depResolver = createDependencyResolver({ resolveRoots: rootsForBoundServer, resolvePrincipal: resolve, fetcher });
  const resolveArtifactDir = async ({ serverId, artifactKind = 'revision', artifactId }) => {
    if (!safeName(artifactId)) fail('INVALID_ARGUMENT', 'Invalid artifact name');
    const dirs = await rootsForBoundServer(serverId);
    if (artifactKind === 'clone') return path.join(dirs.sandboxRoot, artifactId);
    if (artifactKind === 'revision') return path.join(dirs.revisionRoot, artifactId);
    fail('INVALID_ARGUMENT', 'Invalid artifactKind');
  };
  const makeBootRunner = () => typeof customSandboxRunner === 'function'
    ? customSandboxRunner
    : createContainerBootRunner({
        runtimePath: runtimePolicy.runtimePath || '',
        expectedRuntimeSha256: runtimePolicy.expectedRuntimeSha256 || '',
        image: runtimePolicy.image || DEFAULT_ISOLATED_IMAGE,
        resolveArtifactDir,
        resolveRevisionDir: (sid, revId) => resolveArtifactDir({ serverId: sid, artifactKind: 'revision', artifactId: revId }),
      });

  async function measureJarBytes(dir) {
    let total = 0;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isFile() && e.name.toLowerCase().endsWith('.jar')) {
        const st = await fs.lstat(full).catch(() => null);
        if (st && st.isFile()) total += st.size;
      } else if (e.isDirectory() && e.name === 'mods') {
        const mods = await fs.readdir(full, { withFileTypes: true }).catch(() => []);
        for (const m of mods) {
          if (m.isSymbolicLink() || !m.isFile() || !m.name.toLowerCase().endsWith('.jar')) continue;
          const mst = await fs.lstat(path.join(full, m.name)).catch(() => null);
          if (mst && mst.isFile()) total += mst.size;
        }
      }
    }
    return total;
  }

  async function estimateOperationBytes(dirs, serverDir, kind, data) {
    if (kind === 'clone') {
      const serverJarBytes = safeName(data?.serverJar)
        ? (await fs.lstat(path.join(serverDir, data.serverJar)).catch(() => null))?.size || 0
        : 0;
      let modsBytes = 0;
      const mods = await fs.readdir(path.join(serverDir, 'mods'), { withFileTypes: true }).catch(() => []);
      for (const m of mods) {
        if (!m.isSymbolicLink() && m.isFile() && m.name.toLowerCase().endsWith('.jar')) {
          modsBytes += (await fs.lstat(path.join(serverDir, 'mods', m.name)).catch(() => null))?.size || 0;
        }
      }
      return serverJarBytes + modsBytes + 4096;
    }
    if (kind === 'import') {
      if (typeof data?.source === 'string' && path.isAbsolute(data.source)) {
        const st = await fs.lstat(data.source).catch(() => null);
        if (st?.isFile()) return st.size;
      }
      return 64 * 1024 * 1024;
    }
    if (kind === 'download') {
      return 0; // Authoritative provider file.size is reserved via onFileMetadata before streaming
    }
    const cloneBytes = safeName(data?.cloneName)
      ? await measureJarBytes(path.join(dirs.sandboxRoot, data.cloneName))
      : 0;
    if (kind === 'repair' || kind === 'update') {
      const candBytes = safeName(data?.candidateName)
        ? (await fs.lstat(path.join(dirs.candidateRoot, data.candidateName)).catch(() => null))?.size || 0
        : 0;
      return cloneBytes + candBytes + 4096;
    }
    if (kind === 'resolve-repair' || kind === 'update-stage-verify') {
      return cloneBytes + 64 * 1024 * 1024;
    }
    if (kind === 'isolate') {
      if (safeName(data?.revisionName)) return (await measureJarBytes(path.join(dirs.revisionRoot, data.revisionName))) + 4096;
      return cloneBytes + 4096;
    }
    return 0;
  }
  const deployer = createRepairDeployment({
    resolveRoots: rootsForBoundServer,
    resolvePrincipal: resolve,
    resolveVerification: receiptRegistry.resolveVerification,
    serverStopped: async () => !serverRunning(),
  });
  const updatePipeline = createSafeModUpdatePipeline({
    resolveRoots: rootsForBoundServer,
    resolvePrincipal: resolve,
    runInVerifiedSandbox: makeBootRunner(),
    serverStopped: async () => !serverRunning(),
    fetcher,
    receiptRegistry,
  });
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
    async usage(actor = owner) {
      const ctx = current(actor);
      return labManager.inspectLabUsage({ principal: actor, serverId: ctx.serverId });
    },
    async cleanup(data, actor = owner) {
      const ctx = current(actor);
      if (serverRunning()) fail('SERVER_RUNNING', 'Stop the managed server before cleaning lab artifacts');
      const release = acquireMutation();
      let lock;
      try {
        lock = await acquireServerLock(ctx.server, stateRoot);
        return await labManager.cleanupArtifact({ principal: actor, serverId: ctx.serverId, kind: data?.kind, name: data?.name, confirmed: data?.confirmed === true });
      } finally {
        try { await lock?.release(); } finally { release(); }
      }
    },
    async recoverStale(data, actor = owner) {
      const ctx = current(actor);
      if (serverRunning()) fail('SERVER_RUNNING', 'Stop the managed server before recovering stale lab artifacts');
      const release = acquireMutation();
      let lock;
      try {
        lock = await acquireServerLock(ctx.server, stateRoot);
        return await labManager.recoverStaleLabArtifacts({ principal: actor, serverId: ctx.serverId, maxAgeMs: data?.maxAgeMs, confirmed: data?.confirmed === true });
      } finally {
        try { await lock?.release(); } finally { release(); }
      }
    },
    async runtimeStatus(actor = owner) {
      const ctx = current(actor);
      await authorize(actor, ctx.serverId);
      const probed = await probeIsolatedRuntime({
        runtimePath: runtimePolicy.runtimePath || '',
        expectedRuntimeSha256: runtimePolicy.expectedRuntimeSha256 || '',
      });
      return {
        ...probed,
        image: runtimePolicy.image || DEFAULT_ISOLATED_IMAGE,
        status: probed.available ? 'ready' : 'BLOCKED',
      };
    },
    async diagnoseDeps(data, actor = owner) {
      const ctx = current(actor);
      await authorize(actor, ctx.serverId);
      if (!safeName(data?.cloneName)) fail('INVALID_ARGUMENT', 'Invalid cloneName');
      const dirs = await roots(ctx.server, ctx.serverId);
      return diagnoseDependenciesOffline(path.join(dirs.sandboxRoot, data.cloneName));
    },
    async resolveDeps(data, actor = owner) {
      const ctx = current(actor);
      if (actor.id !== owner.id && !data?.allowNetwork) fail('CONSENT_REQUIRED', 'Confirm network access');
      const cfKey = typeof getCurseForgeKey === 'function' ? await getCurseForgeKey() : '';
      return depResolver.analyzeAndResolve({
        principal: actor,
        serverId: ctx.serverId,
        cloneName: data?.cloneName,
        minecraft: data?.minecraft || '',
        allowNetwork: data?.allowNetwork === true,
        providers: Array.isArray(data?.providers) && data.providers.length ? data.providers : ['modrinth'],
        curseforgeApiKey: cfKey,
      });
    },
    async updateCheck(data, actor = owner) {
      const ctx = current(actor);
      return updatePipeline.checkCompatibleUpdates({
        principal: actor,
        serverId: ctx.serverId,
        cloneName: data?.cloneName,
        minecraft: data?.minecraft || '',
        allowNetwork: data?.allowNetwork === true,
      });
    },
    async deployList(actor = owner) {
      const ctx = current(actor, 'repair.deploy');
      return deployer.list({ principal: actor, serverId: ctx.serverId });
    },
    async deployPreview(data, actor = owner) {
      const ctx = current(actor, 'repair.deploy');
      return deployer.preview({
        principal: actor,
        serverId: ctx.serverId,
        revisionName: data?.revisionName,
        verificationId: data?.verificationId,
      });
    },
    async deployApply(data, actor = owner) {
      const ctx = current(actor, 'repair.deploy');
      if (serverRunning()) fail('SERVER_RUNNING', 'Stop the managed server before deployment');
      const release = acquireMutation();
      try {
        return await deployer.apply({
          principal: actor,
          serverId: ctx.serverId,
          ticket: data?.ticket,
          confirmed: data?.confirmed === true,
        });
      } finally {
        release();
      }
    },
    async deployRollback(data, actor = owner) {
      const ctx = current(actor, 'repair.deploy');
      if (serverRunning()) fail('SERVER_RUNNING', 'Stop the managed server before deployment rollback');
      const release = acquireMutation();
      try {
        return await deployer.rollback({
          principal: actor,
          serverId: ctx.serverId,
          transactionId: data?.transactionId,
          confirmed: data?.confirmed === true,
        });
      } finally {
        release();
      }
    },
    async deployRecover(data, actor = owner) {
      const ctx = current(actor, 'repair.deploy');
      if (serverRunning()) fail('SERVER_RUNNING', 'Stop the managed server before deployment recovery');
      const release = acquireMutation();
      try {
        return await deployer.recover({
          principal: actor,
          serverId: ctx.serverId,
          transactionId: data?.transactionId,
          confirmed: data?.confirmed === true,
        });
      } finally {
        release();
      }
    },
    start(kind, data, actor = owner) {
      const ctx = current(actor);
      const supported = ['clone', 'repair', 'update', 'import', 'download', 'verify', 'resolve-repair', 'isolate', 'boot-verify', 'update-stage-verify'];
      if (!supported.includes(kind) || !data || data.confirmed !== true) fail('INVALID_ARGUMENT', 'Confirm the lab operation');
      if (['import', 'download', 'resolve-repair', 'update-stage-verify'].includes(kind) && actor.id !== owner.id) fail('FORBIDDEN', 'Only the local owner may download or import candidates');
      try { data = structuredClone(data); } catch { fail('INVALID_ARGUMENT', 'Invalid lab operation'); }
      if (serverRunning()) fail('SERVER_RUNNING', 'Stop the managed server before lab operations');
      if (active) fail('LAB_BUSY', 'A lab job is already running');
      const release = acquireMutation();
      for (const [id, item] of jobs) { if (jobs.size < 16) break; if (item.status !== 'running') jobs.delete(id); }
      const job = { id: randomUUID(), serverId: ctx.serverId, kind, status: 'running', phase: 'queued', completed: 0, total: 0, result: null, errorCode: null, controller: new AbortController(), settled: null };
      jobs.set(job.id, job); active = job;
      job.settled = (async () => {
        let lock;
        let reservation = null;
        try {
          await authorize(actor, ctx.serverId); check(job.controller.signal);
          if (selectedServer() !== ctx.server || serverRunning()) fail('SERVER_UNAVAILABLE', 'Server changed');
          const dirs = await roots(ctx.server, ctx.serverId);
          const quotaKind = kind === 'clone' ? 'clone' : (kind === 'import' || kind === 'download') ? 'candidate' : ['repair', 'update', 'resolve-repair', 'update-stage-verify'].includes(kind) ? 'revision' : 'temp';
          const estBytes = await estimateOperationBytes(dirs, ctx.server, kind, data);
          if (['clone', 'repair', 'update', 'import', 'resolve-repair', 'update-stage-verify', 'isolate'].includes(kind)) {
            reservation = await labManager.reserveQuota({ principal: actor, serverId: ctx.serverId, kind: quotaKind, estimatedBytes: estBytes });
          } else if (kind === 'download') {
            await labManager.assertQuotaAvailable({ principal: actor, serverId: ctx.serverId, kind: 'candidate', estimatedBytes: 0 });
          }
          lock = await acquireServerLock(ctx.server, stateRoot);
          check(job.controller.signal);
          const options = { signal: job.controller.signal, onProgress: event => { job.phase = event.phase; job.completed = event.completed ?? 0; job.total = event.total ?? 0; } };
          if (kind === 'import') return await importCandidate(data, dirs, job.controller.signal, actor, ctx.serverId);
          if (kind === 'download') return await modrinth.download({ ...data, candidateRoot: dirs.candidateRoot }, {
            ...options,
            authorize: () => authorize(actor, ctx.serverId),
            onFileMetadata: async ({ size }) => {
              reservation = await labManager.reserveQuota({ principal: actor, serverId: ctx.serverId, kind: 'candidate', estimatedBytes: size });
            },
          });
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
          if (kind === 'resolve-repair') {
            const result = await depResolver.downloadAndRepairRevision({
              principal: actor,
              serverId: ctx.serverId,
              cloneName: data.cloneName,
              revisionName: data.revisionName,
              resolutionId: data.resolutionId,
              allowNetwork: data.allowNetwork === true,
              confirmed: true,
              ...options,
            });
            const verified = await verifyRevision(result.path, options);
            return { operationId: result.operationId, revisionName: data.revisionName, revisionDigest: verified.revisionDigest, dependency: result.dependency, candidate: result.candidate, findings: result.findings.slice(0, 200) };
          }
          if (kind === 'boot-verify') {
            if (!safeName(data.revisionName)) fail('INVALID_ARGUMENT', 'Invalid revision name');
            if (data.eulaAccepted !== true) fail('EULA_REQUIRED', 'Explicit user acceptance of the Minecraft EULA is required before isolated boot execution');
            const revDir = path.join(dirs.revisionRoot, data.revisionName);
            const verifiedRev = await verifyRevision(revDir, options);
            const bootVerifier = createBootVerification({ runInVerifiedSandbox: makeBootRunner(), resolvePrincipal: resolve });
            const verification = await bootVerifier.verify({
              principal: actor,
              serverId: ctx.serverId,
              revisionId: data.revisionName,
              revisionDigest: verifiedRev.revisionDigest,
              eulaAccepted: data.eulaAccepted === true,
              eulaAcceptedBy: actor.id,
              eulaAcceptedAt: new Date().toISOString(),
              timeoutMs: Number(data.timeoutMs) || 60_000,
              signal: job.controller.signal,
              onProgress: ev => { job.phase = ev.phase; },
            });
            const receipt = verification.status === 'verified'
              ? receiptRegistry.issue({
                  serverId: ctx.serverId,
                  revisionName: data.revisionName,
                  revisionDigest: verifiedRev.revisionDigest,
                  verificationResult: verification,
                })
              : null;
            return { revisionName: data.revisionName, revisionDigest: verifiedRev.revisionDigest, verification, receipt };
          }
          if (kind === 'isolate') {
            const hasClone = Boolean(data.cloneName);
            const hasRev = Boolean(data.revisionName);
            if ((hasClone && hasRev) || (!hasClone && !hasRev)) {
              fail('INVALID_ARGUMENT', 'Provide either cloneName or revisionName for isolation');
            }
            const artifactKind = hasRev ? 'revision' : 'clone';
            const artifactId = hasRev ? data.revisionName : data.cloneName;
            if (!safeName(artifactId)) fail('INVALID_ARGUMENT', 'Invalid cloneName or revisionName');
            if (data.eulaAccepted !== true) fail('EULA_REQUIRED', 'Explicit user acceptance of the Minecraft EULA is required before isolated execution');
            const targetDir = path.join(artifactKind === 'clone' ? dirs.sandboxRoot : dirs.revisionRoot, artifactId);
            const verifiedArtifact = await verifyRevision(targetDir, options);
            const inspected = await inspectServer(targetDir, { offline: true });
            const graph = extractDependencyGraph(inspected);
            const isoRunner = makeBootRunner();
            const isol = createModIsolation({
              runInVerifiedSandbox: async ({ serverId: sid, mods, signal }) => {
                const outcome = await isoRunner({
                  serverId: sid,
                  artifactKind,
                  revisionId: artifactId,
                  revisionDigest: verifiedArtifact.revisionDigest,
                  eulaAccepted: true,
                  eulaAcceptedBy: actor.id,
                  eulaAcceptedAt: new Date().toISOString(),
                  mods,
                  signal,
                });
                if (outcome?.status === 'timeout') return 'inconclusive';
                return outcome?.ready ? 'pass' : 'fail';
              },
              resolvePrincipal: resolve,
            });
            return await isol.isolateWithDependencies({
              principal: actor,
              serverId: ctx.serverId,
              mods: graph.mods,
              dependencies: graph.dependencies,
              maxRuns: Number(data.maxRuns) || 32,
              signal: job.controller.signal,
              onProgress: p => { job.phase = 'isolating'; job.completed = p.runs; job.total = p.totalRuns; },
            });
          }
          if (kind === 'update-stage-verify') {
            if (data.eulaAccepted !== true) fail('EULA_REQUIRED', 'Explicit user acceptance of the Minecraft EULA is required before isolated boot execution');
            return await updatePipeline.stageAndVerifyUpdate({
              principal: actor,
              serverId: ctx.serverId,
              cloneName: data.cloneName,
              revisionName: data.revisionName,
              targetName: data.targetName,
              minecraft: data.minecraft || '',
              updateId: data.updateId,
              updateCandidate: data.updateCandidate,
              allowNetwork: data.allowNetwork === true,
              confirmed: true,
              eulaAccepted: data.eulaAccepted === true,
              eulaAcceptedBy: actor.id,
              eulaAcceptedAt: new Date().toISOString(),
              timeoutMs: Number(data.timeoutMs) || 60_000,
              signal: job.controller.signal,
              onProgress: ev => { job.phase = ev.phase; },
            });
          }
          const repair = createDependencyRepair({ resolveRoots: async () => dirs, resolvePrincipal: resolve });
          const result = await repair({ principal: actor, serverId: ctx.serverId, cloneName: data.cloneName, revisionName: data.revisionName, candidateName: data.candidateName, dependency: data.dependency }, options);
          const verified = await verifyRevision(result.path, options);
          await authorize(actor, ctx.serverId); check(job.controller.signal);
          return { operationId: result.operationId, revisionName: data.revisionName, revisionDigest: verified.revisionDigest, dependency: result.dependency, candidate: result.candidate, findings: result.findings.slice(0, 200), findingsTruncated: result.findings.length > 200 };
        } finally {
          reservation?.release();
          try { await lock?.release(); } finally { release(); }
        }
      })().then(result => { job.result = result; job.status = 'succeeded'; job.phase = 'completed'; }, error => { job.errorCode = typeof error?.code === 'string' && /^[A-Z_]{1,40}$/.test(error.code) ? error.code : 'LAB_FAILED'; job.status = job.errorCode === 'CANCELLED' ? 'cancelled' : 'failed'; job.phase = job.status; }).finally(() => { if (active === job) active = null; });
      return snapshot(job);
    },
    status(id, actor = owner) { const ctx = current(actor); return snapshot(lookup(id, ctx.serverId)); },
    cancel(id, actor = owner) { const ctx = current(actor), job = lookup(id, ctx.serverId); if (job.status !== 'running') fail('NOT_RUNNING', 'Lab job is no longer running'); job.controller.abort(); return { accepted: true }; },
    async shutdown() { closed = true; if (active) { active.controller.abort(); await active.settled; } },
  };
}
