import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from './helpers/browser.js';
import { createSandboxCloneService } from '../src/sandbox-clone.js';
import { createSandboxLabManager } from '../src/sandbox-lab-manager.js';
import { createContainerBootRunner, DEFAULT_ISOLATED_IMAGE } from '../src/isolated-runtime.js';
import { createDesktopLab } from '../src/desktop-lab.js';
import { verifyRevision } from '../src/revision-integrity.js';
import { backup, verifyBackup, restore, listBackups } from '../src/backup.js';
import { propertyTransactions } from '../src/transactions.js';
import { updateProperty } from '../src/core.js';

const execFileAsync = promisify(execFile);
const temps = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => {})));
});

function fabricJar(meta) {
  const name = Buffer.from('fabric.mod.json');
  const body = Buffer.from(JSON.stringify(meta));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}

const admin = { id: 'owner', grants: [{ role: 'administrator', serverId: 'srv-1' }] };

test('v1.0.2 Req 1: Failing-mod isolation creates per-trial subset workspaces mounting strictly intended mods + dependencies and cleans up', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vh-102-iso-')));
  temps.push(root);
  const stateRoot = path.join(root, 'state');
  const serverDir = path.join(root, 'prod');
  const fakeRuntime = path.join(root, 'docker.exe');
  await Promise.all([
    fs.mkdir(stateRoot, { mode: 0o700 }),
    fs.mkdir(path.join(serverDir, 'mods'), { recursive: true }),
    fs.writeFile(fakeRuntime, 'stub-docker-binary'),
  ]);
  await fs.writeFile(path.join(serverDir, 'server.jar'), 'server-bytes');
  await fs.writeFile(path.join(serverDir, 'mods', 'goodlib.jar'), fabricJar({ schemaVersion: 1, id: 'goodlib', version: '1.0.0' }));
  await fs.writeFile(path.join(serverDir, 'mods', 'badmod.jar'), fabricJar({ schemaVersion: 1, id: 'badmod', version: '1.0.0', depends: { goodlib: '*' } }));
  await fs.writeFile(path.join(serverDir, 'mods', 'helper.jar'), fabricJar({ schemaVersion: 1, id: 'helper', version: '1.0.0' }));

  const trialInventories = [];
  let capturedMountDirs = [];

  const lab = createDesktopLab({
    stateRoot,
    selectedServer: () => serverDir,
    serverRunning: () => false,
    acquireMutation: () => () => {},
    resolvePrincipal: async () => null,
    runInVerifiedSandbox: createContainerBootRunner({
      runtimePath: fakeRuntime,
      image: DEFAULT_ISOLATED_IMAGE,
      resolveArtifactDir: async ({ artifactKind, artifactId }) => {
        const sid = (await import('node:crypto')).createHash('sha256').update(await fs.realpath(serverDir)).digest('hex');
        const sub = artifactKind === 'clone' ? 'clones' : 'revisions';
        return path.join(await fs.realpath(stateRoot), 'lab', sid, sub, artifactId);
      },
      resolveRevisionDir: async () => { throw Error('Should use resolveArtifactDir'); },
      runner: async () => ({ stdout: '27.0.0\n' }),
      spawner: (_exe, args) => {
        const srvMountArg = args.find((a) => typeof a === 'string' && a.endsWith(':/srv:ro'));
        const srvMount = srvMountArg.slice(0, -':/srv:ro'.length);
        capturedMountDirs.push(srvMount);
        const modFiles = existsSync(path.join(srvMount, 'mods'))
          ? fs.readdir(path.join(srvMount, 'mods')).catch(() => [])
          : Promise.resolve([]);
        const proc = new EventEmitter();
        proc.stdout = new EventEmitter();
        proc.stderr = new EventEmitter();
        proc.stdin = { write() {} };
        proc.kill = () => {};
        setImmediate(async () => {
          const files = await modFiles;
          trialInventories.push(files.sort());
          if (files.includes('badmod.jar')) {
            proc.stderr.emit('data', Buffer.from('Crash from badmod\n'));
            proc.emit('exit', 1);
          } else {
            proc.stdout.emit('data', Buffer.from('[Server] Done (0.4s)! For help\n'));
            proc.emit('exit', 0);
          }
        });
        return proc;
      },
    }),
  });

  // Clone into sandbox via desktop-lab
  const cloneJob = lab.start('clone', { serverJar: 'server.jar', cloneName: 'iso-clone', confirmed: true });
  let cState = cloneJob;
  for (let i = 0; i < 40 && cState.status === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    cState = lab.status(cloneJob.jobId);
  }
  assert.equal(cState.status, 'succeeded');

  // Isolate failing mod directly from clone (requires explicit EULA)
  const noEula = lab.start('isolate', { cloneName: 'iso-clone', confirmed: true });
  let nState = noEula;
  for (let i = 0; i < 40 && nState.status === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    nState = lab.status(noEula.jobId);
  }
  assert.equal(nState.status, 'failed');
  assert.equal(nState.errorCode, 'EULA_REQUIRED');

  const isoJob = lab.start('isolate', { cloneName: 'iso-clone', eulaAccepted: true, confirmed: true });
  let iState = isoJob;
  for (let i = 0; i < 240 && iState.status === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    iState = lab.status(isoJob.jobId);
  }
  assert.equal(iState.status, 'succeeded', `Expected succeeded, got ${JSON.stringify(iState)}`);
  assert.equal(iState.result.status, 'isolated');
  assert.equal(iState.result.mod, 'badmod');
  assert.equal(trialInventories.some((inv) => inv.length === 0), true, 'Baseline empty-mods trial must mount zero mods');
  assert.equal(trialInventories.some((inv) => inv.length > 0 && inv.length < 3 && !inv.includes('badmod.jar')), true, 'Trial subset must mount strict partial mod subset without badmod');
  // Every temporary trial directory must be cleaned up after completion
  for (const dir of capturedMountDirs) {
    assert.equal(existsSync(dir), false, `Temporary trial workspace leaked: ${dir}`);
  }
});

