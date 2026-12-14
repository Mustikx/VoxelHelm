import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import { backup, verifyBackup, restore } from '../src/core.js';
import { acquireServerLock } from '../src/server-lock.js';
import { createEntry, writeFileText, readFileText, renameEntry, deleteEntry } from '../src/file-manager.js';

function startHeadlessDaemon(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['src/desktop.js', '--headless', '--data-dir', dataDir, '--port', '0'], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let settled = false;
    const onData = async (buf) => {
      out += String(buf);
      if (/VoxelHelm headless:\s*http:\/\/127\.0\.0\.1:\d+\//.test(out) && !settled) {
        settled = true;
        child.stdout.off('data', onData);
        try {
          const url = (await fs.readFile(path.join(dataDir, 'headless-url.txt'), 'utf8')).trim();
          const idx = url.indexOf('#');
          resolve({ child, baseUrl: url.slice(0, idx - 1), token: url.slice(idx + 1) });
        } catch (err) {
          child.kill();
          reject(err);
        }
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (d) => { out += String(d); });
    child.once('exit', (code) => {
      if (!settled) reject(Error(`Headless failed (${code}): ${out}`));
    });
  });
}

test('endurance: 100 sequential server lock acquire/release cycles leave 0 stale locks', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-end-lock-'));
  const stateRoot = path.join(root, 'state');
  const srv = path.join(root, 'server');
  await fs.mkdir(srv, { recursive: true });
  try {
    for (let i = 0; i < 100; i++) {
      const lock = await acquireServerLock(srv, stateRoot);
      await lock.release();
    }
    const lockEntries = await fs.readdir(path.join(stateRoot, 'locks'));
    assert.equal(lockEntries.length, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('endurance: 100 sequential compact backup + SHA-256 verify + restore cycles keep 100% integrity', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-end-bak-'));
  const src = path.join(root, 'src');
  await fs.mkdir(path.join(src, 'world'), { recursive: true });
  await fs.writeFile(path.join(src, 'server.properties'), 'motd=Endurance\n');
  await fs.writeFile(path.join(src, 'world', 'level.dat'), Buffer.from('NBT_PAYLOAD_001'));
  try {
    for (let i = 0; i < 100; i++) {
      await fs.writeFile(path.join(src, 'world', 'region.txt'), `cycle=${i}`);
      const bakDest = path.join(root, `bak-${i}`);
      const resDest = path.join(root, `res-${i}`);
      const backupPath = await backup(src, bakDest);
      const verified = await verifyBackup(backupPath);
      assert.equal(verified.verified, true);
      assert.equal(verified.legacy, false);
      assert.equal(verified.manifest.algorithm, 'SHA-256');
      assert.equal(verified.files, 3);
      await restore(backupPath, resDest);
      assert.equal(await fs.readFile(path.join(resDest, 'world', 'region.txt'), 'utf8'), `cycle=${i}`);
      // Clean immediately each cycle so bounded host disk budget (<15 GB free) stays untouched
      await fs.rm(bakDest, { recursive: true, force: true });
      await fs.rm(resDest, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('endurance: 1,000 sequential file-manager operations (create/write/read/rename/delete x200)', async () => {
  const srv = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-end-fs-'));
  try {
    for (let i = 0; i < 200; i++) {
      const f1 = `tmp/f-${i}.txt`;
      const f2 = `tmp/f-${i}-renamed.txt`;
      await createEntry(srv, f1, 'file');
      await writeFileText(srv, f1, `payload-${i}`);
      const r = await readFileText(srv, f1);
      assert.equal(r.content, `payload-${i}`);
      await renameEntry(srv, f1, f2);
      await deleteEntry(srv, f2, { confirmed: true });
    }
    const rem = await fs.readdir(path.join(srv, 'tmp'));
    assert.equal(rem.length, 0);
  } finally {
    await fs.rm(srv, { recursive: true, force: true });
  }
});

test('endurance: 2,000 loopback /healthz, /metrics, and /api requests keep RSS bounded and 0 errors', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-end-api-'));
  const dataDir = path.join(root, 'state');
  const srv = path.join(root, 'srv');
  await fs.mkdir(srv, { recursive: true });
  await fs.writeFile(path.join(srv, 'server.jar'), 'PK\x03\x04');
  const daemon = await startHeadlessDaemon(dataDir);
  try {
    const headers = { 'Content-Type': 'application/json', 'x-vh-token': daemon.token, Origin: daemon.baseUrl };
    const selRes = await fetch(`${daemon.baseUrl}/api`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'select', data: { path: srv } }),
    });
    assert.equal(selRes.status, 200);

    let firstRss = 0;
    let lastRss = 0;
    for (let batch = 0; batch < 100; batch++) {
      const calls = [];
      for (let j = 0; j < 20; j++) {
        const mod = j % 4;
        if (mod === 0) {
          calls.push(fetch(`${daemon.baseUrl}/healthz`).then((r) => r.status));
        } else if (mod === 1) {
          calls.push(fetch(`${daemon.baseUrl}/metrics`, { headers: { 'x-vh-token': daemon.token } }).then((r) => r.status));
        } else {
          calls.push(
            fetch(`${daemon.baseUrl}/api`, {
              method: 'POST',
              headers,
              body: JSON.stringify({ action: mod === 2 ? 'metrics-history' : 'notifications-list', data: {} }),
            }).then((r) => r.status)
          );
        }
      }
      const statuses = await Promise.all(calls);
      for (const s of statuses) assert.equal(s, 200);
      if (batch === 0 || batch === 99) {
        const st = await fetch(`${daemon.baseUrl}/api`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ action: 'status', data: {} }),
        }).then((r) => r.json());
        if (batch === 0) firstRss = st.result.appMemory;
        lastRss = st.result.appMemory;
      }
    }
    assert.ok(lastRss - firstRss < 64 * 1024 * 1024, `Unexpected RSS growth: ${(lastRss - firstRss) / 1024 / 1024} MiB`);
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
