import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import yaml from 'yaml';
import { resolveStateRoot, parseDesktopRuntimeArgs } from '../src/state-root.js';
import { openServerRegistry, normalizeGroupName, createAutoRestartPolicy } from '../src/server-registry.js';
import { recommendedJavaForMinecraft, parseJavaMajorVersion, discoverJavaInstallations } from '../src/java-manager.js';
import { listDirectory, writeFileText, readFileText, createEntry, renameEntry, deleteEntry } from '../src/file-manager.js';
import { listPlayers, mutatePlayerList } from '../src/player-manager.js';
import { listWorlds, inspectWorldRegions, deleteWorldRegion } from '../src/world-manager.js';
import { diagnoseFile, redact, stripControlChars } from '../src/doctor.js';
import { analyzeMigrationCompatibility, assertSafeFilename } from '../src/content-manager.js';
import { assessServerHealth } from '../src/health.js';
import { createSparkSampler } from '../src/spark.js';
import { createBackupSchedule } from '../src/scheduler.js';
import { remoteOperation, validateRemoteServiceTarget } from '../src/remote.js';

// --- A. State Root & CLI Runtime Arguments ---

test('state-root supports --data-dir=<path> and rejects embedded NUL bytes', () => {
  assert.equal(resolveStateRoot({ argv: ['--data-dir=/tmp/vh-a'], env: {} }), path.resolve('/tmp/vh-a'));
  assert.throws(() => resolveStateRoot({ argv: ['--data-dir=/tmp/bad\0x'], env: {} }), /Invalid/);
});

test('state-root supports space-separated --data-dir and VOXELHELM_DATA_DIR fallback', () => {
  assert.equal(resolveStateRoot({ argv: ['--data-dir', '/tmp/vh-b'], env: { VOXELHELM_DATA_DIR: '/ignored' } }), path.resolve('/tmp/vh-b'));
  assert.equal(resolveStateRoot({ argv: [], env: { VOXELHELM_DATA_DIR: '/tmp/vh-env' } }), path.resolve('/tmp/vh-env'));
});

test('parseDesktopRuntimeArgs accepts VOXELHELM_PORT, --port, and normalizes localhost host', () => {
  const rtEnv = parseDesktopRuntimeArgs({ argv: ['--headless'], env: { VOXELHELM_PORT: '49000' } });
  assert.equal(rtEnv.port, 49000);
  assert.equal(rtEnv.headless, true);
  assert.equal(rtEnv.noTokenLog, true);

  const rtLocal = parseDesktopRuntimeArgs({ argv: ['--host=localhost', '--port', '65535', '--print-token'], env: {} });
  assert.equal(rtLocal.host, '127.0.0.1');
  assert.equal(rtLocal.port, 65535);
  assert.equal(rtLocal.noTokenLog, false);
});

for (const [label, argv, rx] of [
  ['non-numeric port', ['--port=abc'], /Invalid port/],
  ['negative port', ['--port=-5'], /Invalid port/],
  ['overflow port', ['--port=65536'], /Port must be/],
  ['non-loopback IPv4', ['--host=192.168.1.5'], /loopback/],
  ['wildcard IPv6', ['--host=::'], /loopback/],
]) {
  test(`parseDesktopRuntimeArgs rejects ${label}`, () => {
    assert.throws(() => parseDesktopRuntimeArgs({ argv, env: {} }), rx);
  });
}

// --- B. Server Registry, Groups & Auto-Restart Policy ---

test('server-registry recovers cleanly from corrupt desktop-state.json', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-reg-corrupt-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'desktop-state.json'), '{not-valid-json', 'utf8');
  const reg = await openServerRegistry(dir);
  assert.equal(reg.getSelected(), null);
  assert.deepEqual(reg.list().servers, []);
});

