import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { requirePermission } from './authorization.js';
import { verifyRevision } from './revision-integrity.js';

const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const safeName = (name) =>
  typeof name === 'string' &&
  name.length > 0 &&
  name.length <= 180 &&
  name !== '.' &&
  name !== '..' &&
  !/[<>:"/\\|?*\x00-\x1f]/.test(name) &&
  !/[. ]$/.test(name) &&
  !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);

function overlaps(a, b) {
  const inside = (root, target) => {
    const rel = path.relative(root, target);
    return !rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
  };
  return inside(a, b) || inside(b, a);
}

async function realDir(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) fail('INVALID_ARGUMENT', 'Invalid configured directory');
  const st = await fs.lstat(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) fail('INVALID_ARGUMENT', 'Expected a real directory');
  return fs.realpath(dir);
}

async function measureTreeBytes(dir) {
  let total = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    const entries = await fs.readdir(cur, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) fail('INVALID_REVISION', 'Symlinks are not permitted inside lab directories');
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        const st = await fs.lstat(full);
        total += st.size;
        files++;
      }
    }
  }
  return { bytes: total, files };
}

export function createSandboxLabManager({
  resolveRoots,
  resolvePrincipal,
  limits = { maxClones: 16, maxRevisions: 32, maxCandidates: 64, maxTotalBytes: 4 * 1024 * 1024 * 1024, minFreeDiskBytes: 64 * 1024 * 1024 },
  statfs = fs.statfs,
  clock = Date.now,
} = {}) {
  if (typeof resolveRoots !== 'function' || typeof resolvePrincipal !== 'function') {
    fail('INVALID_ARGUMENT', 'Trusted root and principal resolvers are required');
  }

  async function authorize(principal, serverId, permission = 'sandbox.run') {
    if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' || serverId.length > 256) {
      fail('INVALID_ARGUMENT', 'Invalid serverId');
    }
    requirePermission(principal, permission, serverId);
    let current;
    try {
      current = await resolvePrincipal(principal.id);
    } catch {
      fail('FORBIDDEN', 'Authorization unavailable');
    }
    if (!current || current.id !== principal.id) fail('FORBIDDEN', 'Authorization unavailable');
    requirePermission(current, permission, serverId);
  }

  const activeReservations = new Map();
  let quotaQueue = Promise.resolve();
  function serializeQuota(fn) {
    const run = quotaQueue.then(fn, fn);
    quotaQueue = run.catch(() => {});
    return run;
  }
  function pruneReservations() {
    const now = clock();
    for (const [id, rec] of activeReservations.entries()) {
      if (rec.expiresAt <= now) activeReservations.delete(id);
    }
  }
  function reservedSummary(serverId) {
    pruneReservations();
    let bytes = 0, clones = 0, revisions = 0, candidates = 0;
    for (const rec of activeReservations.values()) {
      if (rec.serverId !== serverId) continue;
      bytes += rec.estimatedBytes;
      if (rec.kind === 'clone') clones++;
      else if (rec.kind === 'revision') revisions++;
      else if (rec.kind === 'candidate') candidates++;
    }
    return { bytes, clones, revisions, candidates };
  }
  async function verifiedRoots(serverId) {
    const r = await resolveRoots(serverId);
    const productionRoot = await realDir(r?.productionRoot);
    const sandboxRoot = await realDir(r?.sandboxRoot);
    const revisionRoot = await realDir(r?.revisionRoot);
    const candidateRoot = await realDir(r?.candidateRoot);
    const all = [productionRoot, sandboxRoot, revisionRoot, candidateRoot];
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        if (overlaps(all[i], all[j])) fail('INVALID_ARGUMENT', 'Lab roots must not overlap');
      }
    }
    return { productionRoot, sandboxRoot, revisionRoot, candidateRoot };
  }

  return {
    async inspectLabUsage({ principal, serverId } = {}) {
      await authorize(principal, serverId);
      const dirs = await verifiedRoots(serverId);

      const scanRoot = async (rootDir, isDirKind) => {
        const entries = await fs.readdir(rootDir, { withFileTypes: true });
        const items = [];
        const stale = [];
        let bytes = 0;

        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue;
          const full = path.join(rootDir, entry.name);
          if (entry.name.startsWith('.vh-')) {
            const st = await fs.lstat(full);
            let artifactBytes = st.size;
            if (entry.isDirectory()) {
              const m = await measureTreeBytes(full).catch(() => ({ bytes: 0 }));
              artifactBytes = m.bytes;
            }
            bytes += artifactBytes;
            stale.push({ name: entry.name, isDir: entry.isDirectory(), bytes: artifactBytes, mtimeMs: st.mtimeMs });
            continue;
          }
          if (!safeName(entry.name)) continue;
          if (isDirKind && entry.isDirectory()) {
            const m = await measureTreeBytes(full);
            bytes += m.bytes;
            items.push({ name: entry.name, ...m });
          } else if (!isDirKind && entry.isFile() && entry.name.toLowerCase().endsWith('.jar')) {
            const st = await fs.lstat(full);
            bytes += st.size;
            items.push({ name: entry.name, bytes: st.size, files: 1 });
          }
        }
        return { items, stale, bytes };
      };

      const [clones, revisions, candidates] = await Promise.all([
        scanRoot(dirs.sandboxRoot, true),
        scanRoot(dirs.revisionRoot, true),
        scanRoot(dirs.candidateRoot, false),
      ]);

      const reserved = reservedSummary(serverId);
      const totalBytes = clones.bytes + revisions.bytes + candidates.bytes;
      const prospectiveBytes = totalBytes + reserved.bytes;
      let availableDiskBytes = null;
      if (typeof statfs === 'function') {
        try {
          const stfs = await statfs(dirs.sandboxRoot);
          if (stfs && typeof stfs.bavail === 'number' && typeof stfs.bsize === 'number') {
            availableDiskBytes = Number(stfs.bavail) * Number(stfs.bsize);
          } else if (stfs && typeof stfs.bavail === 'bigint' && typeof stfs.bsize === 'bigint') {
            availableDiskBytes = Number(stfs.bavail * stfs.bsize);
          }
        } catch {}
      }
      return {
        clones: clones.items,
        revisions: revisions.items,
        candidates: candidates.items,
        staleArtifacts: {
          clones: clones.stale,
          revisions: revisions.stale,
          candidates: candidates.stale,
        },
        usage: {
          totalBytes,
          reservedBytes: reserved.bytes,
          prospectiveBytes,
          availableDiskBytes,
          reservedCounts: {
            clones: reserved.clones,
            revisions: reserved.revisions,
            candidates: reserved.candidates,
          },
          maxTotalBytes: limits.maxTotalBytes,
          withinQuota:
            prospectiveBytes <= limits.maxTotalBytes &&
            clones.items.length + reserved.clones <= limits.maxClones &&
            revisions.items.length + reserved.revisions <= limits.maxRevisions &&
            candidates.items.length + reserved.candidates <= limits.maxCandidates,
        },
      };
    },

    async verifyAndInspectRevision({ principal, serverId, revisionName, signal } = {}) {
      await authorize(principal, serverId);
      if (!safeName(revisionName)) fail('INVALID_ARGUMENT', 'Invalid revision name');
      const dirs = await verifiedRoots(serverId);
      const revDir = path.join(dirs.revisionRoot, revisionName);
      if (path.dirname(revDir) !== dirs.revisionRoot) fail('INVALID_ARGUMENT', 'Invalid revision path');
      const verified = await verifyRevision(revDir, { signal });
      await authorize(principal, serverId);
      return { revisionName, ...verified };
    },

    async assertQuotaAvailable({ principal, serverId, kind, estimatedBytes = 0 } = {}) {
      if (!Number.isSafeInteger(estimatedBytes) || estimatedBytes < 0) fail('INVALID_ARGUMENT', 'Invalid estimatedBytes');
      const report = await this.inspectLabUsage({ principal, serverId });
      const projected = report.usage.prospectiveBytes + estimatedBytes;
      if (report.usage.prospectiveBytes >= limits.maxTotalBytes || projected > limits.maxTotalBytes) {
        fail('LIMIT_EXCEEDED', 'Lab storage quota exceeded');
      }
      if (report.usage.availableDiskBytes !== null) {
        const minHeadroom = Number.isSafeInteger(limits.minFreeDiskBytes) ? limits.minFreeDiskBytes : 0;
        const required = report.usage.reservedBytes + estimatedBytes;
        if (report.usage.availableDiskBytes < required ||
            (minHeadroom > 0 && estimatedBytes > 0 && report.usage.availableDiskBytes - required < minHeadroom)) {
          fail('ENOSPC', 'Insufficient available host disk space for lab operation');
        }
      }
      if (kind === 'clone' && report.clones.length + report.usage.reservedCounts.clones >= limits.maxClones) {
        fail('LIMIT_EXCEEDED', 'Maximum number of sandbox clones reached');
      }
      if (kind === 'revision' && report.revisions.length + report.usage.reservedCounts.revisions >= limits.maxRevisions) {
        fail('LIMIT_EXCEEDED', 'Maximum number of sandbox revisions reached');
      }
      if (kind === 'candidate' && report.candidates.length + report.usage.reservedCounts.candidates >= limits.maxCandidates) {
        fail('LIMIT_EXCEEDED', 'Maximum number of cached candidates reached');
      }
      return report.usage;
    },

    async reserveQuota({ principal, serverId, kind = 'temp', estimatedBytes = 0, ttlMs = 15 * 60 * 1000 } = {}) {
      if (!['clone', 'revision', 'candidate', 'temp'].includes(kind) || !Number.isSafeInteger(estimatedBytes) || estimatedBytes < 0 || !Number.isSafeInteger(ttlMs) || ttlMs < 1000) {
        fail('INVALID_ARGUMENT', 'Invalid quota reservation request');
      }
      return serializeQuota(async () => {
        await this.assertQuotaAvailable({ principal, serverId, kind, estimatedBytes });
        const reservationId = randomUUID();
        activeReservations.set(reservationId, {
          serverId,
          kind,
          estimatedBytes,
          expiresAt: clock() + ttlMs,
        });
        return {
          reservationId,
          kind,
          estimatedBytes,
          release: () => { activeReservations.delete(reservationId); },
        };
      });
    },

    async cleanupArtifact({ principal, serverId, kind, name, confirmed = false } = {}) {
      if (confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Explicit confirmation is required to delete lab artifacts');
      if (!['clone', 'revision', 'candidate'].includes(kind) || !safeName(name)) {
        fail('INVALID_ARGUMENT', 'Invalid lab artifact specification');
      }
      if (kind === 'candidate' && !name.toLowerCase().endsWith('.jar')) {
        fail('INVALID_ARGUMENT', 'Invalid candidate name');
      }
      await authorize(principal, serverId);
      const dirs = await verifiedRoots(serverId);
      const baseDir = kind === 'clone' ? dirs.sandboxRoot : kind === 'revision' ? dirs.revisionRoot : dirs.candidateRoot;
      const target = path.join(baseDir, name);
      if (path.dirname(target) !== baseDir) fail('INVALID_ARGUMENT', 'Path escapes lab directory');

      const st = await fs.lstat(target);
      if (st.isSymbolicLink()) fail('INVALID_ARGUMENT', 'Refused to remove symlink');
      if (kind === 'candidate' && !st.isFile()) fail('INVALID_ARGUMENT', 'Expected regular candidate file');
      if (kind !== 'candidate' && !st.isDirectory()) fail('INVALID_ARGUMENT', 'Expected regular lab directory');

      await authorize(principal, serverId);
      await fs.rm(target, { recursive: kind !== 'candidate', force: false });
      return { deleted: true, kind, name };
    },

    async recoverStaleLabArtifacts({ principal, serverId, maxAgeMs = 15 * 60 * 1000, confirmed = false } = {}) {
      if (confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Explicit confirmation is required for stale artifact cleanup');
      if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1000) fail('INVALID_ARGUMENT', 'Invalid maxAgeMs');
      await authorize(principal, serverId);
      const dirs = await verifiedRoots(serverId);
      const now = clock();
      const removed = [];

      for (const rootDir of [dirs.sandboxRoot, dirs.revisionRoot, dirs.candidateRoot]) {
        const entries = await fs.readdir(rootDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue;
          if (entry.name.startsWith('.vh-deploy-') || entry.name.endsWith('.old')) continue; // Preserve recovery & backup data
          if (!/^\.vh-(?:clone|repair|update|download|import)-(?:stage-|manifest\.tmp|\d|[a-f0-9-]+\.(?:lock|tmp)$)/.test(entry.name) &&
              !entry.name.startsWith('.vh-clone-stage-') &&
              !entry.name.startsWith('.vh-repair-stage-') &&
              !entry.name.startsWith('.vh-update-stage-')) {
            continue;
          }
          if (!entry.name.startsWith('.vh-')) continue;
          const full = path.join(rootDir, entry.name);
          const st = await fs.lstat(full).catch(() => null);
          if (!st || now - st.mtimeMs < maxAgeMs) continue;
          await fs.rm(full, { recursive: st.isDirectory(), force: true });
          removed.push({ root: path.basename(rootDir), name: entry.name });
        }
      }
      return { removed };
    },
  };
}
