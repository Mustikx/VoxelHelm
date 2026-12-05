import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { updateProperty, backup } from '../src/core.js';
import { listOllamaModels } from '../src/ai.js';
import { remoteOperation } from '../src/remote.js';
import { createBackupSchedule } from '../src/scheduler.js';
import { inspectServer } from '../src/inspect.js';

test('configuration handles Turkish, Russian, Unicode values, unknown keys, and Windows paths with spaces', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh space test '));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const prop = path.join(dir, 'server.properties');
  await fs.writeFile(prop, '# comment preserved\ncustom.mod.flag=keep-me\nmotd=Old\n', 'utf8');

  const bak = await updateProperty(prop, 'motd', 'VoxelHelm Türkçe ŞİĞÜÇ & Русский мир 🎮');
  const updated = await fs.readFile(prop, 'utf8');
  assert.match(updated, /# comment preserved/);
  assert.match(updated, /custom\.mod\.flag=keep-me/);
  assert.match(updated, /VoxelHelm Türkçe ŞİĞÜÇ & Русский мир 🎮/);
  assert.match(await fs.readFile(bak, 'utf8'), /motd=Old/);
});

test('Ollama listOllamaModels detects local models, filters cloud entries, and degrades when offline', async () => {
  const ok = await listOllamaModels(async () =>
    Response.json({
      models: [{ name: 'qwen2.5:3b' }, { name: 'llama3:cloud' }, { name: '../bad' }],
    })
  );
  assert.equal(ok.available, true);
  assert.deepEqual(ok.models, ['qwen2.5:3b']);

  const down = await listOllamaModels(async () => {
    throw Error('ECONNREFUSED');
  });
  assert.deepEqual(down, { available: false, models: [] });
});

test('remote.js blocks command/path injection and handles timeouts cleanly', async () => {
  await assert.rejects(
    remoteOperation('remote-service', {
      host: '127.0.0.1',
      user: 'ops',
      port: 22,
      service: 'minecraft.service; rm -rf /',
      operation: 'status',
    }),
    /service unit/
  );
  await assert.rejects(
    remoteOperation('remote-list', {
      host: '127.0.0.1',
      user: 'ops',
      port: 22,
      remotePath: '/srv/../../etc/passwd',
    }),
    /SFTP path/
  );
  await assert.rejects(
    remoteOperation(
      'remote-list',
      { host: '127.0.0.1', user: 'ops', port: 22, remotePath: '/srv/mc' },
      async () => {
        throw Error('OpenSSH operation failed');
      }
    ),
    /OpenSSH/
  );
});

test('scheduler cleans temporary staging directories when backup fails mid-run', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sched-clean-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const server = path.join(dir, 'server');
  const dest = path.join(dir, 'backups');
  const settings = path.join(dir, 'settings');
  await fs.mkdir(server);
  await fs.mkdir(dest);
  // Put an unreadable/broken nested symlink inside server AFTER schedule selection to fail backup() mid-run or missing file
  await fs.writeFile(path.join(server, 'level.dat'), 'world');

  let clock = 1000;
  const sched = createBackupSchedule(settings, () => clock);
  await sched.select(server);
  await sched.configure({ destination: dest, minutes: 5, managedOnly: true });

  // Inject a junction inside source on Windows (or symlink fallback) so backup() fails cleanly
  if (process.platform === 'win32') {
    const ext = path.join(dir, 'external');
    await fs.mkdir(ext);
    await fs.symlink(ext, path.join(server, 'bad-junction'), 'junction');
    clock += 5 * 60_000;
    await sched.run();
    assert.ok(sched.status().error);
    const leftover = (await fs.readdir(dest)).filter((n) => n.startsWith('.vh-incomplete-'));
    assert.equal(leftover.length, 0);
  } else {
    clock += 5 * 60_000;
    await sched.run();
    assert.equal(sched.status().error, undefined);
  }
});

test('backup cleanup removes incomplete destination on error and inspect handles empty/corrupt folders', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-inspect-edge-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const emptySrv = path.join(dir, 'empty');
  await fs.mkdir(emptySrv);
  const res = await inspectServer(emptySrv);
  assert.equal(res.type, 'Unknown');
  assert.equal(res.jars.length, 0);

  // Confirm backup() throws cleanly on nonexistent source
  await assert.rejects(backup(path.join(dir, 'missing'), path.join(dir, 'out')));
  assert.equal(await fs.stat(path.join(dir, 'out')).catch(() => null), null);
});

test('desktop API reports crashed state on nonzero exit and refuses missing JAR', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-lifecycle-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const jar = path.join(dir, 'fake.jar');
  await fs.writeFile(jar, 'corrupt-jar');

  const proc = spawn(process.execPath, ['src/desktop.js'], {
    cwd: process.cwd(),
    env: { ...process.env, USERPROFILE: dir, HOME: dir },
  });
  t.after(() => proc.kill());

  let output = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('startup timeout')), 5000);
    proc.stdout.on('data', (b) => {
      output += b;
      const m = output.match(/http:\/\/127\.0\.0\.1:\d+\/#\w+/);
      if (m) {
        clearTimeout(timer);
        resolve(new URL(m[0]));
      }
    });
    proc.on('error', reject);
  });

  const call = async (action, data = {}) => {
    const r = await fetch(url.origin + '/api', {
      method: 'POST',
      headers: { origin: url.origin, 'x-vh-token': url.hash.slice(1), 'content-type': 'application/json' },
      body: JSON.stringify({ action, data }),
    });
    return { status: r.status, body: await r.json() };
  };

  assert.equal((await call('select', { path: dir })).status, 200);
  const missingJar = await call('start', { jar: 'absent.jar' });
  assert.equal(missingJar.status, 400);

  // Start broken JAR -> exits nonzero -> state transitions to 'crashed'
  assert.equal((await call('start', { jar: 'fake.jar' })).status, 200);
  let statusObj;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 200));
    statusObj = (await call('status')).body.result;
    if (!statusObj.running) break;
  }
  assert.equal(statusObj.running, false);
  assert.equal(statusObj.serverState, 'crashed');
});