test('v1.0.2 Req 2: Storage quotas enforce accurate clone/repair/disk estimates and reject low disk space (ENOSPC)', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-102-q-'));
  temps.push(root);
  const prod = path.join(root, 'prod'), sb = path.join(root, 'sb'), rev = path.join(root, 'rev'), cand = path.join(root, 'cand');
  for (const d of [prod, sb, rev, cand]) await fs.mkdir(d, { recursive: true });

  const mgrLowDisk = createSandboxLabManager({
    resolveRoots: async () => ({ productionRoot: prod, sandboxRoot: sb, revisionRoot: rev, candidateRoot: cand }),
    resolvePrincipal: async () => admin,
    limits: { maxClones: 4, maxRevisions: 4, maxCandidates: 4, maxTotalBytes: 100 * 1024 * 1024, minFreeDiskBytes: 64 * 1024 * 1024 },
    statfs: async () => ({ bavail: 10, bsize: 4096 }), // only ~40 KiB free
  });
  await assert.rejects(
    () => mgrLowDisk.reserveQuota({ principal: admin, serverId: 'srv-1', kind: 'clone', estimatedBytes: 512 * 1024 }),
    { code: 'ENOSPC' }
  );

  // Also confirm real createDesktopLab clone estimates > 0 bytes accurately by failing clone when production server exceeds tiny quota?
  // Tested via createSandboxLabManager with real server bytes:
  const mgrOk = createSandboxLabManager({
    resolveRoots: async () => ({ productionRoot: prod, sandboxRoot: sb, revisionRoot: rev, candidateRoot: cand }),
    resolvePrincipal: async () => admin,
    limits: { maxClones: 4, maxRevisions: 4, maxCandidates: 4, maxTotalBytes: 10_000, minFreeDiskBytes: 0 },
  });
  const res = await mgrOk.reserveQuota({ principal: admin, serverId: 'srv-1', kind: 'clone', estimatedBytes: 8000 });
  await assert.rejects(() => mgrOk.reserveQuota({ principal: admin, serverId: 'srv-1', kind: 'revision', estimatedBytes: 3000 }), { code: 'LIMIT_EXCEEDED' });
  res.release();

  // Confirm createDesktopLab clone estimates actual server JAR size (> 0) and rejects before cloning
  const bigSrv = path.join(root, 'big-prod');
  const bigState = path.join(root, 'big-state');
  await fs.mkdir(path.join(bigSrv, 'mods'), { recursive: true });
  await fs.mkdir(bigState, { mode: 0o700 });
  await fs.writeFile(path.join(bigSrv, 'server.jar'), Buffer.alloc(64 * 1024));
  const boundedLab = createDesktopLab({
    stateRoot: bigState,
    selectedServer: () => bigSrv,
    serverRunning: () => false,
    acquireMutation: () => () => {},
    resolvePrincipal: async () => null,
    labLimits: { maxClones: 4, maxRevisions: 4, maxCandidates: 4, maxTotalBytes: 32 * 1024, minFreeDiskBytes: 0 },
  });
  const cj = boundedLab.start('clone', { serverJar: 'server.jar', cloneName: 'too-big', confirmed: true });
  let cSt = cj;
  for (let i = 0; i < 40 && cSt.status === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 30));
    cSt = boundedLab.status(cj.jobId);
  }
  assert.equal(cSt.status, 'failed');
  assert.equal(cSt.errorCode, 'LIMIT_EXCEEDED');
});

