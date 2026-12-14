import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { extractTarGzSafely } from '../src/java-manager.js';
import { resolveStateRoot, parseDesktopRuntimeArgs } from '../src/state-root.js';
import { openServerRegistry, normalizeGroupName, createAutoRestartPolicy } from '../src/server-registry.js';

const execFileAsync = promisify(execFile);

function makeTarHeader(name, size, { type = '0', mode = 0o644, corruptChecksum = false } = {}) {
  const h = Buffer.alloc(512, 0);
  Buffer.from(name, 'utf8').copy(h, 0);
  Buffer.from(mode.toString(8).padStart(7, '0'), 'ascii').copy(h, 100);
  Buffer.from('0000000', 'ascii').copy(h, 108);
  Buffer.from('0000000', 'ascii').copy(h, 116);
  Buffer.from(size.toString(8).padStart(11, '0'), 'ascii').copy(h, 124);
  Buffer.from('00000000000', 'ascii').copy(h, 136);
  h.fill(0x20, 148, 156);
  h[156] = type.charCodeAt(0);
  Buffer.from('ustar', 'ascii').copy(h, 257);
  Buffer.from('00', 'ascii').copy(h, 263);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  if (corruptChecksum) sum ^= 0xff;
  Buffer.from(sum.toString(8).padStart(6, '0') + '\0 ', 'ascii').copy(h, 148);
  return h;
}

function packTarRecord(name, body = Buffer.alloc(0), opts = {}) {
  const h = makeTarHeader(name, body.length, opts);
  const pad = (512 - (body.length % 512)) % 512;
  return Buffer.concat([h, body, Buffer.alloc(pad, 0)]);
}

test('TAR/GZIP hardening rejects corrupt checksum, truncated entry, PAX overflow, GNU LongName, bombs, and file collisions', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-tar-sec-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  // 1. Corrupt TAR checksum
  const badCsum = path.join(dir, 'bad-csum.tar.gz');
  await fs.writeFile(badCsum, gzipSync(Buffer.concat([packTarRecord('a.txt', Buffer.from('x'), { corruptChecksum: true }), Buffer.alloc(1024)])));
  await assert.rejects(extractTarGzSafely(badCsum, path.join(dir, 'out-csum')), /checksum/i);

  // 2. GNU LongName works safely for valid paths & rejects traversal
  const longNameOkPath = 'jdk-21/' + 'a'.repeat(110) + '.txt';
  const okLong = path.join(dir, 'long-ok.tar.gz');
  await fs.writeFile(
    okLong,
    gzipSync(
      Buffer.concat([
        packTarRecord('././@LongLink', Buffer.from(longNameOkPath + '\0', 'utf8'), { type: 'L' }),
        packTarRecord('placeholder', Buffer.from('ok', 'utf8')),
        Buffer.alloc(1024),
      ])
    )
  );
  await extractTarGzSafely(okLong, path.join(dir, 'out-long-ok'));
  assert.equal(await fs.readFile(path.join(dir, 'out-long-ok', longNameOkPath), 'utf8'), 'ok');

  const badLong = path.join(dir, 'long-bad.tar.gz');
  await fs.writeFile(
    badLong,
    gzipSync(
      Buffer.concat([
        packTarRecord('././@LongLink', Buffer.from('../' + 'b'.repeat(100) + '\0', 'utf8'), { type: 'L' }),
        packTarRecord('placeholder', Buffer.from('bad', 'utf8')),
        Buffer.alloc(1024),
      ])
    )
  );
  await assert.rejects(extractTarGzSafely(badLong, path.join(dir, 'out-long-bad')), /Unsafe archive entry/);

  // 3. File collision / case-collision overwrite rejection
  const collide = path.join(dir, 'collide.tar.gz');
  await fs.writeFile(
    collide,
    gzipSync(
      Buffer.concat([
        packTarRecord('bin/java', Buffer.from('good')),
        packTarRecord('bin/JAVA', Buffer.from('trojan')),
        Buffer.alloc(1024),
      ])
    )
  );
  await assert.rejects(extractTarGzSafely(collide, path.join(dir, 'out-collide')), /Duplicate or colliding/);

  // 4. Archive bomb (gunzip maxOutputLength) & byte limit
  const bomb = path.join(dir, 'bomb.tar.gz');
  await fs.writeFile(bomb, gzipSync(Buffer.concat([packTarRecord('big.bin', Buffer.alloc(65536, 0x41)), Buffer.alloc(1024)])));
  await assert.rejects(extractTarGzSafely(bomb, path.join(dir, 'out-bomb'), { maxBytes: 4096 }), /exceeds maximum/);

  // 5. Malformed PAX header & PAX size bound
  const badPax = path.join(dir, 'bad-pax.tar.gz');
  await fs.writeFile(badPax, gzipSync(Buffer.concat([packTarRecord('pax', Buffer.from('999 path=foo'), { type: 'x' }), Buffer.alloc(1024)])));
  await assert.rejects(extractTarGzSafely(badPax, path.join(dir, 'out-pax')), /PAX/);

  // 6. Truncated entry payload
  const truncHeader = makeTarHeader('trunc.txt', 2000);
  const trunc = path.join(dir, 'trunc.tar.gz');
  await fs.writeFile(trunc, gzipSync(Buffer.concat([truncHeader, Buffer.alloc(512, 0x41)])));
  await assert.rejects(extractTarGzSafely(trunc, path.join(dir, 'out-trunc')), /Truncated/);

  // 7. Entry count cap
  const many = path.join(dir, 'many.tar.gz');
  await fs.writeFile(
    many,
    gzipSync(Buffer.concat([packTarRecord('a.txt', Buffer.from('1')), packTarRecord('b.txt', Buffer.from('2')), Buffer.alloc(1024)]))
  );
  await assert.rejects(extractTarGzSafely(many, path.join(dir, 'out-many'), { maxEntries: 1 }), /entry limit/);
});

