import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { promisify } from 'node:util';
import { createSandboxCloneService } from '../src/sandbox-clone.js';
import { verifyRevision } from '../src/revision-integrity.js';
import { diagnoseDependenciesOffline, createDependencyResolver } from '../src/dependency-resolver.js';

const execFileAsync = promisify(execFile);
const CORE_LAB_ROOT = path.resolve(import.meta.dirname, '..');
const EXP_ROOT = CORE_LAB_ROOT;

const temps = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => {})));
});

function fabricJar(meta) {
  const name = Buffer.from('fabric.mod.json'), body = Buffer.from(JSON.stringify(meta));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}

test('Live 1 (core-lab): Real Modrinth HTTPS dependency resolution, SHA-512 download, offline repair, and manifest verification', { timeout: 60_000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-live1-'));
  temps.push(root);

  const productionRoot = path.join(root, 'prod');
  const sandboxRoot = path.join(root, 'sandbox');
  const revisionRoot = path.join(root, 'revisions');
  const candidateRoot = path.join(root, 'candidates');
  for (const d of [productionRoot, sandboxRoot, revisionRoot, candidateRoot]) {
    await fs.mkdir(d, { recursive: true });
  }
  await fs.mkdir(path.join(productionRoot, 'mods'), { recursive: true });
  await fs.writeFile(path.join(productionRoot, 'server.jar'), Buffer.from('dummy-fabric-server-jar'));

  // Fixture mod declaring a real Modrinth dependency (`clumps` or `fabric-api`)
  const demoMod = fabricJar({
    schemaVersion: 1,
    id: 'demo-live-mod',
    version: '1.0.0',
    depends: { 'cloth-config': '>=15.0.0' },
  });
  await fs.writeFile(path.join(productionRoot, 'mods', 'demo-live-mod.jar'), demoMod);

  const principal = { id: 'admin', grants: [{ role: 'administrator', serverId: 'srv-live' }] };
  const roots = { serverRoot: productionRoot, productionRoot, sandboxRoot, revisionRoot, candidateRoot };
  const clone = createSandboxCloneService({
    resolveRoots: async () => roots,
    resolvePrincipal: async () => principal,
  });
  await clone({ principal, serverId: 'srv-live', serverJar: 'server.jar', cloneName: 'clone-1' });
  const cloneDir = path.join(sandboxRoot, 'clone-1');

  const preDiag = await diagnoseDependenciesOffline(cloneDir);
  assert.equal(preDiag.missing.some((m) => m.dependency === 'cloth-config'), true, 'Expected missing cloth-config before repair');

  const resolver = createDependencyResolver({
    resolveRoots: async () => roots,
    resolvePrincipal: async () => principal,
    fetcher: fetch,
  });

  const resolved = await resolver.analyzeAndResolve({
    principal,
    serverId: 'srv-live',
    cloneName: 'clone-1',
    minecraft: '1.21.4',
    providers: ['modrinth'],
    allowNetwork: true,
  });

  assert.equal(resolved.status, 'resolved', `Expected resolved status, got: ${JSON.stringify(resolved)}`);
  const match = resolved.resolutions.find((r) => r.dependency === 'cloth-config');
  assert.ok(match && match.status === 'resolved' && match.sha512 && match.url);

  const repaired = await resolver.downloadAndRepairRevision({
    principal,
    serverId: 'srv-live',
    cloneName: 'clone-1',
    revisionName: 'rev-live-1',
    minecraft: '1.21.4',
    resolution: match,
    allowNetwork: true,
    confirmed: true,
  });

  const revDir = repaired.path || path.join(revisionRoot, 'rev-live-1');
  const verified = await verifyRevision(revDir);
  assert.ok(verified.revisionDigest);

  const postDiag = await diagnoseDependenciesOffline(revDir);
  assert.equal(postDiag.missing.length, 0, `Remaining missing deps after repair: ${JSON.stringify(postDiag.missing)}`);
});

test('Live 2 (experience): Real PaperMC + Mojang API lookup, live desktop HTTP server, Remote Dashboard auth, and Chrome TR/EN/RU switch', { timeout: 60_000 }, async () => {
  const script = `
    import assert from 'node:assert/strict';
    import { existsSync } from 'node:fs';
    import { chromium } from 'playwright-core';
    import { findBrowserExecutable } from './test/helpers/browser.js';
    import { resolveDistributionDownload } from './src/server-creator.js';

    const [vanilla, paper] = await Promise.all([
      resolveDistributionDownload('vanilla', '1.21.4'),
      resolveDistributionDownload('paper', '1.21.4'),
    ]);
    assert.ok(vanilla.url && vanilla.url.startsWith('https://'), 'Live Mojang URL failed');
    assert.ok(paper.url && paper.url.startsWith('https://'), 'Live PaperMC URL failed');

    const { server, token } = await import('./src/desktop.js');
    if (!server.listening) await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    const localOrigin = 'http://127.0.0.1:' + port;

    const cfgRes = await fetch(localOrigin + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-vh-token': token, Origin: localOrigin },
      body: JSON.stringify({ action: 'remote-dashboard-configure', data: { optedIn: true, rotateToken: true } }),
    });
    assert.equal(cfgRes.status, 200);
    const cfg = (await cfgRes.json()).result;
    assert.equal(cfg.listener.listening, true);
    const remoteOrigin = 'http://127.0.0.1:' + cfg.listener.port;

    const unauth = await fetch(remoteOrigin + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: remoteOrigin },
      body: JSON.stringify({ action: 'status' }),
    });
    assert.equal(unauth.status, 403);

    const auth = await fetch(remoteOrigin + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.issuedToken, Origin: remoteOrigin },
      body: JSON.stringify({ action: 'exp-contract-info' }),
    });
    assert.equal(auth.status, 200);

    await fetch(localOrigin + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-vh-token': token, Origin: localOrigin },
      body: JSON.stringify({ action: 'remote-dashboard-configure', data: { optedIn: false } }),
    });

    const chromePath = findBrowserExecutable();
    assert.ok(chromePath, 'Chrome/Chromium binary required for live UI check');
    const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const page = await browser.newPage();
      await page.goto(localOrigin + '/#' + token, { waitUntil: 'domcontentloaded' });
      await page.click('[data-page="mods"]');
      await page.waitForSelector('#v2ContentCenter h2', { state: 'visible' });
      const trTitle = await page.textContent('#v2ContentCenter h2');
      await page.click('[data-page="settings"]');
      await page.selectOption('#language', 'en');
      await page.click('[data-page="mods"]');
      const enTitle = await page.textContent('#v2ContentCenter h2');
      await page.click('[data-page="settings"]');
      await page.selectOption('#language', 'ru');
      await page.click('[data-page="mods"]');
      const ruTitle = await page.textContent('#v2ContentCenter h2');
      assert.notEqual(trTitle, enTitle);
      assert.notEqual(enTitle, ruTitle);
    } finally {
      await browser.close();
      server.close();
    }
    console.log(JSON.stringify({ ok: true, vanilla: vanilla.url, paper: paper.url }));
  `;
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: EXP_ROOT,
    timeout: 55_000,
  });
  const parsed = JSON.parse(stdout.trim().split(/\r?\n/).pop());
  assert.equal(parsed.ok, true);
});