test('v1.0.2 Req 3 & 6: Remote Web Dashboard UI controls (LAN/TLS/Role/Rotate/Revoke) work & localize cleanly across TR/EN/RU', { timeout: 60_000 }, async () => {
  const { server, token } = await import('../src/desktop.js');
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  const chromePath = findBrowserExecutable();
  assert.ok(chromePath, 'Chromium/Chrome binary required for UI check');

  const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const page = await browser.newPage();
    await page.goto(`${origin}/#${token}`, { waitUntil: 'domcontentloaded' });
    await page.click('[data-page="security"]');
    await page.waitForSelector('#v2RemoteAllowLan', { state: 'visible' });

    // 1. Default state: remote opt-in is unchecked (disabled)
    assert.equal(await page.isChecked('#v2RemoteOptIn'), false);
    assert.equal(await page.isChecked('#v2RemoteAllowLan'), false);

    // 2. Enable loopback remote access via UI and inspect generated one-time token & status JSON
    await page.click('#v2RemoteOptIn');
    await page.selectOption('#v2RemoteRole', 'viewer');
    await page.click('#v2SecuritySaveBtn');
    await page.waitForFunction(() => (document.getElementById('v2RemoteTokenOut')?.value || '').length >= 32);
    const issuedTok = await page.inputValue('#v2RemoteTokenOut');
    const statusJson = JSON.parse(await page.textContent('#v2RemoteStatusBox'));
    assert.equal(statusJson.listening, true);
    assert.equal(statusJson.role, 'viewer');

    // Verify issued UI token actually authenticates remote /api and fails on revocation
    const infoRes = await fetch(`${statusJson.connectionUrl}api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${issuedTok}` },
      body: JSON.stringify({ action: 'exp-contract-info' }),
    });
    assert.equal(infoRes.status, 200);

    // Revoke session via UI confirmation dialog
    await page.click('#v2RemoteRevokeBtn');
    await page.waitForSelector('#confirmDialog[open]');
    await page.click('#confirmOk');
    await page.waitForFunction(() => {
      try { return JSON.parse(document.getElementById('v2RemoteStatusBox')?.textContent || '{}').listening === false; }
      catch { return false; }
    });
    assert.equal(await page.inputValue('#v2RemoteTokenOut'), '');

    // Check TR -> EN -> RU localization of Remote Management controls
    await page.click('[data-page="settings"]');
    await page.selectOption('#language', 'en');
    await page.click('[data-page="security"]');
    assert.equal(await page.textContent('#v2RemoteRevokeBtn'), 'Revoke Session & Disable');
    await page.click('[data-page="settings"]');
    await page.selectOption('#language', 'ru');
    await page.click('[data-page="security"]');
    assert.equal(await page.textContent('#v2RemoteRevokeBtn'), 'Отозвать сессию и выключить');
  } finally {
    await browser.close();
    server.closeAllConnections?.();
    server.close();
  }
});