test('resolveStateRoot and parseDesktopRuntimeArgs support configurable dataDir, headless port, and block 0.0.0.0 bind', () => {
  const custom = resolveStateRoot({ argv: ['--data-dir', '/var/lib/voxelhelm-test'], env: {} });
  assert.equal(custom, path.resolve('/var/lib/voxelhelm-test'));

  const fromEnv = resolveStateRoot({ argv: [], env: { VOXELHELM_DATA_DIR: '/srv/vh-data' } });
  assert.equal(fromEnv, path.resolve('/srv/vh-data'));

  assert.throws(() => resolveStateRoot({ argv: ['--data-dir=bad\0path'], env: {} }), /Invalid/);

  const rt = parseDesktopRuntimeArgs({ argv: ['--headless', '--port=48721'], env: {} });
  assert.equal(rt.headless, true);
  assert.equal(rt.openBrowser, false);
  assert.equal(rt.noTokenLog, true);
  assert.equal(rt.port, 48721);
  assert.equal(rt.host, '127.0.0.1');

  assert.throws(() => parseDesktopRuntimeArgs({ argv: ['--host=0.0.0.0'], env: {} }), /loopback/);
  assert.throws(() => parseDesktopRuntimeArgs({ argv: ['--port=70000'], env: {} }), /Port must be/);
});

test('openServerRegistry persists multi-server groups, Unicode paths, selected server recovery, and crash-loop protection', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-reg-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const dataDir = path.join(dir, 'state');
  const srvA = path.join(dir, 'sunucu-şüğiç-αβ');
  const srvB = path.join(dir, 'survival-prod');
  await fs.mkdir(srvA, { recursive: true });
  await fs.mkdir(srvB, { recursive: true });

  const reg1 = await openServerRegistry(dataDir);
  await reg1.upsertServer({ path: srvB, name: 'Main Survival', group: 'production' });
  await reg1.markSelected(srvA, { name: 'Modded Test', group: 'staging', jar: 'paper.jar' });
  await reg1.configureAutoRestart({ enabled: true, maxRestarts: 2, windowMs: 120_000, cooldownMs: 500 });
  await reg1.flush();

  const reg2 = await openServerRegistry(dataDir);
  const listed = reg2.list();
  assert.equal(listed.selected, srvA);
  assert.equal(reg2.getLastStartedJar(), 'paper.jar');
  assert.deepEqual(listed.groups, ['default', 'production', 'staging']);
  assert.equal(listed.servers.length, 2);

  // Crash loop protection allows maxRestarts crashes in window, then pauses
  assert.equal(reg2.recordCrash(1000).shouldRestart, true);
  assert.equal(reg2.recordCrash(2000).shouldRestart, true);
  const third = reg2.recordCrash(3000);
  assert.equal(third.shouldRestart, false);
  assert.equal(third.reason, 'crash-loop-limit');

  assert.throws(() => normalizeGroupName('bad/group'), /1-40/);
  assert.equal(createAutoRestartPolicy({ maxRestarts: 999 }).maxRestarts, 20);
});

