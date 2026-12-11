import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSandboxCloneService } from '../src/sandbox-clone.js';
import { createSandboxLabManager } from '../src/sandbox-lab-manager.js';

const operator = { id: 'owner', grants: [{ role: 'operator', serverId: 'srv-1' }] };
const viewer = { id: 'viewer', grants: [{ role: 'viewer', serverId: 'srv-1' }] };

test('SandboxLabManager measures usage, enforces quotas, cleans up confirmed artifacts, and recovers stale staging', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-labmgr-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const productionRoot = path.join(root, 'prod');
  const sandboxRoot = path.join(root, 'clones');
  const revisionRoot = path.join(root, 'revisions');
  const candidateRoot = path.join(root, 'candidates');
  await Promise.all([
    fs.mkdir(path.join(productionRoot, 'mods'), { recursive: true }),
    fs.mkdir(sandboxRoot),
    fs.mkdir(revisionRoot),
    fs.mkdir(candidateRoot),
  ]);
  await fs.writeFile(path.join(productionRoot, 'server.jar'), 'server-bytes');
  await fs.writeFile(path.join(productionRoot, 'mods', 'a.jar'), 'mod-a');

  const resolvePrincipal = async (id) => (id === 'owner' ? operator : viewer);
  const resolveRoots = async () => ({ productionRoot, sandboxRoot, revisionRoot, candidateRoot });

  const clone = createSandboxCloneService({ resolveRoots: async () => ({ serverRoot: productionRoot, sandboxRoot }), resolvePrincipal });
  await clone({ principal: operator, serverId: 'srv-1', serverJar: 'server.jar', cloneName: 'clone-1' });

  const mgr = createSandboxLabManager({
    resolveRoots,
    resolvePrincipal,
    limits: { maxClones: 1, maxRevisions: 5, maxCandidates: 5, maxTotalBytes: 1024 * 1024 },
  });

  await assert.rejects(() => mgr.inspectLabUsage({ principal: viewer, serverId: 'srv-1' }), { code: 'FORBIDDEN' });

  const usage = await mgr.inspectLabUsage({ principal: operator, serverId: 'srv-1' });
  assert.equal(usage.clones.length, 1);
  assert.equal(usage.clones[0].name, 'clone-1');
  assert.ok(usage.usage.totalBytes > 0);

  await assert.rejects(() => mgr.assertQuotaAvailable({ principal: operator, serverId: 'srv-1', kind: 'clone' }), { code: 'LIMIT_EXCEEDED' });

  // Stale staging recovery
  const staleDir = path.join(sandboxRoot, '.vh-clone-stage-old');
  await fs.mkdir(staleDir);
  const oldTime = new Date(Date.now() - 60_000);
  await fs.utimes(staleDir, oldTime, oldTime);

  await assert.rejects(() => mgr.recoverStaleLabArtifacts({ principal: operator, serverId: 'srv-1', maxAgeMs: 5000, confirmed: false }), { code: 'CONFIRMATION_REQUIRED' });
  const recovered = await mgr.recoverStaleLabArtifacts({ principal: operator, serverId: 'srv-1', maxAgeMs: 5000, confirmed: true });
  assert.equal(recovered.removed.length, 1);

  // Confirmed cleanup of clone
  await assert.rejects(() => mgr.cleanupArtifact({ principal: operator, serverId: 'srv-1', kind: 'clone', name: 'clone-1', confirmed: false }), { code: 'CONFIRMATION_REQUIRED' });
  const deleted = await mgr.cleanupArtifact({ principal: operator, serverId: 'srv-1', kind: 'clone', name: 'clone-1', confirmed: true });
  assert.equal(deleted.deleted, true);

  // After cleanup, quota allows another clone
  await mgr.assertQuotaAvailable({ principal: operator, serverId: 'srv-1', kind: 'clone' });
});

test('SandboxLabManager serializes concurrent reserveQuota checks atomically', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-labquota-race-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const productionRoot = path.join(root, 'prod');
  const sandboxRoot = path.join(root, 'clones');
  const revisionRoot = path.join(root, 'revisions');
  const candidateRoot = path.join(root, 'candidates');
  await Promise.all([
    fs.mkdir(productionRoot),
    fs.mkdir(sandboxRoot),
    fs.mkdir(revisionRoot),
    fs.mkdir(candidateRoot),
  ]);

  const mgr = createSandboxLabManager({
    resolveRoots: async () => ({ productionRoot, sandboxRoot, revisionRoot, candidateRoot }),
    resolvePrincipal: async () => operator,
    limits: { maxClones: 10, maxRevisions: 10, maxCandidates: 10, maxTotalBytes: 10_000 },
  });

  const results = await Promise.allSettled([
    mgr.reserveQuota({ principal: operator, serverId: 'srv-1', kind: 'candidate', estimatedBytes: 8000 }),
    mgr.reserveQuota({ principal: operator, serverId: 'srv-1', kind: 'candidate', estimatedBytes: 8000 }),
  ]);

  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'LIMIT_EXCEEDED');

  fulfilled[0].value.release();
  const afterRelease = await mgr.reserveQuota({ principal: operator, serverId: 'srv-1', kind: 'candidate', estimatedBytes: 8000 });
  afterRelease.release();
});
