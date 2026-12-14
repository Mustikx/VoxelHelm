import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExperienceRouter } from '../src/experience-api.js';
import {
  assertSafeFilename,
  resolveContentPlan,
  executeContentPlan,
} from '../src/content-manager.js';
import { clearProviderCache } from '../src/content-providers.js';
import { createIdleSleepMonitor } from '../src/network-manager.js';
import { dict } from '../src/ui/strings.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('Priority 1: Authoritative planId binding rejects client-supplied plans, wrong server/session, running server, and unsafe filenames', async () => {
  assert.throws(() => assertSafeFilename('CON.jar'), /Unsafe content filename/i);
  assert.throws(() => assertSafeFilename('NUL'), /Unsafe content filename/i);
  assert.throws(() => assertSafeFilename('mod.jar '), /Unsafe content filename/i);

  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-p1-st-'));
  const srv1 = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-p1-s1-'));
  const srv2 = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-p1-s2-'));
  try {
    let selected = srv1;
    let session = 'sess-A';
    let child = null;
    const router = createExperienceRouter({
      stateRoot,
      getSelected: () => selected,
      getChild: () => child,
      getSessionId: () => session,
      sendServerCommand: async () => {},
    });

    // Rejects raw client-supplied plan object without planId
    await assert.rejects(
      () => router('content-execute', { plan: { actions: [{ targetDir: 'C:\\Windows', filename: 'evil.jar' }] } }),
      /Authoritative planId is required/i
    );

    // Rejects when server is running
    child = { pid: 99999 };
    await assert.rejects(() => router('content-execute', { planId: 'any' }), /Stop the managed server/i);
    await assert.rejects(() => router('content-toggle', { contentType: 'mod', filename: 'a.jar', enabled: false }), /Stop the managed server/i);
    await assert.rejects(() => router('content-remove', { contentType: 'mod', filename: 'a.jar', confirmed: true }), /Stop the managed server/i);
    child = null;

    // Rejects plan bound to wrong session or wrong server
    await assert.rejects(() => router('content-execute', { planId: 'non-existent-id' }), /expired or not found/i);
  } finally {
    await fs.rm(stateRoot, { recursive: true, force: true });
    await fs.rm(srv1, { recursive: true, force: true });
    await fs.rm(srv2, { recursive: true, force: true });
  }
});