test('Headless desktop mode exposes /healthz, rate limits brute-force tokens (429), and recovers selected server across restart', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-headless-e2e-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const dataDir = path.join(dir, 'data');
  const srvDir = path.join(dir, 'srv-unicode-ş');
  await fs.mkdir(srvDir, { recursive: true });
  await fs.writeFile(path.join(srvDir, 'server.properties'), 'motd=Headless Test\nserver-port=25575\n', 'utf8');

  const desktopUrl = pathToFileURL(path.resolve('src/desktop.js')).href;
  const runChild = async (args) => {
    const child = spawn(process.execPath, [path.resolve('src/desktop.js'), '--headless', `--data-dir=${dataDir}`, '--print-token', ...args], {
      cwd: process.cwd(),
      env: { ...process.env, HOME: dir, USERPROFILE: dir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const url = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(Error('Headless daemon startup timeout: ' + buf)), 10_000);
      child.stdout.on('data', (c) => {
        buf += c.toString('utf8');
        const m = /(http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(Error(`Daemon exited early (${code}): ${buf}`));
      });
    });
    return { child, url, base: url.split('/#')[0], token: url.split('#')[1] };
  };

  // Start first headless daemon, select server, verify /healthz & auth rate-limit
  const d1 = await runChild([]);
  try {
    const healthRes = await fetch(`${d1.base}/healthz`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.headless, true);
    assert.equal(health.selectedServer, false);

    // CLI health-check command works against /healthz
    const { stdout: hcOut } = await execFileAsync(process.execPath, ['src/cli.js', 'health-check', `${d1.base}/healthz`], {
      cwd: process.cwd(),
      timeout: 5000,
    });
    assert.equal(JSON.parse(hcOut).ok, true);

    const call = (tok, action, data = {}) =>
      fetch(`${d1.base}/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: d1.base, 'x-vh-token': tok },
        body: JSON.stringify({ action, data }),
      });

    const sel = await call(d1.token, 'select', { path: srvDir, group: 'linux-hosts' });
    assert.equal(sel.status, 200);
    const reg = await call(d1.token, 'server-registry-list');
    assert.equal((await reg.json()).result.groups.includes('linux-hosts'), true);

    // Brute-force failed token attempts trigger 429 rate-limit
    let got429 = false;
    for (let i = 0; i < 12; i++) {
      const bad = await call('0'.repeat(48), 'status');
      if (bad.status === 429) {
        got429 = true;
        break;
      }
      assert.equal(bad.status, 403);
    }
    assert.equal(got429, true, 'Repeated bad token attempts must trigger HTTP 429');
  } finally {
    if (d1.child.exitCode === null && d1.child.signalCode === null) {
      const exited = new Promise((r) => d1.child.once('exit', r));
      d1.child.kill('SIGTERM');
      await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
      if (d1.child.exitCode === null) d1.child.kill('SIGKILL');
    }
  }

  // Restart daemon against same dataDir and verify selected server is automatically recovered
  const d2 = await runChild([]);
  try {
    const stRes = await fetch(`${d2.base}/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: d2.base, 'x-vh-token': d2.token },
      body: JSON.stringify({ action: 'status', data: {} }),
    });
    const st = await stRes.json();
    assert.equal(st.result.selected, await fs.realpath(srvDir));
    assert.ok(Array.isArray(st.result.metricsHistory));
    assert.ok(st.result.metricsHistory.length >= 1);
  } finally {
    if (d2.child.exitCode === null && d2.child.signalCode === null) {
      const exited = new Promise((r) => d2.child.once('exit', r));
      d2.child.kill('SIGTERM');
      await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
      if (d2.child.exitCode === null) d2.child.kill('SIGKILL');
    }
  }

  // Keep desktopUrl referenced cleanly
  assert.ok(desktopUrl.includes('desktop.js'));
});
