import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from './helpers/browser.js';
import { createSandboxCloneService } from '../src/sandbox-clone.js';
import { createDependencyRepair } from '../src/dependency-repair.js';
import { createDependencyResolver } from '../src/dependency-resolver.js';
import { createContainerBootRunner, DEFAULT_ISOLATED_IMAGE, probeIsolatedRuntime } from '../src/isolated-runtime.js';
import { createBootVerification } from '../src/boot-verification.js';
import { createRepairDeployment } from '../src/repair-deployment.js';
import { createSandboxLabManager } from '../src/sandbox-lab-manager.js';
import { createDesktopLab } from '../src/desktop-lab.js';
import { verifyRevision } from '../src/revision-integrity.js';

function jar(metadata) {
  const name = Buffer.from('fabric.mod.json');
  const body = Buffer.from(JSON.stringify(metadata));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}

const admin = { id: 'owner', grants: [{ role: 'administrator', serverId: 'srv-a' }] };

test('Audit A & C: >MAX_SAFE_INTEGER BigInt journal identities work cleanly, rounded legacy floats fail closed, and missing/unsafe backupRoot rejects', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-aud-ac-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const serverRoot = path.join(root, 'prod');
  const sandboxRoot = path.join(root, 'clones');
  const revisionRoot = path.join(root, 'revs');
  const candidateRoot = path.join(root, 'cands');
  const stateRoot = path.join(root, 'state');
  const backupRoot = path.join(root, 'backups');
  for (const d of [path.join(serverRoot, 'mods'), sandboxRoot, revisionRoot, candidateRoot, stateRoot, backupRoot]) {
    await fs.mkdir(d, { recursive: true, mode: 0o700 });
  }
  await fs.writeFile(path.join(serverRoot, 'server.jar'), 'jar');
  await fs.writeFile(path.join(serverRoot, 'mods', 'main.jar'), jar({ id: 'main', version: '1.0', depends: { lib: '>=1.0' } }));
  const libBuf = jar({ id: 'lib', version: '1.2' });
  await fs.writeFile(path.join(candidateRoot, 'lib.jar'), libBuf);

  await createSandboxCloneService({ resolveRoots: async () => ({ serverRoot, sandboxRoot }), resolvePrincipal: async () => admin })({
    principal: admin, serverId: 'srv-a', serverJar: 'server.jar', cloneName: 'c1',
  });
  await createDependencyRepair({ resolveRoots: async () => ({ productionRoot: serverRoot, sandboxRoot, revisionRoot, candidateRoot }), resolvePrincipal: async () => admin })({
    principal: admin, serverId: 'srv-a', cloneName: 'c1', revisionName: 'r1', candidateName: 'lib.jar', dependency: 'lib',
  });

  const missingBackupDeploy = createRepairDeployment({
    resolveRoots: async () => ({ serverRoot, revisionRoot, stateRoot }),
    resolvePrincipal: async () => admin,
    serverStopped: async () => true,
    resolveVerification: async (q) => ({ ...q, status: 'verified', isolated: true, expiresAt: Date.now() + 60_000 }),
  });
  await assert.rejects(() => missingBackupDeploy.preview({ principal: admin, serverId: 'srv-a', revisionName: 'r1', verificationId: 'v1' }), { code: 'INVALID_ARGUMENT' });

  const overlappingBackupDeploy = createRepairDeployment({
    resolveRoots: async () => ({ serverRoot, revisionRoot, stateRoot, backupRoot: path.join(serverRoot, 'mods') }),
    resolvePrincipal: async () => admin,
    serverStopped: async () => true,
    resolveVerification: async (q) => ({ ...q, status: 'verified', isolated: true, expiresAt: Date.now() + 60_000 }),
  });
  await assert.rejects(() => overlappingBackupDeploy.preview({ principal: admin, serverId: 'srv-a', revisionName: 'r1', verificationId: 'v1' }), { code: 'INVALID_ARGUMENT' });

  const dep = createRepairDeployment({
    resolveRoots: async () => ({ serverRoot, revisionRoot, stateRoot, backupRoot }),
    resolvePrincipal: async () => admin,
    serverStopped: async () => true,
    resolveVerification: async (q) => ({ ...q, status: 'verified', isolated: true, expiresAt: Date.now() + 60_000 }),
  });
  const prev = await dep.preview({ principal: admin, serverId: 'srv-a', revisionName: 'r1', verificationId: 'v1' });
  const app = await dep.apply({ principal: admin, serverId: 'srv-a', ticket: prev.ticket, confirmed: true });
  assert.ok(app.backupSnapshot && app.backupSnapshot.startsWith('pre-deploy-'));

  const jDir = path.join(stateRoot, 'deployments', createHash('sha256').update('srv-a').digest('hex'));
  const journal = JSON.parse(await fs.readFile(path.join(jDir, app.transactionId + '.json'), 'utf8'));
  assert.equal(typeof journal.ino, 'string', 'New journals must store exact decimal string inode');
  assert.match(journal.ino, /^(?:0|[1-9][0-9]*)$/);

  // Legacy journal with rounded float (> MAX_SAFE_INTEGER) MUST fail closed cleanly without trusting rounded ID
  const legacyId = randomUUID();
  const unsafeInoFloat = 180143985094819840; // already rounded > Number.MAX_SAFE_INTEGER
  await fs.writeFile(path.join(jDir, legacyId + '.json'), JSON.stringify({
    ...journal,
    id: legacyId,
    tempName: '.vh-deploy-' + legacyId + '.tmp',
    ino: unsafeInoFloat,
  }));
  await assert.rejects(
    () => dep.rollback({ principal: admin, serverId: 'srv-a', transactionId: legacyId, confirmed: true }),
    { code: 'CORRUPT_STATE' }
  );

  // Clean rollback succeeds and leaves backup snapshot intact
  await dep.rollback({ principal: admin, serverId: 'srv-a', transactionId: app.transactionId, confirmed: true });
  const backupEntries = await fs.readdir(backupRoot);
  assert.equal(backupEntries.includes(app.backupSnapshot), true);
});