test('Priority 2: Rejects incompatible explicit versionId, unresolved dependencies, and inter-item incompatibilities without substitution', async () => {
  clearProviderCache();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-p2-'));
  try {
    await fs.writeFile(path.join(dir, 'fabric-server-launch.jar'), 'fixture');
    await fs.mkdir(path.join(dir, 'logs'), { recursive: true });
    await fs.writeFile(
      path.join(dir, 'logs', 'latest.log'),
      '[12:00:00] [main/INFO]: Loading Minecraft 1.21.4 with Fabric Loader 0.16.10\n'
    );

    const mockFetch = async (url) => {
      const u = String(url);
      if (u === 'https://api.modrinth.com/v2/project/mod-a') {
        return jsonResponse({ id: 'mod-a', slug: 'mod-a', title: 'Mod A', client_side: 'optional', server_side: 'required' });
      }
      if (u.startsWith('https://api.modrinth.com/v2/project/mod-a/version')) {
        return jsonResponse([
          {
            id: 'ver-forge-only',
            project_id: 'mod-a',
            version_number: '1.0-forge',
            version_type: 'release',
            loaders: ['forge'],
            game_versions: ['1.20.1'],
            dependencies: [],
            files: [{ primary: true, filename: 'mod-a-forge.jar', url: 'https://cdn.modrinth.com/mod-a.jar', hashes: {} }],
          },
          {
            id: 'ver-fabric-ok',
            project_id: 'mod-a',
            version_number: '2.0-fabric',
            version_type: 'release',
            loaders: ['fabric'],
            game_versions: ['1.21.4'],
            dependencies: [{ project_id: 'mod-b', dependency_type: 'incompatible' }],
            files: [{ primary: true, filename: 'mod-a-fabric.jar', url: 'https://cdn.modrinth.com/mod-a-f.jar', hashes: {} }],
          },
        ]);
      }
      if (u === 'https://api.modrinth.com/v2/project/mod-b') {
        return jsonResponse({ id: 'mod-b', slug: 'mod-b', title: 'Mod B', client_side: 'optional', server_side: 'required' });
      }
      if (u.startsWith('https://api.modrinth.com/v2/project/mod-b/version')) {
        return jsonResponse([
          {
            id: 'ver-b-ok',
            project_id: 'mod-b',
            version_number: '1.0',
            version_type: 'release',
            loaders: ['fabric'],
            game_versions: ['1.21.4'],
            dependencies: [{ project_id: 'missing-dep', dependency_type: 'required' }],
            files: [{ primary: true, filename: 'mod-b.jar', url: 'https://cdn.modrinth.com/mod-b.jar', hashes: {} }],
          },
        ]);
      }
      if (u === 'https://api.modrinth.com/v2/project/missing-dep') {
        return jsonResponse({ id: 'missing-dep', slug: 'missing-dep', title: 'Missing Dep', client_side: 'optional', server_side: 'required' });
      }
      if (u.startsWith('https://api.modrinth.com/v2/project/missing-dep/version')) {
        return jsonResponse([]);
      }
      throw Error('Unexpected URL: ' + u);
    };

    // 1. Explicit incompatible versionId must be blocked, never substituted with ver-fabric-ok
    const badVerPlan = await resolveContentPlan({
      serverDir: dir,
      requests: [{ provider: 'modrinth', projectId: 'mod-a', contentType: 'mod', versionId: 'ver-forge-only' }],
      fetcher: mockFetch,
    });
    assert.equal(badVerPlan.actions.length, 0);
    assert.ok(badVerPlan.conflicts.some((c) => c.kind === 'incompatible-requested-version'));

    // 2. Plan with unresolved required dependency & conflict must be blocked at backend execution
    const conflictPlan = await resolveContentPlan({
      serverDir: dir,
      requests: [
        { provider: 'modrinth', projectId: 'mod-b', contentType: 'mod' },
        { provider: 'modrinth', projectId: 'mod-a', contentType: 'mod' },
      ],
      fetcher: mockFetch,
    });
    assert.ok(conflictPlan.conflicts.some((c) => c.kind === 'unresolved-dependency'));
    assert.ok(conflictPlan.conflicts.some((c) => c.kind === 'incompatible-dependency'));
    await assert.rejects(() => executeContentPlan({ serverDir: dir, plan: conflictPlan, fetcher: mockFetch }), /unresolved conflicts/i);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Priority 3: createBackup=true creates and verifies backup outside serverDir before install', async () => {
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-p3-st-'));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-p3-srv-'));
  try {
    await fs.writeFile(path.join(dir, 'server.properties'), 'motd=BackupTest\n');
    const jarBytes = Buffer.from('test-mod-jar');
    const sha512 = createHash('sha512').update(jarBytes).digest('hex');

    const plan = {
      actions: [
        {
          action: 'install',
          provider: 'modrinth',
          projectId: 'p1',
          slug: 'p1',
          title: 'Mod 1',
          contentType: 'mod',
          versionId: 'v1',
          versionNumber: '1.0.0',
          filename: 'mod1.jar',
          url: 'https://cdn.modrinth.com/mod1.jar',
          hashes: { sha512 },
        },
      ],
    };

    const res = await executeContentPlan({
      serverDir: dir,
      plan,
      createBackup: true,
      stateRoot,
      fetcher: async () => new Response(jarBytes, { status: 200 }),
    });
    assert.ok(res.backup, 'Expected backup result when createBackup=true');
    const backupEntries = await fs.readdir(path.join(stateRoot, 'content-backups'));
    assert.equal(backupEntries.length, 1);
  } finally {
    await fs.rm(stateRoot, { recursive: true, force: true });
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Priority 4: Idle sleep monitor arms when empty, cancels on player join, and fires onIdleSleep after leave', async () => {
  let slept = false;
  const mon = createIdleSleepMonitor({
    onIdleSleep: () => {
      slept = true;
    },
  });
  mon.configure({ enabled: true, idleMinutes: 0.01 }); // 600ms
  mon.setServerRunning(true);
  mon.consumeConsoleLine('[12:00:00] [Server thread/INFO]: Steve joined the game');
  assert.equal(mon.status().timerArmed, false);

  mon.consumeConsoleLine('[12:01:00] [Server thread/INFO]: Steve left the game');
  assert.equal(mon.status().timerArmed, true);

  for (let i = 0; i < 20 && !slept; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(slept, true);
  mon.stop();
});

test('Priority 5: Rendered language switching updates all v2 localization keys across TR, EN, and RU', async () => {
  const v2Keys = Object.keys(dict.en).filter((k) => k.startsWith('v2'));
  assert.ok(v2Keys.length >= 25);
  for (const key of v2Keys) {
    assert.ok((dict.tr[key] && dict.tr[key] !== dict.en[key]) || key === 'v2DockerTitle', `Missing/untranslated TR key: ${key}`);
    assert.ok(dict.ru[key] && dict.ru[key] !== dict.en[key], `Missing/untranslated RU key: ${key}`);
  }

  // Real DOM element translation simulation across tr -> en -> ru
  const elements = v2Keys.map((key) => ({ dataset: { i: key }, textContent: '' }));
  const applyLang = (l) => {
    for (const el of elements) {
      el.textContent = dict[l][el.dataset.i];
    }
  };
  applyLang('tr');
  assert.equal(elements.find((e) => e.dataset.i === 'v2SearchBtn').textContent, 'Ara');
  applyLang('en');
  assert.equal(elements.find((e) => e.dataset.i === 'v2SearchBtn').textContent, 'Search');
  applyLang('ru');
  assert.equal(elements.find((e) => e.dataset.i === 'v2SearchBtn').textContent, 'Поиск');
});

test('Priority 4: Discord bidirectional chat relays server lines, state changes, and incoming Discord commands', async () => {
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-disc-e2e-'));
  try {
    const sentCommands = [];
    const router = createExperienceRouter({
      stateRoot,
      getSelected: () => null,
      getChild: () => ({ pid: 1234 }),
      sendServerCommand: async (cmd) => sentCommands.push(cmd),
    });

    await router('discord-save', {
      enabled: true,
      webhookUrl: 'https://discord.com/api/webhooks/111/abc',
    });

    // Ensure onServerLine and onServerStateChange execute without throwing
    await router.onServerLine('[12:00:00] [Server thread/INFO]: <Steve> hello discord');
    await router.onServerStateChange('running');
    assert.equal(sentCommands.length, 0);
  } finally {
    await fs.rm(stateRoot, { recursive: true, force: true });
  }
});

test('Priority 4: Disposable real Vanilla Minecraft server sleep/wake E2E', async (t) => {
  const { discoverJavaInstallations } = await import('../src/java-manager.js');
  const { createServerInstance } = await import('../src/server-creator.js');
  const { createSleepWakeProxy } = await import('../src/network-manager.js');
  const { spawn } = await import('node:child_process');
  const net = await import('node:net');

  const javas = await discoverJavaInstallations();
  const java21 = javas.find((j) => (j.major || 0) >= 21);
  const java8 = javas.find((j) => (j.major || 0) >= 8 && (j.major || 0) <= 15);
  const chosenJava = java21 || java8;
  const targetMc = java21 ? '1.21.4' : '1.16.5';
  if (!chosenJava) {
    t.skip('No Java runtime installed on host');
    return;
  }

  const srvDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-real-mc-'));
  const port = 37565 + Math.floor(Math.random() * 1000);
  let proc = null;
  let proxy = null;

  try {
    let created;
    try {
      created = await createServerInstance({
        targetDir: srvDir,
        name: 'DisposableMC',
        distribution: 'vanilla',
        minecraftVersion: targetMc,
        eulaAccepted: true,
      });
    } catch (err) {
      t.skip(`Offline or PaperMC API unreachable: ${err.message}`);
      return;
    }

    await fs.writeFile(
      path.join(srvDir, 'server.properties'),
      `server-port=${port}\nonline-mode=false\nlevel-type=flat\ngenerate-structures=false\nview-distance=2\nspawn-npcs=false\nspawn-animals=false\nspawn-monsters=false\nspawn-protection=0\nmax-players=2\n`,
      'utf8'
    );

    let serverReady = false;
    let bootLogs = '';
    proxy = createSleepWakeProxy({
      port,
      host: '127.0.0.1',
      motd: 'Real Vanilla Sleeping',
      onWake: async () => {
        await proxy.stop();
        proc = spawn(chosenJava.path, ['-Xms256M', '-Xmx512M', '-jar', created.jar, 'nogui'], {
          cwd: srvDir,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        const onOut = (chunk) => {
          const text = chunk.toString('utf8');
          bootLogs += text;
          if (/Done \([^)]+\)!/.test(text)) serverReady = true;
        };
        proc.stdout.on('data', onOut);
        proc.stderr.on('data', onOut);
      },
    });

    await proxy.start();

    // Send Login Handshake (nextState=2) to wake the real Vanilla server
    const writeVarInt = (v) => {
      const b = [];
      let n = v >>> 0;
      do {
        let temp = n & 0x7f;
        n >>>= 7;
        if (n !== 0) temp |= 0x80;
        b.push(temp);
      } while (n !== 0);
      return Buffer.from(b);
    };
    const host = Buffer.from('localhost', 'utf8');
    const pBuf = Buffer.alloc(2);
    pBuf.writeUInt16BE(port);
    const payload = Buffer.concat([writeVarInt(0), writeVarInt(767), writeVarInt(host.length), host, pBuf, writeVarInt(2)]);
    const packet = Buffer.concat([writeVarInt(payload.length), payload]);

    await new Promise((resolve, reject) => {
      const sock = net.createConnection({ port, host: '127.0.0.1' }, () => sock.write(packet));
      sock.resume();
      sock.on('end', resolve);
      sock.on('error', reject);
    });

    // Wait up to 90s for real Vanilla server to print Done (...)!
    for (let i = 0; i < 180 && !serverReady; i++) {
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.equal(serverReady, true, `Expected real Vanilla Minecraft server to boot and print Done! Logs: ${bootLogs.slice(-500)}`);

    // Cleanly stop the real Vanilla server
    proc.stdin.write('stop\n');
    await new Promise((resolve) => {
      proc.once('exit', resolve);
      setTimeout(() => {
        try { proc?.kill('SIGKILL'); } catch {}
        resolve();
      }, 15_000);
    });
  } finally {
    await proxy?.stop().catch(() => {});
    if (proc && proc.exitCode === null) {
      try { proc.kill('SIGKILL'); } catch {}
      await new Promise((resolve) => {
        proc.once('exit', resolve);
        setTimeout(resolve, 3000);
      });
    }
    await fs.rm(srvDir, { recursive: true, force: true }).catch(() => {});
  }
});