test('server-registry enforces group boundaries and auto-restart clamping', () => {
  assert.equal(normalizeGroupName('   '), 'default');
  assert.equal(normalizeGroupName('a'.repeat(40)), 'a'.repeat(40));
  assert.throws(() => normalizeGroupName('a'.repeat(41)), /1-40/);
  assert.throws(() => normalizeGroupName('bad/group'), /1-40/);

  assert.deepEqual(createAutoRestartPolicy({ cooldownMs: 5, windowMs: 100, maxRestarts: 999 }), {
    enabled: false,
    maxRestarts: 20,
    windowMs: 60_000,
    cooldownMs: 100,
  });
});

test('server-registry removeServer clears selection and resetCrashWindow restores restart allowance', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-reg-rm-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const stateDir = path.join(dir, 'state');
  const srv = path.join(dir, 'srv');
  await fs.mkdir(srv, { recursive: true });

  const reg = await openServerRegistry(stateDir);
  await reg.markSelected(srv, { name: 'Alpha', group: 'prod' });
  await reg.configureAutoRestart({ enabled: true, maxRestarts: 1, windowMs: 60_000, cooldownMs: 100 });
  assert.equal(reg.recordCrash(1000).shouldRestart, true);
  assert.equal(reg.recordCrash(2000).shouldRestart, false);
  reg.resetCrashWindow();
  assert.equal(reg.recordCrash(3000).shouldRestart, true);

  const afterRemove = await reg.removeServer(srv);
  assert.equal(afterRemove.selected, null);
  assert.equal(afterRemove.servers.length, 0);
  await assert.rejects(reg.removeServer(srv), /not registered/i);
});

// --- C. Unicode Paths, File/Player/World Management & Java Discovery ---

test('file-manager creates, edits, lists, and renames files in deep Unicode directories', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-fm-uni-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const srv = path.join(dir, 'dünya-сервер-世界');
  await fs.mkdir(srv, { recursive: true });

  await createEntry(srv, 'config/ayarlar.txt', 'file');
  await writeFileText(srv, 'config/ayarlar.txt', 'motd=Merhaba\n');
  assert.equal((await readFileText(srv, 'config/ayarlar.txt')).content, 'motd=Merhaba\n');
  assert.equal((await listDirectory(srv, 'config')).items.some((i) => i.name === 'ayarlar.txt'), true);

  await renameEntry(srv, 'config/ayarlar.txt', 'config/yeni-ayar.txt');
  assert.equal((await readFileText(srv, 'config/yeni-ayar.txt')).content, 'motd=Merhaba\n');
});

test('file-manager blocks path traversal, >2 MiB writes, and unconfirmed deletes', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-fm-guard-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await createEntry(dir, 'note.txt', 'file');
  await assert.rejects(readFileText(dir, '../escape.txt'), /Unsafe path/);
  await assert.rejects(writeFileText(dir, 'big.txt', 'a'.repeat(2 * 1024 * 1024 + 5)), /2 MiB|too large|exceeds/i);
  await assert.rejects(deleteEntry(dir, 'note.txt', { confirmed: false }), /Confirm/i);
  await deleteEntry(dir, 'note.txt', { confirmed: true });
  assert.equal((await listDirectory(dir, '')).items.length, 0);
});

test('player-manager supports whitelist add and remove mutations cleanly', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-pm-wl-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await mutatePlayerList(dir, 'whitelist', 'add', { name: 'Mustafa', uuid: '00000000-0000-0000-0000-000000000001' });
  assert.equal((await listPlayers(dir)).players.some((p) => p.name === 'Mustafa' && p.whitelisted), true);
  await mutatePlayerList(dir, 'whitelist', 'remove', { name: 'Mustafa' });
  assert.equal((await listPlayers(dir)).players.some((p) => p.whitelisted), false);
});