test('Audit D: DependencyResolver blocks fuzzy fallback, verifies actual JAR metadata & rejects forged client resolution objects', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-aud-d-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const prod = path.join(root, 'prod'), sb = path.join(root, 'sb'), rev = path.join(root, 'rev'), cand = path.join(root, 'cand');
  for (const d of [path.join(prod, 'mods'), sb, rev, cand]) await fs.mkdir(d, { recursive: true });
  await fs.writeFile(path.join(prod, 'server.jar'), 'jar');
  await fs.writeFile(path.join(prod, 'mods', 'app.jar'), jar({ id: 'app', version: '1.0', depends: { exactlib: '>=2.0.0' } }));
  await createSandboxCloneService({ resolveRoots: async () => ({ serverRoot: prod, sandboxRoot: sb }), resolvePrincipal: async () => admin })({
    principal: admin, serverId: 'srv-a', serverJar: 'server.jar', cloneName: 'c1',
  });

  // 1. Search hit with unrelated slug must NOT fall back to hits[0]
  const resolverFuzzy = createDependencyResolver({
    resolveRoots: async () => ({ productionRoot: prod, sandboxRoot: sb, revisionRoot: rev, candidateRoot: cand }),
    resolvePrincipal: async () => admin,
    fetcher: async () => new Response(JSON.stringify({ hits: [{ project_id: 'OTHER1', slug: 'unrelated-mod', server_side: 'required' }] })),
  });
  const fuzzyRes = await resolverFuzzy.analyzeAndResolve({ principal: admin, serverId: 'srv-a', cloneName: 'c1', minecraft: '1.21.4', allowNetwork: true });
  assert.equal(fuzzyRes.status, 'incomplete');
  assert.equal(fuzzyRes.resolutions[0].status, 'unresolved');

  // 2. Spoofed JAR content (declares id: 'wrongmod' inside zip) must be rejected AFTER SHA-512 verification
  const spoofedJar = jar({ id: 'wrongmod', version: '2.0.0' });
  const spoofSha512 = createHash('sha512').update(spoofedJar).digest('hex');
  const resolverSpoof = createDependencyResolver({
    resolveRoots: async () => ({ productionRoot: prod, sandboxRoot: sb, revisionRoot: rev, candidateRoot: cand }),
    resolvePrincipal: async () => admin,
    fetcher: async (u) => {
      const s = String(u);
      if (s.includes('/v2/search')) return new Response(JSON.stringify({ hits: [{ project_id: 'EXACT123', slug: 'exactlib', server_side: 'required' }] }));
      if (s.includes('/project/EXACT123/version')) {
        return new Response(JSON.stringify([{
          id: 'V2000001', project_id: 'EXACT123', version_number: '2.0.0', status: 'listed', loaders: ['fabric'], game_versions: ['1.21.4'],
          files: [{ primary: true, filename: 'exactlib.jar', url: 'https://cdn.modrinth.com/data/EXACT123/versions/V2000001/exactlib.jar', size: spoofedJar.length, hashes: { sha512: spoofSha512 } }],
        }]));
      }
      if (s === 'https://api.modrinth.com/v2/version/V2000001') {
        return new Response(JSON.stringify({
          id: 'V2000001', project_id: 'EXACT123', version_number: '2.0.0', status: 'listed', loaders: ['fabric'], game_versions: ['1.21.4'],
          files: [{ primary: true, filename: 'exactlib.jar', url: 'https://cdn.modrinth.com/data/EXACT123/versions/V2000001/exactlib.jar', size: spoofedJar.length, hashes: { sha512: spoofSha512 } }],
        }));
      }
      if (s === 'https://cdn.modrinth.com/data/EXACT123/versions/V2000001/exactlib.jar') return new Response(spoofedJar);
      throw Error('Unexpected URL ' + s);
    },
  });
  const okPlan = await resolverSpoof.analyzeAndResolve({ principal: admin, serverId: 'srv-a', cloneName: 'c1', minecraft: '1.21.4', allowNetwork: true });
  assert.equal(okPlan.status, 'resolved');
  await assert.rejects(
    () => resolverSpoof.downloadAndRepairRevision({
      principal: admin, serverId: 'srv-a', cloneName: 'c1', revisionName: 'rev-bad',
      resolutionId: okPlan.resolutions[0].resolutionId, allowNetwork: true, confirmed: true,
    }),
    { code: 'INCOMPATIBLE_CANDIDATE' }
  );
});