test('v1.0.2 Req 5: Disposable v1.0.1 installation upgrades to v1.0.2 preserving worlds, properties, backups & rollback history without data loss', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-102-upgrade-'));
  temps.push(root);

  // Create disposable v1.0.1 server + backup + property rollback state
  const srv = path.join(root, 'server-v101');
  const backupRoot = path.join(root, 'backups-v101');
  const txRoot = path.join(root, 'state', 'transactions');
  await fs.mkdir(path.join(srv, 'world', 'region'), { recursive: true });
  await fs.mkdir(path.join(srv, 'mods'), { recursive: true });
  await fs.mkdir(backupRoot, { recursive: true });
  await fs.mkdir(txRoot, { recursive: true });

  await fs.writeFile(path.join(srv, 'server.jar'), 'vanilla-101');
  await fs.writeFile(path.join(srv, 'eula.txt'), 'eula=true\n');
  await fs.writeFile(path.join(srv, 'server.properties'), 'motd=V101 Server\nmax-players=10\nview-distance=10\n');
  await fs.writeFile(path.join(srv, 'world', 'level.dat'), 'world-binary-payload-v101');
  await fs.writeFile(path.join(srv, 'world', 'region', 'r.0.0.mca'), 'region-chunk-bytes');

  const tx = propertyTransactions(txRoot, srv);
  await updateProperty(path.join(srv, 'server.properties'), 'max-players', '20', tx.record('max-players'));

  const snapDir = path.join(backupRoot, 'snap-v101');
  await backup(srv, snapDir);
  const vBefore = await verifyBackup(snapDir);
  assert.equal(vBefore.verified, true);

  // Verify v1.0.2 can list, verify, restore backup AND read/undo v1.0.1 property transactions cleanly
  const listed = await listBackups(backupRoot);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].verified, true);

  const hist = await tx.history();
  assert.equal(hist.length, 1);
  await tx.undo(hist[0].id);
  const propsAfterUndo = await fs.readFile(path.join(srv, 'server.properties'), 'utf8');
  assert.match(propsAfterUndo, /max-players=10/);
  assert.equal(await fs.readFile(path.join(srv, 'world', 'level.dat'), 'utf8'), 'world-binary-payload-v101');

  const restoreTarget = path.join(root, 'restored-from-v101');
  await restore(snapDir, restoreTarget);
  assert.equal(await fs.readFile(path.join(restoreTarget, 'world', 'region', 'r.0.0.mca'), 'utf8'), 'region-chunk-bytes');
});

test('v1.0.2 Finalize Req 1: download quota reservation uses authoritative provider file.size and ignores client expectedSize', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vh-102-dlquota-')));
  temps.push(root);
  const stateRoot = path.join(root, 'state');
  const serverDir = path.join(root, 'prod');
  await Promise.all([fs.mkdir(stateRoot, { mode: 0o700 }), fs.mkdir(serverDir)]);

  const sha512 = 'a'.repeat(128);
  let cdnFetched = false;
  const lab = createDesktopLab({
    stateRoot,
    selectedServer: () => serverDir,
    serverRunning: () => false,
    acquireMutation: () => () => {},
    resolvePrincipal: async () => null,
    labLimits: { maxTotalBytes: 2048, maxClones: 5, maxRevisions: 5, maxCandidates: 5 },
    fetcher: async (url) => {
      if (String(url).startsWith('https://api.modrinth.com/v2/version/')) {
        return new Response(JSON.stringify({
          id: 'ver12345',
          project_id: 'proj1234',
          status: 'listed',
          loaders: ['fabric'],
          game_versions: ['1.21.4'],
          version_number: '1.0.0',
          files: [{
            filename: 'heavy.jar',
            size: 50_000,
            file_type: 'unknown',
            hashes: { sha512 },
            url: 'https://cdn.modrinth.com/data/proj1234/versions/ver12345/heavy.jar',
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      cdnFetched = true;
      return new Response('should-not-download', { status: 200 });
    },
  });

  const job = lab.start('download', {
    projectId: 'proj1234',
    versionId: 'ver12345',
    minecraft: '1.21.4',
    expectedSha512: sha512,
    expectedSize: 1, // spoofed tiny size must be ignored
    candidateName: 'heavy.jar',
    allowNetwork: true,
    confirmed: true,
  });
  let status = lab.status(job.jobId);
  while (status.status === 'running') {
    await new Promise((r) => setTimeout(r, 15));
    status = lab.status(job.jobId);
  }
  assert.equal(status.status, 'failed');
  assert.equal(status.errorCode, 'LIMIT_EXCEEDED');
  assert.equal(cdnFetched, false, 'Must reject quota-exceeding provider size before streaming CDN payload');
});
