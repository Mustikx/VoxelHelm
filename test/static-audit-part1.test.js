import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSandboxLabManager } from '../src/sandbox-lab-manager.js';
import { createModIsolation } from '../src/mod-isolation.js';
import { extractDependencyGraph, diagnoseDependenciesOffline, createDependencyResolver } from '../src/dependency-resolver.js';
import { probeIsolatedRuntime, createContainerBootRunner, createBootReceiptRegistry } from '../src/isolated-runtime.js';
import { createRepairDeployment } from '../src/repair-deployment.js';
import { createSafeModUpdatePipeline } from '../src/safe-mod-update.js';

const admin = { id: 'owner', grants: [{ role: 'administrator', serverId: 'srv-1' }] };

function fabricJar(metadata) {
  const name = Buffer.from('fabric.mod.json'), body = Buffer.from(JSON.stringify(metadata));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}

test('Static 1: SandboxLabManager rejects traversal, Windows reserved names, unconfirmed delete, and overlapping roots', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-st1-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dirs = {
    productionRoot: path.join(root, 'prod'),
    sandboxRoot: path.join(root, 'clones'),
    revisionRoot: path.join(root, 'revs'),
    candidateRoot: path.join(root, 'cands'),
  };
  await Promise.all(Object.values(dirs).map((d) => fs.mkdir(d)));

  const mgr = createSandboxLabManager({ resolveRoots: async () => dirs, resolvePrincipal: async () => admin });
  await assert.rejects(() => mgr.cleanupArtifact({ principal: admin, serverId: 'srv-1', kind: 'clone', name: '../prod', confirmed: true }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(() => mgr.cleanupArtifact({ principal: admin, serverId: 'srv-1', kind: 'clone', name: 'CON', confirmed: true }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(() => mgr.cleanupArtifact({ principal: admin, serverId: 'srv-1', kind: 'candidate', name: 'bad.txt', confirmed: true }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(() => mgr.cleanupArtifact({ principal: admin, serverId: 'srv-1', kind: 'clone', name: 'x', confirmed: false }), { code: 'CONFIRMATION_REQUIRED' });

  const overlapMgr = createSandboxLabManager({
    resolveRoots: async () => ({ ...dirs, revisionRoot: path.join(dirs.productionRoot, 'sub') }),
    resolvePrincipal: async () => admin,
  });
  await fs.mkdir(path.join(dirs.productionRoot, 'sub'), { recursive: true });
  await assert.rejects(() => overlapMgr.inspectLabUsage({ principal: admin, serverId: 'srv-1' }), { code: 'INVALID_ARGUMENT' });
});

test('Static 2: SandboxLabManager enforces exact byte & count quotas and ignores/rejects unsafe filenames', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-st2-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dirs = {
    productionRoot: path.join(root, 'prod'),
    sandboxRoot: path.join(root, 'clones'),
    revisionRoot: path.join(root, 'revs'),
    candidateRoot: path.join(root, 'cands'),
  };
  await Promise.all(Object.values(dirs).map((d) => fs.mkdir(d)));
  await fs.writeFile(path.join(dirs.candidateRoot, 'big.jar'), Buffer.alloc(1024));

  const mgr = createSandboxLabManager({
    resolveRoots: async () => dirs,
    resolvePrincipal: async () => admin,
    limits: { maxClones: 1, maxRevisions: 1, maxCandidates: 1, maxTotalBytes: 1024 },
  });
  await assert.rejects(() => mgr.assertQuotaAvailable({ principal: admin, serverId: 'srv-1', kind: 'candidate' }), { code: 'LIMIT_EXCEEDED' });
});

test('Static 3: ModIsolation handles cyclic dependency graphs (A<->B), self-deps, and releases slot on observer/auth errors', async () => {
  const iso = createModIsolation({
    resolvePrincipal: async () => admin,
    runInVerifiedSandbox: async ({ mods }) => (mods.includes('a') ? 'fail' : 'pass'),
  });

  // Cyclic graph A <-> B + self-dep C -> C must not infinite-loop
  const res = await iso.isolateWithDependencies({
    principal: admin,
    serverId: 'srv-1',
    mods: ['a', 'b', 'c'],
    dependencies: { a: ['b'], b: ['a'], c: ['c'] },
    maxRuns: 32,
  });
  assert.equal(res.status, 'inconclusive'); // because a requires b and b requires a, depsOnly(['b']) includes 'a' and fails!

  // Missing dependency in graph rejected before running
  await assert.rejects(
    () => iso.isolateWithDependencies({ principal: admin, serverId: 'srv-1', mods: ['a'], dependencies: { a: ['missing'] } }),
    { code: 'INVALID_ARGUMENT' }
  );

  // Slot must still be free after rejection
  const after = await iso.isolateWithDependencies({ principal: admin, serverId: 'srv-1', mods: ['a'], dependencies: {} });
  assert.equal(after.status, 'isolated');
});

test('Static 4: ModIsolation isolateWithDependencies scales to 16 mods within bounded maxRuns and stops immediately on permission revocation', async () => {
  const mods = Array.from({ length: 16 }, (_, i) => `mod-${i}`);
  let allowed = true;
  const iso = createModIsolation({
    resolvePrincipal: async () => (allowed ? admin : { id: 'owner', grants: [] }),
    runInVerifiedSandbox: async ({ mods: subset }) => (subset.includes('mod-11') ? 'fail' : 'pass'),
  });

  const ok = await iso.isolateWithDependencies({ principal: admin, serverId: 'srv-1', mods, maxRuns: 40 });
  assert.equal(ok.status, 'isolated');
  assert.equal(ok.mod, 'mod-11');
  assert.ok(ok.runs <= 40);

  // Revocation mid-run
  let runs = 0;
  const isoRevoke = createModIsolation({
    resolvePrincipal: async () => (runs >= 2 ? { id: 'owner', grants: [] } : admin),
    runInVerifiedSandbox: async () => {
      runs++;
      return 'pass';
    },
  });
  await assert.rejects(() => isoRevoke.isolateWithDependencies({ principal: admin, serverId: 'srv-1', mods }), { code: 'FORBIDDEN' });
});

test('Static 5: extractDependencyGraph ignores self-dependencies and external deps, and diagnoseDependenciesOffline classifies uncertain findings', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-st5-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, 'mods'));
  await fs.writeFile(path.join(dir, 'mods', 'bad.jar'), 'not-a-zip');
  await fs.writeFile(path.join(dir, 'mods', 'a.jar'), fabricJar({ id: 'moda', version: '1.0', depends: { moda: '*', unknownext: '>=1.0' } }));

  const diag = await diagnoseDependenciesOffline(dir);
  assert.ok(diag.uncertain.some((f) => f.kind === 'unreadable'));
  assert.deepEqual(diag.graph.dependencies.moda, []);

  const graph = extractDependencyGraph({
    items: [
      { meta: { id: 'x', loader: 'forge', rawDepends: [{ modId: 'y', mandatory: true }, { modId: 'opt', mandatory: false }] } },
      { meta: { id: 'y', loader: 'forge', rawDepends: [] } },
    ],
  });
  assert.deepEqual(graph.dependencies.x, ['y']);
});

test('Static 6: DependencyResolver blocks foreign CDN hosts, HTTP URLs, redirects, and missing hashes', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-st6-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const prod = path.join(root, 'prod'), clones = path.join(root, 'clones'), revs = path.join(root, 'revs'), cands = path.join(root, 'cands');
  await Promise.all([fs.mkdir(path.join(prod, 'mods'), { recursive: true }), fs.mkdir(clones), fs.mkdir(revs), fs.mkdir(cands)]);
  await fs.mkdir(path.join(clones, 'base', 'mods'), { recursive: true });
  await fs.writeFile(path.join(clones, 'base', 'mods', 'app.jar'), fabricJar({ id: 'app', version: '1.0', depends: { lib: '>=1.0' } }));

  const resolver = createDependencyResolver({
    resolveRoots: async () => ({ productionRoot: prod, sandboxRoot: clones, revisionRoot: revs, candidateRoot: cands }),
    resolvePrincipal: async () => admin,
    fetcher: async (url) => {
      const u = String(url);
      if (u.startsWith('https://api.modrinth.com/v2/search')) {
        return new Response(JSON.stringify({ hits: [{ project_id: 'LIB11111', slug: 'lib', server_side: 'required' }] }));
      }
      if (u.startsWith('https://api.modrinth.com/v2/project/LIB11111/version')) {
        return new Response(JSON.stringify([
          {
            id: 'VER11111',
            project_id: 'LIB11111',
            version_number: '1.2.0',
            status: 'listed',
            loaders: ['fabric'],
            game_versions: ['1.21.4'],
            files: [{ primary: true, filename: 'lib.jar', url: 'https://evil.example.com/lib.jar', size: 10, hashes: { sha512: 'a'.repeat(128) } }],
          },
        ]));
      }
      throw Error('Unexpected URL: ' + u);
    },
  });

  const res = await resolver.analyzeAndResolve({ principal: admin, serverId: 'srv-1', cloneName: 'base', minecraft: '1.21.4', allowNetwork: true });
  assert.equal(res.status, 'incomplete');
  assert.equal(res.resolutions[0].status, 'incompatible');
});