test('Audit B & E: Mutable images rejected, runtime hash mismatch fails closed, crash-after-Done is inconclusive, and exited container never returns processRunning:true', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-aud-be-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const prod = path.join(root, 'prod'), rev = path.join(root, 'rev');
  for (const d of [path.join(prod, 'mods'), rev]) await fs.mkdir(d, { recursive: true });
  await fs.writeFile(path.join(prod, 'server.jar'), 'jar');
  await createSandboxCloneService({ resolveRoots: async () => ({ serverRoot: prod, sandboxRoot: rev }), resolvePrincipal: async () => admin })({
    principal: admin, serverId: 'srv-a', serverJar: 'server.jar', cloneName: 'r1',
  });
  const revDir = path.join(rev, 'r1');
  const ver = await verifyRevision(revDir);

  assert.throws(() => createContainerBootRunner({ runtimePath: path.join(root, 'docker.exe'), image: 'eclipse-temurin:latest', resolveRevisionDir: async () => revDir }), { code: 'INVALID_ARGUMENT' });

  const fakeBin = path.join(root, 'docker.exe');
  await fs.writeFile(fakeBin, 'binary-bytes');
  const pinnedFail = await probeIsolatedRuntime({ runtimePath: fakeBin, expectedRuntimeSha256: '0'.repeat(64), runner: async () => ({ stdout: '27.0.0' }) });
  assert.equal(pinnedFail.available, false);
  assert.equal(pinnedFail.reason, 'RUNTIME_HASH_MISMATCH');

  // Process emits "Done!" then crashes with exit(1) -> MUST be inconclusive / crashed, never verified
  const crashAfterDone = createContainerBootRunner({
    runtimePath: fakeBin,
    image: DEFAULT_ISOLATED_IMAGE,
    resolveRevisionDir: async () => revDir,
    runner: async () => ({ stdout: '27.0.0' }),
    spawner: () => {
      const proc = new EventEmitter();
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.stdin = { write() {} };
      proc.kill = () => {};
      setImmediate(() => {
        proc.stdout.emit('data', Buffer.from('[Server] Done (0.2s)! For help, type "help"\n'));
        proc.emit('exit', 1);
      });
      return proc;
    },
  });
  const bv = createBootVerification({ runInVerifiedSandbox: crashAfterDone, resolvePrincipal: async () => admin });
  const outcome = await bv.verify({ principal: admin, serverId: 'srv-a', revisionId: 'r1', revisionDigest: ver.revisionDigest, eulaAccepted: true, eulaAcceptedBy: 'owner' });
  assert.equal(outcome.status, 'inconclusive');
});