test('player-manager supports ops and ban/unban mutations and rejects invalid player names/lists', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-pm-ban-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await mutatePlayerList(dir, 'ops', 'add', { name: 'AdminOne', uuid: '00000000-0000-0000-0000-000000000001', level: 4 });
  await mutatePlayerList(dir, 'banned', 'add', { name: 'Griefer', uuid: '00000000-0000-0000-0000-000000000002', reason: 'TNT' });
  const added = await listPlayers(dir);
  assert.equal(added.players.some((p) => p.name === 'AdminOne' && p.op), true);
  assert.equal(added.players.some((p) => p.name === 'Griefer' && p.banned), true);

  await mutatePlayerList(dir, 'banned', 'remove', { name: 'Griefer' });
  assert.equal((await listPlayers(dir)).players.some((p) => p.banned), false);
  await assert.rejects(mutatePlayerList(dir, 'invalidlist', 'add', { name: 'ValidUser' }), /Unsupported/);
  await assert.rejects(mutatePlayerList(dir, 'whitelist', 'add', { name: 'bad space!' }), /Invalid Minecraft/);
});

test('world-manager lists world folders, inspects region files, and enforces delete guards', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-wm-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const worldDir = path.join(dir, 'world');
  const regDir = path.join(worldDir, 'region');
  await fs.mkdir(regDir, { recursive: true });
  await fs.writeFile(path.join(dir, 'server.properties'), 'level-name=world\n');
  await fs.writeFile(path.join(worldDir, 'level.dat'), gzipSync(Buffer.from('nbt-stub')));
  await fs.writeFile(path.join(regDir, 'r.0.0.mca'), Buffer.alloc(4096));

  const worlds = await listWorlds(dir);
  assert.ok(worlds.some((w) => w.folder === 'world'));

  const regions = await inspectWorldRegions(dir, 'world', 'overworld');
  assert.equal(regions.regions.length, 1);
  await assert.rejects(deleteWorldRegion(dir, 'world', 'overworld', 'r.0.0.mca', { confirmed: false }), /confirm/i);
  await assert.rejects(deleteWorldRegion(dir, 'world', 'overworld', '../evil.mca', { confirmed: true }), /Invalid|region/i);
  await deleteWorldRegion(dir, 'world', 'overworld', 'r.0.0.mca', { confirmed: true, serverRunning: false });
  assert.equal((await inspectWorldRegions(dir, 'world', 'overworld')).regions.length, 0);
});

for (const [mc, expectedJava] of [
  ['1.12.2', 8],
  ['1.16.5', 8],
  ['1.17.1', 17],
  ['1.20.4', 17],
  ['1.20.5', 21],
  ['1.21.4', 21],
  ['', 21],
]) {
  test(`recommendedJavaForMinecraft(${JSON.stringify(mc)}) selects Java ${expectedJava}`, () => {
    assert.equal(recommendedJavaForMinecraft(mc), expectedJava);
  });
}

test('parseJavaMajorVersion handles Java 8 (1.8.0_x) and modern Java version banners', () => {
  assert.equal(parseJavaMajorVersion('java version "1.8.0_402"'), 8);
  assert.equal(parseJavaMajorVersion('openjdk version "21.0.5" 2024-10-15'), 21);
  assert.equal(parseJavaMajorVersion('java.version = 17.0.9'), 17);
  assert.equal(parseJavaMajorVersion('garbage'), null);
});

test('discoverJavaInstallations handles empty PATH and SDKMAN candidate directories without crashing', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-jd-empty-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, '.sdkman', 'candidates', 'java', '21.0.5-tem', 'bin'), { recursive: true });
  const found = await discoverJavaInstallations({ stateRoot: dir, env: { PATH: '', HOME: dir } });
  assert.equal(Array.isArray(found), true);
});

// --- D. Headless Deployment Artifacts ---

test('systemd service unit specifies hardened least-privilege isolation directives', async () => {
  const unit = await fs.readFile(path.resolve('deploy/systemd/voxelhelm.service'), 'utf8');
  for (const directive of ['User=voxelhelm', 'NoNewPrivileges=yes', 'ProtectSystem=strict', 'PrivateTmp=yes', '--headless']) {
    assert.equal(unit.includes(directive), true, `Missing systemd directive: ${directive}`);
  }
});

test('Dockerfile builds non-root headless multi-stage-safe image with HEALTHCHECK', async () => {
  const df = await fs.readFile(path.resolve('Dockerfile'), 'utf8');
  assert.match(df, /USER voxelhelm/);
  assert.match(df, /HEALTHCHECK/);
  assert.match(df, /npm ci --omit=dev --ignore-scripts/);
  assert.match(df, /"--headless"/);
});