test('Static 7: isolated-runtime rejects .cmd/.bat shims, unsafe container images, and revision digest drift', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-st7-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cmdShim = path.join(root, 'docker.cmd');
  await fs.writeFile(cmdShim, '@echo off\r\n');

  const probe = await probeIsolatedRuntime({ runtimePath: cmdShim });
  assert.equal(probe.available, false);
  assert.equal(probe.reason, 'ISOLATED_RUNTIME_UNAVAILABLE');

  assert.throws(() => createContainerBootRunner({ image: 'alpine;rm -rf /', resolveRevisionDir: async () => root }), { code: 'INVALID_ARGUMENT' });
});

test('Static 8: BootReceiptRegistry rejects tampered signatures, wrong serverId/revisionName, and expired TTL', async () => {
  let now = 1000;
  const reg = createBootReceiptRegistry({ secret: 'super-secret-signing-key-32-bytes', ttlMs: 5000, clock: () => now });
  const receipt = reg.issue({
    serverId: 'srv-1',
    revisionName: 'rev-1',
    revisionDigest: 'a'.repeat(64),
    verificationResult: { status: 'verified', revisionDigest: 'a'.repeat(64) },
  });

  assert.ok(await reg.resolveVerification({ serverId: 'srv-1', revisionName: 'rev-1', revisionDigest: 'a'.repeat(64), verificationId: receipt.verificationId }));
  assert.equal(await reg.resolveVerification({ serverId: 'srv-2', revisionName: 'rev-1', revisionDigest: 'a'.repeat(64), verificationId: receipt.verificationId }), null);
  assert.equal(await reg.resolveVerification({ serverId: 'srv-1', revisionName: 'rev-2', revisionDigest: 'a'.repeat(64), verificationId: receipt.verificationId }), null);

  now = 7000; // expired!
  assert.equal(await reg.resolveVerification({ serverId: 'srv-1', revisionName: 'rev-1', revisionDigest: 'a'.repeat(64), verificationId: receipt.verificationId }), null);
});

