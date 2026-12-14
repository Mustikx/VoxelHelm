import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import yauzl from 'yauzl';
import { computeWeightedHealthScore } from '../src/health.js';
import { setServerResourceLimits, getServerResourceLimits } from '../src/java-manager.js';
import { copyFileBetweenServers } from '../src/file-manager.js';
import { saveModProfile, listModProfiles, applyModProfile, exportModrinthPack } from '../src/content-manager.js';

function startHeadlessDesktop(stateRoot) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['src/desktop.js', '--headless', '--data-dir', stateRoot, '--port', '0'], {
      cwd: process.cwd(),
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let settled = false;
    const onData = async (buf) => {
      out += String(buf);
      const match = out.match(/VoxelHelm headless:\s*(http:\/\/127\.0\.0\.1:\d+)\//);
      if (match && !settled) {
        settled = true;
        child.stdout.off('data', onData);
        try {
          const urlFile = path.join(stateRoot, 'headless-url.txt');
          const content = (await fs.readFile(urlFile, 'utf8')).trim();
          const hashIdx = content.indexOf('#');
          if (hashIdx === -1) throw Error(`Missing token hash in ${content}`);
          resolve({ child, baseUrl: content.slice(0, hashIdx - 1), token: content.slice(hashIdx + 1) });
        } catch (err) {
          child.kill();
          reject(err);
        }
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (d) => { out += String(d); });
    child.once('exit', (code) => {
      if (!settled) reject(Error(`Headless exited ${code}: ${out}`));
    });
  });
}

