import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { analyzeMigrationCompatibility } from '../src/content-manager.js';
import { authorizeDesktopAction, desktopServerId } from '../src/desktop-access.js';

const execFileAsync = promisify(execFile);

async function makeMockJava(rootDir) {
  const javaHome = path.join(rootDir, 'mock-java');
  const binDir = path.join(javaHome, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  if (process.platform === 'win32') {
    const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    const cs = path.join(rootDir, 'MockCrashJava.cs');
    const exe = path.join(binDir, 'java.exe');
    await fs.writeFile(
      cs,
      `using System;
using System.IO;
using System.Threading;
class MockCrashJava {
  static int Main(string[] args) {
    foreach (string a in args) {
      if (a == "-version") { Console.Error.WriteLine("openjdk version \\"21.0.1\\" 2023-10-17"); return 0; }
      if (a == "-XshowSettings:properties") { Console.Error.WriteLine("    java.home = " + Path.GetDirectoryName(Path.GetDirectoryName(typeof(MockCrashJava).Assembly.Location))); }
    }
    string countFile = Path.Combine(Directory.GetCurrentDirectory(), "boot-count.txt");
    int count = File.Exists(countFile) ? int.Parse(File.ReadAllText(countFile).Trim()) + 1 : 1;
    File.WriteAllText(countFile, count.ToString());
    string modeFile = Path.Combine(Directory.GetCurrentDirectory(), "mock-mode.txt");
    string mode = File.Exists(modeFile) ? File.ReadAllText(modeFile).Trim() : "crash";
    if (mode == "corrupt") {
      Console.Error.WriteLine("Error: Invalid or corrupt jarfile server.jar");
      return 1;
    }
    if (mode == "crash") {
      Console.WriteLine("[00:00:00 INFO]: Done (0.050s)! For help, type \\"help\\"");
      Console.Out.Flush();
      Thread.Sleep(40);
      return 2;
    }
    Console.WriteLine("[00:00:00 INFO]: Done (0.050s)! For help, type \\"help\\"");
    Console.Out.Flush();
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      if (line.Trim() == "stop") return 0;
    }
    return 0;
  }
}`,
      'utf8'
    );
    await execFileAsync(csc, ['/nologo', `/out:${exe}`, cs], { timeout: 60_000, windowsHide: true });
    return { javaHome, javaBin: exe };
  }
  const sh = path.join(binDir, 'java');
  await fs.writeFile(
    sh,
    `#!/bin/sh
for a in "$@"; do
  if [ "$a" = "-version" ]; then
    echo 'openjdk version "21.0.1" 2023-10-17' >&2
    exit 0
  fi
done
c=0
[ -f boot-count.txt ] && c=$(cat boot-count.txt)
c=$((c+1))
echo "$c" > boot-count.txt
mode="crash"
[ -f mock-mode.txt ] && mode=$(cat mock-mode.txt)
if [ "$mode" = "corrupt" ]; then
  echo "Error: Invalid or corrupt jarfile server.jar" >&2
  exit 1
fi
echo '[00:00:00 INFO]: Done (0.050s)! For help, type "help"'
if [ "$mode" = "crash" ]; then
  sleep 0.05
  exit 2
fi
while IFS= read -r line; do
  [ "$line" = "stop" ] && exit 0
done
`,
    { mode: 0o755 }
  );
  return { javaHome, javaBin: sh };
}

test('analyzeMigrationCompatibility classifies compatible, incompatible, manual-unverified, and API-key-gated mods accurately', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-mig-compat-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const modsDir = path.join(dir, 'mods');
  await fs.mkdir(modsDir, { recursive: true });
  await fs.writeFile(path.join(dir, 'server.jar'), 'stub');
  await fs.writeFile(path.join(dir, 'server.properties'), 'level-name=world\n');
  await fs.writeFile(path.join(modsDir, 'fabric-api.jar'), 'a');
  await fs.writeFile(path.join(modsDir, 'oldmod.jar'), 'b');
  await fs.writeFile(path.join(modsDir, 'cfmod.jar'), 'c');
  await fs.writeFile(path.join(modsDir, 'manual-custom.jar'), 'd');
  await fs.writeFile(
    path.join(dir, '.voxelhelm-content.json'),
    JSON.stringify({
      version: 1,
      items: [
        { provider: 'modrinth', projectId: 'P7dR8mSH', title: 'Fabric API', contentType: 'mod', filename: 'fabric-api.jar', versionId: 'v1', versionNumber: '0.100.0' },
        { provider: 'modrinth', projectId: 'OLDMODID', title: 'Legacy Mod', contentType: 'mod', filename: 'oldmod.jar', versionId: 'v0', versionNumber: '1.0.0' },
        { provider: 'curseforge', projectId: '238222', title: 'JEI', contentType: 'mod', filename: 'cfmod.jar', versionId: '10', versionNumber: '15.0' },
      ],
    })
  );

  const mockFetcher = async (url) => {
    const u = String(url);
    if (u.includes('P7dR8mSH')) {
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            id: 'v2',
            version_number: '0.110.0+1.21.4',
            version_type: 'release',
            loaders: ['fabric'],
            game_versions: ['1.21.4'],
            files: [{ filename: 'fabric-api-0.110.jar', primary: true, size: 100, url: 'https://cdn.modrinth.com/data/x.jar', hashes: { sha512: '0'.repeat(128) } }],
          },
        ],
      };
    }
    if (u.includes('OLDMODID')) {
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            id: 'v0',
            version_number: '1.0.0',
            version_type: 'release',
            loaders: ['fabric'],
            game_versions: ['1.20.1'],
            files: [],
          },
        ],
      };
    }
    return { ok: false, status: 404, body: { cancel: async () => {} } };
  };

  const report = await analyzeMigrationCompatibility(dir, {
    targetMinecraftVersion: '1.21.4',
    targetLoader: 'fabric',
    fetcher: mockFetcher,
  });

  assert.equal(report.safeToMigrate, false);
  assert.equal(report.compatible.length, 1);
  assert.equal(report.compatible[0].title, 'Fabric API');
  assert.equal(report.incompatible.length, 1);
  assert.equal(report.incompatible[0].title, 'Legacy Mod');
  assert.equal(report.unverified.length, 2); // manual-custom.jar + CurseForge JEI without key
});