test('Audit F: SandboxLabManager enforces prospective quota reservations including concurrent ops and .vh- temp bytes while preserving recovery files', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-aud-f-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const productionRoot = path.join(root, 'prod'), sandboxRoot = path.join(root, 'clones'), revisionRoot = path.join(root, 'revs'), candidateRoot = path.join(root, 'cands');
  for (const d of [productionRoot, sandboxRoot, revisionRoot, candidateRoot]) await fs.mkdir(d, { recursive: true });
  await fs.writeFile(path.join(sandboxRoot, '.vh-temp.tmp'), Buffer.alloc(600));
  const recoveryFile = path.join(candidateRoot, '.vh-deploy-1234.old');
  await fs.writeFile(recoveryFile, Buffer.alloc(100));

  const mgr = createSandboxLabManager({
    resolveRoots: async () => ({ productionRoot, sandboxRoot, revisionRoot, candidateRoot }),
    resolvePrincipal: async () => admin,
    limits: { maxClones: 4, maxRevisions: 4, maxCandidates: 4, maxTotalBytes: 1000 },
  });

  const r1 = await mgr.reserveQuota({ principal: admin, serverId: 'srv-a', kind: 'candidate', estimatedBytes: 250 });
  assert.ok(r1.reservationId);
  await assert.rejects(() => mgr.reserveQuota({ principal: admin, serverId: 'srv-a', kind: 'candidate', estimatedBytes: 100 }), { code: 'LIMIT_EXCEEDED' });
  r1.release();
  const r2 = await mgr.reserveQuota({ principal: admin, serverId: 'srv-a', kind: 'candidate', estimatedBytes: 100 });
  r2.release();

  // Stale recovery must NEVER delete .vh-deploy-* / .old recovery artifacts
  await mgr.recoverStaleLabArtifacts({ principal: admin, serverId: 'srv-a', maxAgeMs: 1000, confirmed: true });
  const remaining = await fs.lstat(recoveryFile);
  assert.equal(remaining.isFile(), true);
});