test('docker-compose.yml binds loopback-only 127.0.0.1 and enforces no-new-privileges & resource caps', async () => {
  const compose = yaml.parse(await fs.readFile(path.resolve('docker-compose.yml'), 'utf8'));
  const svc = compose?.services?.voxelhelm;
  assert.ok(svc, 'voxelhelm service missing');
  assert.deepEqual(svc.ports, ['127.0.0.1:48721:48721']);
  assert.deepEqual(svc.security_opt, ['no-new-privileges:true']);
  assert.ok(svc.mem_limit);
  assert.ok(svc.cpus);
});

test('docs/LINUX_HEADLESS.md exists and covers systemd, Docker, data-dir, and reverse-proxy TLS', async () => {
  const guide = await fs.readFile(path.resolve('docs/LINUX_HEADLESS.md'), 'utf8');
  for (const keyword of ['systemd', 'docker-compose', 'VOXELHELM_DATA_DIR', '/healthz', 'TLS']) {
    assert.equal(guide.includes(keyword), true, `LINUX_HEADLESS.md missing ${keyword}`);
  }
});

// --- E. Doctor Redaction, Spark/Health, Migration Safety, Content & Remote Guards ---

test('stripControlChars neutralizes ANSI CSI sequences and Unicode bidirectional overrides', () => {
  assert.equal(stripControlChars('\x1b[31mRED\x1b[0m \u202eBIDI\u2066'), 'RED BIDI');
});

test('redact masks URL basic creds, IPv4, IPv6, Bearer tokens, and key=value API secrets', () => {
  const redacted = redact('https://admin:s3cr3t@10.0.0.5:8080/api Bearer tok12345 api_key=mysecret 2001:db8::1');
  for (const secret of ['s3cr3t', 'tok12345', 'mysecret', '10.0.0.5', '2001:db8::1']) {
    assert.equal(redacted.includes(secret), false, `Secret leaked: ${secret}`);
  }
});

test('diagnoseFile truncates >65 KiB lines without dropping later diagnostic findings', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-doc-long-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'huge.log');
  await fs.writeFile(log, 'X'.repeat(80_000) + '\n[00:00:01 ERROR]: OutOfMemoryError\n');
  const report = await diagnoseFile(log);
  assert.equal(report.findings.some((f) => f.code === 'memory' && f.evidence[0].line === 2), true);
  assert.equal(report.lines, 2);
});

test('analyzeMigrationCompatibility handles empty servers safely', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-mig-empty-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'server.jar'), 'stub');
  const empty = await analyzeMigrationCompatibility(dir, { targetMinecraftVersion: '1.21.4', targetLoader: 'fabric' });
  assert.equal(empty.safeToMigrate, true);
  assert.deepEqual(empty.compatible, []);
  assert.deepEqual(empty.incompatible, []);
});

test('analyzeMigrationCompatibility degrades network lookup failures to unverified without throwing', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-mig-neterr-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'server.jar'), 'stub');
  await fs.mkdir(path.join(dir, 'mods'), { recursive: true });
  await fs.writeFile(path.join(dir, 'mods', 'err.jar'), 'stub');
  await fs.writeFile(
    path.join(dir, '.voxelhelm-content.json'),
    JSON.stringify({ version: 1, items: [{ provider: 'modrinth', projectId: 'ERRMOD', title: 'ErrMod', contentType: 'mod', filename: 'err.jar', versionId: '1', versionNumber: '1.0' }] })
  );
  const netErr = await analyzeMigrationCompatibility(dir, {
    targetMinecraftVersion: '1.21.4',
    targetLoader: 'fabric',
    fetcher: async () => { throw Error('offline'); },
  });
  assert.equal(netErr.unverified.length, 1);
  assert.match(netErr.unverified[0].reason, /offline/);
});