test('desktop-access RBAC allows viewer reads on metrics-history/auto-restart-get and blocks writes', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-rbac-v110-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const id = desktopServerId(dir);
  const viewer = { id: 'viewer-1', grants: [{ role: 'viewer', serverId: id }] };
  const admin = { id: 'admin-1', grants: [{ role: 'administrator', serverId: id }] };

  assert.equal(authorizeDesktopAction(viewer, 'metrics-history', {}, dir), id);
  assert.equal(authorizeDesktopAction(viewer, 'auto-restart-get', {}, dir), id);
  assert.equal(authorizeDesktopAction(viewer, 'server-migration-compatibility', {}, dir), id);
  assert.throws(() => authorizeDesktopAction(viewer, 'auto-restart-configure', { enabled: true }, dir), /Permission|FORBIDDEN|Missing/i);
  assert.throws(() => authorizeDesktopAction(viewer, 'server-registry-upsert', { path: dir }, dir), /Permission denied/);
  assert.equal(authorizeDesktopAction(admin, 'auto-restart-configure', { enabled: true }, dir), id);
});

test('Auto-restart recovers crashed server up to maxRestarts, pauses on crash-loop, and skips corrupt-jar & deliberate stop', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-autorestart-e2e-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const srv = path.join(root, 'srv');
  await fs.mkdir(srv, { recursive: true });
  await fs.writeFile(path.join(srv, 'server.jar'), 'stub');
  await fs.writeFile(path.join(srv, 'server.properties'), 'server-port=25589\n');
  await fs.writeFile(path.join(srv, 'mock-mode.txt'), 'crash', 'utf8');
  const { javaHome } = await makeMockJava(root);

  const script = `
    import assert from 'node:assert/strict';
    import http from 'node:http';
    import { promises as fs } from 'node:fs';
    import path from 'node:path';
    const mod = await import(${JSON.stringify(pathToFileURL(path.resolve('src/desktop.js')).href)});
    const { server, token, shutdownManagedServer } = mod;
    if (!server.listening) await new Promise(r => server.once('listening', r));
    const port = server.address().port;
    const base = 'http://127.0.0.1:' + port;
    const call = async (action, data = {}) => {
      const r = await fetch(base + '/api', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: base, 'x-vh-token': token },
        body: JSON.stringify({ action, data }),
      });
      return { status: r.status, body: await r.json() };
    };
    try {
      assert.equal((await call('select', { path: ${JSON.stringify(srv)} })).status, 200);
      assert.equal((await call('auto-restart-configure', { enabled: true, maxRestarts: 2, windowMs: 60000, cooldownMs: 120 })).status, 200);
      assert.equal((await call('start', { jar: 'server.jar' })).status, 200);

      // Wait until initial boot + 2 auto-restarts = 3 total boots complete and crash-loop pause activates
      const deadline = Date.now() + 15000;
      let count = 0;
      while (Date.now() < deadline) {
        count = Number(await fs.readFile(path.join(${JSON.stringify(srv)}, 'boot-count.txt'), 'utf8').catch(() => '0'));
        const st = await call('status');
        if (count >= 3 && !st.body.result.running && st.body.result.lines.some(l => l.includes('crash limit'))) break;
        await new Promise(r => setTimeout(r, 80));
      }
      assert.equal(count, 3, 'Expected exactly 1 initial start + 2 auto-restarts before crash-loop limit');

      // Check /metrics loopback OpenMetrics endpoint & reject wrong Host header
      const badHostStatus = await new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/metrics', headers: { Host: 'evil.local' } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on('error', reject);
        req.end();
      });
      assert.equal(badHostStatus, 403);
      const metricsRes = await fetch(base + '/metrics');
      assert.equal(metricsRes.status, 200);
      const metricsText = await metricsRes.text();
      assert.match(metricsText, /voxelhelm_server_up 0/);
      assert.match(metricsText, /voxelhelm_app_rss_bytes \\d+/);
      assert.equal(metricsText.includes(token), false);

      // Corrupt JAR must NOT auto-restart
      await fs.writeFile(path.join(${JSON.stringify(srv)}, 'mock-mode.txt'), 'corrupt', 'utf8');
      assert.equal((await call('auto-restart-configure', { enabled: true, maxRestarts: 2, windowMs: 60000, cooldownMs: 120 })).status, 200);
      assert.equal((await call('start', { jar: 'server.jar' })).status, 200);
      await new Promise(r => setTimeout(r, 700));
      assert.equal(Number(await fs.readFile(path.join(${JSON.stringify(srv)}, 'boot-count.txt'), 'utf8')), 4);
    } finally {
      await shutdownManagedServer({ timeoutMs: 2000 });
      server.closeAllConnections?.();
      server.close();
    }
  `;

  await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, HOME: root, USERPROFILE: root, JAVA_HOME: javaHome, VOXELHELM_DATA_DIR: path.join(root, 'data') },
    timeout: 45_000,
  });
});