async function apiPost(baseUrl, token, action, data = {}) {
  const res = await fetch(`${baseUrl}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-vh-token': token, Origin: baseUrl },
    body: JSON.stringify({ action, data }),
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : {};
  return { status: res.status, body: parsed?.result !== undefined ? parsed.result : parsed };
}

function readZipEntries(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      const entries = {};
      zip.on('entry', (entry) => {
        zip.openReadStream(entry, (sErr, stream) => {
          if (sErr) return reject(sErr);
          const chunks = [];
          stream.on('data', (c) => chunks.push(c));
          stream.on('end', () => {
            entries[entry.fileName] = Buffer.concat(chunks).toString('utf8');
            zip.readEntry();
          });
        });
      });
      zip.on('end', () => resolve(entries));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

test('computeWeightedHealthScore weights state, TPS/MSPT, host RAM, and Smart Doctor score accurately', () => {
  const healthy = computeWeightedHealthScore({
    state: 'running',
    health: { status: 'healthy', reasons: [] },
    usage: { memUsedPercent: 45 },
    tickMetrics: { tps1m: 20, p95Mspt1m: 12 },
    doctorSummary: { score: 100 },
  });
  assert.equal(healthy.score, 100);
  assert.equal(healthy.grade, 'A');

  const degraded = computeWeightedHealthScore({
    state: 'crashed',
    health: { status: 'critical', reasons: ['SERVER_CRASHED'] },
    usage: { memUsedPercent: 95 },
    tickMetrics: { tps1m: 12, p95Mspt1m: 85 },
    doctorSummary: { score: 40 },
  });
  assert.equal(degraded.score, 0);
  assert.equal(degraded.grade, 'D');
  assert.ok(degraded.factors.includes('doctor-findings'));
});

test('setServerResourceLimits validates ranges and strictly rejects unsafe JVM injection flags', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-limits-'));
  try {
    await assert.rejects(
      () => setServerResourceLimits(tmpDir, { memoryMb: 2048, jvmFlags: ['-javaagent:evil.jar'] }),
      /allowlist/i
    );
    await assert.rejects(
      () => setServerResourceLimits(tmpDir, { memoryMb: 2048, jvmFlags: ['-XX:OnOutOfMemoryError=calc.exe'] }),
      /allowlist/i
    );
    await assert.rejects(
      () => setServerResourceLimits(tmpDir, { minMemoryMb: 4096, memoryMb: 2048 }),
      /cannot exceed/i
    );
    const saved = await setServerResourceLimits(tmpDir, {
      minMemoryMb: 1024,
      memoryMb: 4096,
      jvmFlags: ['-XX:+UseG1GC', '-XX:MaxGCPauseMillis=100'],
    });
    assert.equal(saved.minMemoryMb, 1024);
    assert.equal(saved.memoryMb, 4096);
    assert.deepEqual(saved.jvmFlags, ['-XX:+UseG1GC', '-XX:MaxGCPauseMillis=100']);
    const reloaded = await getServerResourceLimits(tmpDir);
    assert.deepEqual(reloaded, saved);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('saveModProfile, listModProfiles, applyModProfile, and exportModrinthPack round-trip cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-modpack-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'mods'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'mods', 'sodium.jar'), 'PK\x03\x04dummy-sodium');
    await fs.writeFile(path.join(tmpDir, 'mods', 'lithium.jar'), 'PK\x03\x04dummy-lithium');
    await fs.writeFile(path.join(tmpDir, 'fabric-server-launch.jar'), 'PK\x03\x04');

    const prof = await saveModProfile(tmpDir, 'baseline');
    assert.equal(prof.items.length, 2);

    const listed = await listModProfiles(tmpDir);
    assert.equal(listed.profiles.length, 1);
    assert.equal(listed.profiles[0].name, 'baseline');

    // Toggle lithium disabled manually, then re-apply baseline profile to re-enable it
    await fs.rename(path.join(tmpDir, 'mods', 'lithium.jar'), path.join(tmpDir, 'mods', 'lithium.jar.disabled'));
    const applied = await applyModProfile(tmpDir, 'baseline', { serverRunning: false });
    assert.equal(applied.appliedChanges, 1);

    const exported = await exportModrinthPack(tmpDir, { name: 'my-server-pack', versionId: '1.2.0' });
    assert.equal(exported.format, 'mrpack');
    const zipContents = await readZipEntries(exported.path);
    assert.ok(zipContents['modrinth.index.json']);
    const idx = JSON.parse(zipContents['modrinth.index.json']);
    assert.equal(idx.formatVersion, 1);
    assert.equal(idx.game, 'minecraft');
    assert.equal(idx.name, 'my-server-pack');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('headless desktop HTTP API integrates notifications, limits, cross-server copy boundaries, and status healthScore', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-api-v120-'));
  const stateRoot = path.join(root, 'state');
  const srv1 = path.join(root, 'srv1');
  const srv2 = path.join(root, 'srv2');
  const outside = path.join(root, 'unregistered');
  await fs.mkdir(srv1, { recursive: true });
  await fs.mkdir(srv2, { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  await fs.writeFile(path.join(srv1, 'server.jar'), 'PK\x03\x04');
  await fs.writeFile(path.join(srv1, 'config.cfg'), 'difficulty=hard\n');
  await fs.writeFile(path.join(srv2, 'server.jar'), 'PK\x03\x04');

  const daemon = await startHeadlessDesktop(stateRoot);
  try {
    assert.equal((await apiPost(daemon.baseUrl, daemon.token, 'server-registry-upsert', { path: srv2, name: 'BackupSrv' })).status, 200);
    assert.equal((await apiPost(daemon.baseUrl, daemon.token, 'select', { path: srv1 })).status, 200);

    const st = await apiPost(daemon.baseUrl, daemon.token, 'status');
    assert.equal(st.status, 200, `Unexpected status response: ${JSON.stringify(st.body)}`);
    assert.equal(typeof st.body.healthScore?.score, 'number', `Expected healthScore in ${JSON.stringify(st.body)}`);
    assert.ok(['A', 'B', 'C', 'D'].includes(st.body.healthScore.grade));

    const limSet = await apiPost(daemon.baseUrl, daemon.token, 'server-limits-set', { minMemoryMb: 512, memoryMb: 2048, jvmFlags: ['-XX:+UseG1GC'] });
    assert.equal(limSet.status, 200, `Unexpected limits error: ${JSON.stringify(limSet.body)}`);
    assert.equal(limSet.body.memoryMb, 2048);

    const badCopy = await apiPost(daemon.baseUrl, daemon.token, 'files-copy-between', { from: 'config.cfg', targetServerDir: outside, to: 'config.cfg' });
    assert.equal(badCopy.status, 400);

    const okCopy = await apiPost(daemon.baseUrl, daemon.token, 'files-copy-between', { from: 'config.cfg', targetServerDir: srv2, to: 'copied.cfg' });
    assert.equal(okCopy.status, 200);
    assert.equal(await fs.readFile(path.join(srv2, 'copied.cfg'), 'utf8'), 'difficulty=hard\n');

    const notifs = await apiPost(daemon.baseUrl, daemon.token, 'notifications-list');
    assert.equal(notifs.status, 200);
    assert.ok(Array.isArray(notifs.body.items));

    assert.equal((await apiPost(daemon.baseUrl, daemon.token, 'notifications-clear')).body.cleared, true);
  } finally {
    if (daemon.child.exitCode === null && daemon.child.signalCode === null) {
      const exited = new Promise((r) => daemon.child.once('exit', r));
      daemon.child.kill('SIGTERM');
      await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
      if (daemon.child.exitCode === null) daemon.child.kill('SIGKILL');
    }
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
});

test('copyFileBetweenServers blocks path traversal and self-overwrite', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-copy-sec-'));
  const a = path.join(root, 'a');
  const b = path.join(root, 'b');
  await fs.mkdir(a, { recursive: true });
  await fs.mkdir(b, { recursive: true });
  await fs.writeFile(path.join(a, 'ok.txt'), 'hi');
  try {
    await assert.rejects(() => copyFileBetweenServers(a, '../evil.txt', b, 'ok.txt'), /escapes|Unsafe/);
    await assert.rejects(() => copyFileBetweenServers(a, 'ok.txt', b, '../evil.txt'), /escapes|Unsafe/);
    await assert.rejects(() => copyFileBetweenServers(a, 'ok.txt', a, 'ok.txt'), /same file/i);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Chrome E2E verifies Mod Profiles, .mrpack Export, JVM Resource Limits & Event Notifications UI', { timeout: 60_000 }, async (t) => {
  const { chromium } = await import('playwright-core');
  const { findBrowserExecutable } = await import('./helpers/browser.js');
  const executablePath = findBrowserExecutable();
  if (!executablePath) return t.skip('Chrome/Chromium binary not found');

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-chrome-v120-'));
  const srv = path.join(root, 'srv');
  await fs.mkdir(path.join(srv, 'mods'), { recursive: true });
  await fs.writeFile(path.join(srv, 'mods', 'demo.jar'), 'PK\x03\x04dummy');
  await fs.writeFile(path.join(srv, 'fabric-server-launch.jar'), 'PK\x03\x04');

  const dataDir = path.join(root, 'data');
  const daemon = await startHeadlessDesktop(dataDir);
  let browser;
  try {
    browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(`${daemon.baseUrl}/#${daemon.token}`, { waitUntil: 'networkidle' });

    // Select server cleanly
    await page.fill('#folder', srv);
    await page.click('#select');
    await page.waitForFunction(() => (document.getElementById('selected')?.textContent || '').length > 0 && !document.getElementById('select')?.disabled);

    // 1. Mods page -> save profile + export .mrpack
    await page.click('[data-page="mods"]');
    await page.fill('#v2ModProfileName', 'e2e-profile');
    await page.click('[data-i="v2SaveModProfileBtn"]');
    await page.waitForFunction(() => (document.getElementById('notice')?.textContent || '').includes('e2e-profile'));
    await page.click('[data-i="v2ExportMrpackBtn"]');
    await page.waitForFunction(() => (document.getElementById('notice')?.textContent || '').includes('mrpack'));

    // 2. Automation page -> save JVM limits
    await page.click('[data-page="automation"]');
    await page.fill('#v2LimitsMinMb', '512');
    await page.fill('#v2LimitsMaxMb', '2048');
    await page.fill('#v2LimitsFlags', '-XX:+UseG1GC');
    await page.click('[data-i="v2LimitsSaveBtn"]');
    await page.waitForFunction(() => (document.getElementById('notice')?.textContent || '').includes('max=2048M'));

    // 3. DevTools page -> notifications list & clear
    await page.click('[data-page="devtools"]');
    await page.click('#v2NotificationsBtn');
    await page.waitForFunction(() => (document.getElementById('v2DevToolsMount')?.textContent || '').includes('items'));
    await page.click('#v2NotificationsClearBtn');
    await page.waitForFunction(() => (document.getElementById('v2DevToolsMount')?.textContent || '').includes('[]'));

    assert.deepEqual(errors, []);
  } finally {
    await browser?.close?.().catch(() => {});
    if (daemon.child.exitCode === null && daemon.child.signalCode === null) {
      const exited = new Promise((r) => daemon.child.once('exit', r));
      daemon.child.kill('SIGTERM');
      await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
      if (daemon.child.exitCode === null) daemon.child.kill('SIGKILL');
    }
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
});