for (const badName of ['', '../evil.jar', 'sub\\mod.jar', 'CON.jar', 'mod\0.jar', '.']) {
  test(`assertSafeFilename rejects unsafe content filename: ${JSON.stringify(badName)}`, () => {
    assert.throws(() => assertSafeFilename(badName));
  });
}

test('spark sampler parses TPS and median/95%ile MSPT from valid spark output', () => {
  const spark = createSparkSampler();
  spark.request();
  spark.consume('[00:00:00 INFO]: [spark] TPS from last 5s, 10s, 1m, 5m, 15m:');
  spark.consume('[00:00:00 INFO]: [spark] 20, 19.5, 19.8, 20, 20');
  spark.consume('[00:00:00 INFO]: [spark] Tick durations (min/med/95%ile/max ms) from last 10s, 1m:');
  spark.consume('[00:00:00 INFO]: [spark] 5/18/65/120; 4/17/60/110');
  const tick = spark.read();
  assert.equal(tick.status, 'ready');
  assert.equal(tick.tps1m, 19.8);
  assert.equal(tick.medianMspt1m, 17);
  assert.equal(tick.p95Mspt1m, 60);
});

test('assessServerHealth flags healthy running state vs crashed state accurately', () => {
  const healthy = assessServerHealth({
    state: 'running',
    started: new Date(Date.now() - 60_000).toISOString(),
    processUsage: { pid: 1234, cpu: 10, memory: 512e6 },
    tickMetrics: { status: 'ready', measuredAt: Date.now() - 1000, tps1m: 19.8, medianMspt1m: 17, p95Mspt1m: 40 },
  });
  assert.equal(healthy.status, 'healthy');

  const crashed = assessServerHealth({ state: 'crashed', started: null, processUsage: null, tickMetrics: null });
  assert.equal(crashed.status, 'critical');
});

test('scheduler enforces managedOnly confirmation and supports configure/disable lifecycle', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sched-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bakDir = path.join(dir, 'bak');
  const srvDir = path.join(dir, 'srv');
  await fs.mkdir(bakDir, { recursive: true });
  await fs.mkdir(srvDir, { recursive: true });

  const sched = createBackupSchedule(path.join(dir, 'sched'));
  await sched.select(srvDir);
  await assert.rejects(sched.configure({ destination: bakDir, minutes: 30, managedOnly: false }), /Confirm/);
  const cfg = await sched.configure({ destination: bakDir, minutes: 30, managedOnly: true });
  assert.equal(cfg.active, true);
  assert.equal(cfg.minutes, 30);
  await sched.disable();
  assert.equal(sched.status(), null);
});

for (const [label, serviceName] of [
  ['command injection in unit name', 'bad;rm -rf /.service'],
  ['missing .service suffix', 'voxelhelm'],
  ['spaces in unit name', 'my service.service'],
]) {
  test(`validateRemoteServiceTarget rejects ${label}`, async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-rem-svc-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const keyFile = path.join(dir, 'id_ed25519');
    const khFile = path.join(dir, 'known_hosts');
    await fs.writeFile(keyFile, 'k');
    await fs.writeFile(khFile, 'h');
    await assert.rejects(
      validateRemoteServiceTarget({ host: 'example.com', user: 'ubuntu', port: 22, identityFile: keyFile, knownHostsFile: khFile, service: serviceName }),
      /systemd \.service/
    );
  });
}

test('remoteOperation blocks unconfirmed restarts and SFTP path traversal', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-rem-neg2-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const keyFile = path.join(dir, 'id_ed25519');
  await fs.writeFile(keyFile, 'k');

  await assert.rejects(
    remoteOperation('remote-service', { host: 'example.com', user: 'ubuntu', port: 22, identityFile: keyFile, service: 'voxelhelm.service', operation: 'restart', confirmed: false }),
    /Confirm/
  );
  await assert.rejects(
    remoteOperation('remote-list', { host: 'example.com', user: 'ubuntu', port: 22, identityFile: keyFile, remotePath: '/opt/../../etc' }),
    /SFTP path/
  );
});