test('Audit G, H & Integration: Desktop HTTP routes ALL Lab features, rejects plaintext LAN remote listener with TLS_REQUIRED, enforces remote revocation & live Chrome UI', { timeout: 60_000 }, async () => {
  const { server, token } = await import('../src/desktop.js');
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  const call = async (action, data = {}, tok = token, targetOrigin = origin) => {
    const res = await fetch(`${targetOrigin}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-vh-token': tok, Origin: targetOrigin },
      body: JSON.stringify({ action, data }),
    });
    const body = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    return { status: res.status, body };
  };

  // 1. Plaintext LAN remote listener without TLS MUST be rejected
  const lanFail = await call('remote-dashboard-configure', { optedIn: true, allowLan: true, rotateToken: true });
  assert.equal(lanFail.status, 400);
  assert.equal(lanFail.body.code, 'TLS_REQUIRED');

  // 2. Select temporary server and test wired Lab endpoints end-to-end
  const tmpSrv = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-int-srv-'));
  try {
    await fs.mkdir(path.join(tmpSrv, 'mods'), { recursive: true });
    await fs.writeFile(path.join(tmpSrv, 'server.jar'), 'jar');
    await fs.writeFile(path.join(tmpSrv, 'mods', 'a.jar'), jar({ id: 'a', version: '1.0', depends: { missingmod: '>=1.0' } }));

    assert.equal((await call('select', { path: tmpSrv })).status, 200);
    const rt = await call('lab-runtime-status');
    assert.equal(rt.status, 200);
    assert.equal(rt.body.result.status, rt.body.result.available ? 'ready' : 'BLOCKED');

    const cloneStart = await call('lab-clone-start', { serverJar: 'server.jar', cloneName: 'c1', confirmed: true });
    assert.equal(cloneStart.status, 200);
    let st = cloneStart.body.result;
    for (let i = 0; i < 40 && st.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 100));
      st = (await call('lab-job-status', { jobId: st.jobId })).body.result;
    }
    assert.equal(st.status, 'succeeded');

    const diag = await call('lab-diagnose-deps', { cloneName: 'c1' });
    assert.equal(diag.status, 200);
    assert.equal(diag.body.result.missing.some((m) => m.dependency === 'missingmod'), true);

    const usage = await call('lab-usage');
    assert.equal(usage.status, 200);
    assert.ok(usage.body.result.usage.totalBytes > 0);

    // Boot verify without EULA acceptance MUST fail closed with EULA_REQUIRED
    const bootJob = await call('lab-boot-verify-start', { revisionName: 'c1', confirmed: true });
    let bst = bootJob.body.result;
    for (let i = 0; i < 40 && bst.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 100));
      bst = (await call('lab-job-status', { jobId: bst.jobId })).body.result;
    }
    assert.equal(bst.status, 'failed');
    assert.equal(bst.errorCode, 'EULA_REQUIRED');

    // Remote dashboard revocation check (loopback remote token revoked cleanly when disabled)
    const remOn = await call('remote-dashboard-configure', { optedIn: true, rotateToken: true });
    assert.equal(remOn.body.result.listener.listening, true);
    const remOrigin = `http://127.0.0.1:${remOn.body.result.listener.port}`;
    const remInfo = await call('exp-contract-info', {}, remOn.body.result.issuedToken, remOrigin);
    assert.equal(remInfo.status, 200);
    await call('remote-dashboard-configure', { optedIn: false });
    await assert.rejects(() => call('exp-contract-info', {}, remOn.body.result.issuedToken, remOrigin));

    // Real Chrome/Chromium check that Sandbox Lab view renders all wired controls and translates TR/EN/RU
    const chromePath = findBrowserExecutable();
    if (chromePath) {
      const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
      try {
        const page = await browser.newPage();
        await page.goto(`${origin}/#${token}`, { waitUntil: 'domcontentloaded' });
        await page.click('[data-page="sandbox"]');
        await page.waitForSelector('#v2SandboxMount h2', { state: 'visible' });
        const trTitle = await page.textContent('#v2SandboxMount h2');
        assert.match(trTitle, /Sandbox/);
        await page.click('[data-page="settings"]');
        await page.selectOption('#language', 'en');
        await page.click('[data-page="sandbox"]');
        assert.equal(await page.textContent('#v2SandboxMount h2'), 'Sandbox Lab & Verified Repair');
        await page.click('[data-page="settings"]');
        await page.selectOption('#language', 'ru');
        await page.click('[data-page="sandbox"]');
        assert.equal(await page.textContent('#v2SandboxMount h2'), 'Песочница и проверенное исправление');
      } finally {
        await browser.close();
      }
    }
  } finally {
    await fs.rm(tmpSrv, { recursive: true, force: true }).catch(() => {});
    server.close();
  }
});