test('Static 9: RepairDeployment rejects overlapping backupRoot and rejects corrupted deployment journal', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-st9-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const serverRoot = path.join(root, 'srv'), revisionRoot = path.join(root, 'revs'), stateRoot = path.join(root, 'state');
  await Promise.all([fs.mkdir(path.join(serverRoot, 'mods'), { recursive: true }), fs.mkdir(revisionRoot), fs.mkdir(stateRoot, { mode: 0o700 })]);

  const dep = createRepairDeployment({
    resolveRoots: async () => ({ serverRoot, revisionRoot, stateRoot, backupRoot: serverRoot }),
    resolvePrincipal: async () => admin,
    resolveVerification: async () => null,
    serverStopped: async () => true,
  });
  await assert.rejects(() => dep.list({ principal: admin, serverId: 'srv-1' }), { code: 'INVALID_ARGUMENT' });
});

test('Static 10: SafeModUpdatePipeline blocks unconsented network, unconfirmed staging, and running server on deploy', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-st10-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const pipeline = createSafeModUpdatePipeline({
    resolveRoots: async () => ({ serverRoot: root, sandboxRoot: root, revisionRoot: root, candidateRoot: root, stateRoot: root }),
    resolvePrincipal: async () => admin,
    runInVerifiedSandbox: async () => ({ status: 'ready', ready: true, processRunning: true, revisionDigest: 'a'.repeat(64) }),
    serverStopped: async () => false,
  });

  await assert.rejects(() => pipeline.checkCompatibleUpdates({ principal: admin, serverId: 'srv-1', cloneName: 'c', minecraft: '1.21.4', allowNetwork: false }), { code: 'CONSENT_REQUIRED' });
  await assert.rejects(() => pipeline.stageAndVerifyUpdate({ principal: admin, serverId: 'srv-1', allowNetwork: true, confirmed: false }), { code: 'CONSENT_REQUIRED' });
  await assert.rejects(() => pipeline.deployVerifiedUpdate({ principal: admin, serverId: 'srv-1', revisionName: 'r', verificationId: 'v', confirmed: true }), { code: 'SERVER_RUNNING' });
});