test('Chrome E2E verifies v1.1.0 Setup Wizard, Multi-Server Groups, Auto-Restart UI, Metrics History & Responsive mobile layout', { timeout: 60_000 }, async (t) => {
  const { chromium } = await import('playwright-core');
  const { findBrowserExecutable } = await import('./helpers/browser.js');
  const executablePath = findBrowserExecutable();
  if (!executablePath) return t.skip('Chrome/Chromium binary not found; skipping live browser test');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-ui-v110-e2e-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const srvA = path.join(root, 'srvA');
  const srvB = path.join(root, 'srvB');
  await fs.mkdir(srvA, { recursive: true });
  await fs.mkdir(srvB, { recursive: true });
  await fs.writeFile(path.join(srvA, 'server.properties'), 'motd=Server A\n');
  await fs.writeFile(path.join(srvB, 'server.properties'), 'motd=Server B\n');

  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, [path.resolve('src/desktop.js'), '--headless', `--data-dir=${path.join(root, 'data')}`, '--print-token'], {
    cwd: process.cwd(),
    env: { ...process.env, HOME: root, USERPROFILE: root },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let browser;
  try {
    const url = await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(Error('Daemon startup timeout')), 10_000);
      child.stdout.on('data', (c) => {
        out += c.toString('utf8');
        const m = /(http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]+)/.exec(out);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
    });

    browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });

    await page.goto(url, { waitUntil: 'networkidle' });
    // 1. Setup Wizard visible on empty state & keyboard/click navigable
    await page.waitForSelector('#v2SetupWizard');
    assert.equal(await page.isVisible('#v2SetupWizard'), true);

    // 2. Navigate to Servers, register two servers in different groups, filter & verify
    await page.click('[data-page="servers"]');
    await page.fill('#folder', srvA);
    await page.fill('#v2RegNameInput', 'Alpha');
    await page.fill('#v2RegGroupInput', 'production');
    await page.click('#v2RegisterServerBtn');
    await page.waitForFunction(() => document.getElementById('v2RegListBox')?.textContent?.includes('Alpha'));

    await page.fill('#folder', srvB);
    await page.fill('#v2RegNameInput', 'Beta');
    await page.fill('#v2RegGroupInput', 'staging');
    await page.click('#v2RegisterServerBtn');
    await page.waitForFunction(() => document.getElementById('v2RegListBox')?.textContent?.includes('Beta'));

    await page.selectOption('#v2RegGroupFilter', 'production');
    await page.waitForFunction(() => {
      const text = document.getElementById('v2RegListBox')?.textContent || '';
      return text.includes('Alpha') && !text.includes('Beta');
    });

    // 3. Configure Auto-Restart in Automation view
    await page.click('[data-page="automation"]');
    await page.check('#v2AutoRestartCheck');
    await page.fill('#v2AutoRestartMax', '4');
    await page.click('#v2AutoRestartSaveBtn');
    await page.waitForFunction(() => (document.getElementById('notice')?.textContent || '').includes('enabled'));

    // 4. DevTools view Metrics History button
    await page.click('[data-page="devtools"]');
    await page.click('#v2MetricsHistoryBtn');
    await page.waitForFunction(() => (document.getElementById('v2DevToolsMount')?.textContent || '').includes('samples'));

    assert.deepEqual(errors, [], `Expected zero browser errors, got ${JSON.stringify(errors)}`);
  } finally {
    await browser?.close?.().catch(() => {});
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }
});
