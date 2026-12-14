import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { X509Certificate } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { backup, BACKUP_MANIFEST_FILE, updateProperty } from '../src/core.js';
import { propertyTransactions } from '../src/transactions.js';
import { inspectServer } from '../src/inspect.js';

const execFileAsync = promisify(execFile);

async function makeTempDir(t, prefix = 'vh-life-') {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function runCli(args, env = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, ['src/cli.js', ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      timeout: 15000,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout || '',
      stderr: err.stderr || '',
    };
  }
}

async function buildMockJavaHome(rootDir) {
  const javaHome = path.join(rootDir, 'mock-jdk');
  const binDir = path.join(javaHome, 'bin');
  await fs.mkdir(binDir, { recursive: true });

  if (process.platform === 'win32') {
    const csc = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe'
    );
    const csPath = path.join(rootDir, 'MockJava.cs');
    const exePath = path.join(binDir, 'java.exe');
    const source = `using System;
using System.IO;
class MockJava {
  static int Main(string[] args) {
    foreach (string a in args) {
      if (a == "-version") {
        Console.Error.WriteLine("openjdk version \\"21.0.1\\" 2023-10-17");
        return 0;
      }
      if (a == "-XshowSettings:properties") {
        Console.Error.WriteLine("    java.home = " + Path.GetDirectoryName(Path.GetDirectoryName(typeof(MockJava).Assembly.Location)));
      }
    }
    string modeFile = Path.Combine(Directory.GetCurrentDirectory(), "mock-mode.txt");
    string mode = File.Exists(modeFile) ? File.ReadAllText(modeFile).Trim() : "run-stop";
    if (mode == "eula") {
      Console.WriteLine("[00:00:00 INFO]: You need to agree to the EULA in order to run the server. Go to eula.txt for more info.");
      return 0;
    }
    if (mode == "port-in-use") {
      Console.WriteLine("[00:00:00 WARN]: **** FAILED TO BIND TO PORT!");
      return 0;
    }
    if (mode == "corrupt-jar") {
      Console.Error.WriteLine("Error: Invalid or corrupt jarfile server.jar");
      return 1;
    }
    Console.WriteLine("[00:00:00 INFO]: Done (0.100s)! For help, type \\"help\\"");
    Console.Out.Flush();
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      if (line.Trim() == "spark tps") {
        Console.WriteLine("[00:00:00 INFO]: [spark] TPS from last 5s, 10s, 1m, 5m, 15m:");
        Console.WriteLine("[00:00:00 INFO]: [spark] 20, 20, 19, 20, 20");
        Console.WriteLine("[00:00:00 INFO]: [spark] Tick durations (min/med/95%ile/max ms) from last 10s, 1m:");
        Console.WriteLine("[00:00:00 INFO]: [spark] 1/10/40/80; 1/10/40/80");
        Console.Out.Flush();
        continue;
      }
      if (mode != "hang-stop" && line.Trim() == "stop") {
        Console.WriteLine("[00:00:01 INFO]: Stopping server");
        Console.Out.Flush();
        return 0;
      }
    }
    return 0;
  }
}
`;
    await fs.writeFile(csPath, source, 'utf8');
    await execFileAsync(csc, ['/nologo', `/out:${exePath}`, csPath], { timeout: 60000, windowsHide: true });
    return { javaHome, javaBin: exePath };
  }

  const binPath = path.join(binDir, 'java');
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const args = process.argv.slice(2);
if (args.includes('-version')) {
  if (args.includes('-XshowSettings:properties')) {
    console.error('    java.home = ' + path.dirname(path.dirname(__filename)));
  }
  console.error('openjdk version "21.0.1" 2023-10-17');
  process.exit(0);
}
const modeFile = path.join(process.cwd(), 'mock-mode.txt');
const mode = fs.existsSync(modeFile) ? fs.readFileSync(modeFile, 'utf8').trim() : 'run-stop';
if (mode === 'eula') {
  console.log('[00:00:00 INFO]: You need to agree to the EULA in order to run the server. Go to eula.txt for more info.');
  process.exit(0);
}
if (mode === 'port-in-use') {
  console.log('[00:00:00 WARN]: **** FAILED TO BIND TO PORT!');
  process.exit(0);
}
if (mode === 'corrupt-jar') {
  console.error('Error: Invalid or corrupt jarfile server.jar');
  process.exit(1);
}
console.log('[00:00:00 INFO]: Done (0.100s)! For help, type "help"');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (line.trim() === 'spark tps') {
    console.log('[00:00:00 INFO]: [spark] TPS from last 5s, 10s, 1m, 5m, 15m:');
    console.log('[00:00:00 INFO]: [spark] 20, 20, 19, 20, 20');
    console.log('[00:00:00 INFO]: [spark] Tick durations (min/med/95%ile/max ms) from last 10s, 1m:');
    console.log('[00:00:00 INFO]: [spark] 1/10/40/80; 1/10/40/80');
    return;
  }
  if (mode !== 'hang-stop' && line.trim() === 'stop') {
    console.log('[00:00:01 INFO]: Stopping server');
    process.exit(0);
  }
});
`;
  await fs.writeFile(binPath, script, { mode: 0o755 });
  return { javaHome, javaBin: binPath };
}

async function startDesktop(t, env = {}) {
  const proc = spawn(process.execPath, ['src/desktop.js'], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
  });
  t.after(() => {
    try {
      proc.kill();
    } catch {}
  });

  let output = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('desktop startup timeout: ' + output)), 8000);
    proc.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/#\w+/);
      if (match) {
        clearTimeout(timer);
        resolve(new URL(match[0]));
      }
    });
    proc.stderr.on('data', (chunk) => {
      output += chunk;
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(Error('desktop exited early with code ' + code + ': ' + output));
    });
  });

  const call = async (action, data = {}) => {
    const r = await fetch(url.origin + '/api', {
      method: 'POST',
      headers: {
        origin: url.origin,
        'x-vh-token': url.hash.slice(1),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ action, data }),
    });
    return { status: r.status, body: await r.json() };
  };

  const getOutput = () => output;
  return { proc, url, call, getOutput };
}

async function pollStatus(call, predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = (await call('status')).body.result;
    if (predicate(last)) return last;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw Error('Timed out polling status; last=' + JSON.stringify(last));
}

test('CLI set rejects server-port=99999 while preserving unknown custom keys, and analyze detects EULA', async (t) => {
  const dir = await makeTempDir(t, 'vh-cli-prop-');
  const props = path.join(dir, 'server.properties');
  const original = 'server-port=25565\ncustom.mod.flag=alpha\nmotd=Hello\n';
  await fs.writeFile(props, original, 'utf8');

  const invalid = await runCli(['set', props, 'server-port', '99999']);
  assert.notEqual(invalid.code, 0);
  assert.match(invalid.stderr, /supported range/i);
  assert.equal(await fs.readFile(props, 'utf8'), original);
  assert.deepEqual(await fs.readdir(dir), ['server.properties']);

  const customOk = await runCli(['set', props, 'custom.mod.flag', 'beta']);
  assert.equal(customOk.code, 0);
  const parsed = JSON.parse(customOk.stdout);
  assert.ok(parsed.backup);
  assert.match(await fs.readFile(props, 'utf8'), /custom\.mod\.flag=beta/);

  const logFile = path.join(dir, 'latest.log');
  await fs.writeFile(logFile, '[12:00:00 INFO]: You need to agree to the EULA in order to run the server.\n');
  const analyzed = await runCli(['analyze', logFile]);
  assert.equal(analyzed.code, 0);
  const findings = JSON.parse(analyzed.stdout);
  assert.equal(findings[0].code, 'eula');
});

test('CLI verify-backup, backup warnings JSON, restore legacy gate, and run JAR lstat check', async (t) => {
  const dir = await makeTempDir(t, 'vh-cli-bak-');
  const server = path.join(dir, 'server');
  await fs.mkdir(path.join(server, 'world'), { recursive: true });
  await fs.writeFile(path.join(server, 'server.properties'), 'server-port=25565\n');
  await fs.writeFile(path.join(server, 'world', 'level.dat'), 'world-bytes');
  await fs.writeFile(path.join(server, 'world', 'session.lock'), Buffer.from([0, 0, 0, 1]));

  const snap = path.join(dir, 'snap-1');
  const bakRes = await runCli(['backup', server, snap]);
  assert.equal(bakRes.code, 0);
  const bakJson = JSON.parse(bakRes.stdout);
  assert.equal(bakJson.backup, await fs.realpath(snap));
  assert.equal(bakJson.warnings.length, 1);
  assert.equal(bakJson.warnings[0].code, 'live-server-warning');

  const verRes = await runCli(['verify-backup', snap]);
  assert.equal(verRes.code, 0);
  const verJson = JSON.parse(verRes.stdout);
  assert.equal(verJson.verified, true);
  assert.equal(verJson.legacy, false);

  // Legacy manifestless backup
  const legacy = path.join(dir, 'legacy');
  await fs.mkdir(path.join(legacy, 'world'), { recursive: true });
  await fs.writeFile(path.join(legacy, 'world', 'level.dat'), 'old-data');

  const verLegacy = await runCli(['verify-backup', legacy]);
  assert.equal(verLegacy.code, 0);
  const verLegacyJson = JSON.parse(verLegacy.stdout);
  assert.equal(verLegacyJson.verified, false);
  assert.equal(verLegacyJson.legacy, true);

  const rejectedTarget = path.join(dir, 'restored-rejected');
  const restoreBlocked = await runCli(['restore', legacy, rejectedTarget]);
  assert.notEqual(restoreBlocked.code, 0);
  assert.match(restoreBlocked.stderr, /Unverified legacy backup/i);
  await assert.rejects(fs.lstat(rejectedTarget), { code: 'ENOENT' });

  const allowedTarget = path.join(dir, 'restored-allowed');
  const restoreOk = await runCli(['restore', legacy, allowedTarget, '--allow-unverified']);
  assert.equal(restoreOk.code, 0);
  const restoreJson = JSON.parse(restoreOk.stdout);
  assert.equal(restoreJson.restored, await fs.realpath(allowedTarget));
  assert.equal(restoreJson.warnings[0].code, 'legacy-unverified-backup');
  assert.equal(await fs.readFile(path.join(allowedTarget, 'world', 'level.dat'), 'utf8'), 'old-data');

  // CLI run rejects missing JAR and directory masquerading as .jar before spawn
  const runMissing = await runCli(['run', server, 'missing.jar']);
  assert.notEqual(runMissing.code, 0);
  await fs.mkdir(path.join(server, 'dir.jar'));
  const runDir = await runCli(['run', server, 'dir.jar']);
  assert.notEqual(runDir.code, 0);
  assert.match(runDir.stderr, /regular file/i);
});

test('desktop HTTP API exposes properties-schema, validates property edits, and wires backup-verify/list/restore gates', async (t) => {
  const dir = await makeTempDir(t, 'vh-api-props-');
  const server = path.join(dir, 'server');
  const backupsRoot = path.join(dir, 'backups');
  await fs.mkdir(path.join(server, 'world'), { recursive: true });
  await fs.mkdir(backupsRoot);
  await fs.writeFile(path.join(server, 'server.properties'), 'server-port=25565\ncustom.key=one\n');
  await fs.writeFile(path.join(server, 'world', 'level.dat'), 'data');

  const { call } = await startDesktop(t, { USERPROFILE: dir, HOME: dir });

  const schemaRes = await call('properties-schema');
  assert.equal(schemaRes.status, 200);
  assert.ok(Array.isArray(schemaRes.body.result.booleanKeys));
  assert.ok(schemaRes.body.result.booleanKeys.includes('pvp'));
  assert.deepEqual(schemaRes.body.result.intRanges['server-port'], [1, 65535]);
  assert.deepEqual(schemaRes.body.result.intRanges['max-chained-neighbor-updates'], [-1, 10000000]);

  assert.equal((await call('select', { path: server })).status, 200);

  const readRes = await call('properties-read');
  assert.equal(readRes.status, 200);
  assert.equal(readRes.body.result.exists, true);
  assert.ok(Array.isArray(readRes.body.result.schema.booleanKeys));

  const badPort = await call('property', { key: 'server-port', value: '99999' });
  assert.equal(badPort.status, 400);
  assert.match(badPort.body.error, /range/);

  const customOk = await call('property', { key: 'custom.key', value: 'two' });
  assert.equal(customOk.status, 200);
  assert.match(await fs.readFile(path.join(server, 'server.properties'), 'utf8'), /custom\.key=two/);

  // Backup via API with session.lock warning
  await fs.writeFile(path.join(server, 'world', 'session.lock'), Buffer.from([1]));
  const snapA = path.join(backupsRoot, 'snap-a');
  const bakApi = await call('backup', { destination: snapA });
  assert.equal(bakApi.status, 200);
  assert.equal(bakApi.body.result.warnings.length, 1);

  const legacyDir = path.join(backupsRoot, 'legacy-snap');
  await fs.mkdir(path.join(legacyDir, 'world'), { recursive: true });
  await fs.writeFile(path.join(legacyDir, 'world', 'level.dat'), 'legacy-data');
  await fs.mkdir(path.join(backupsRoot, '.vh-staging-ignore'));

  // Corrupt manifest backup should be excluded from backup-list
  const corruptDir = path.join(backupsRoot, 'corrupt-snap');
  await backup(server, corruptDir);
  await fs.writeFile(path.join(corruptDir, BACKUP_MANIFEST_FILE), '{corrupt');

  const verifyOk = await call('backup-verify', { source: snapA });
  assert.equal(verifyOk.status, 200);
  assert.equal(verifyOk.body.result.verified, true);

  const verifyLegacy = await call('backup-verify', { source: legacyDir });
  assert.equal(verifyLegacy.status, 200);
  assert.equal(verifyLegacy.body.result.verified, false);
  assert.equal(verifyLegacy.body.result.legacy, true);

  const listRes = await call('backup-list', { path: backupsRoot });
  assert.equal(listRes.status, 200);
  assert.deepEqual(
    listRes.body.result.map((b) => ({ name: b.name, verified: b.verified, legacy: b.legacy })),
    [
      { name: 'legacy-snap', verified: false, legacy: true },
      { name: 'snap-a', verified: true, legacy: false },
    ]
  );

  // Restore legacy blocked without allowUnverified, succeeds with allowUnverified: true
  const blockedDest = path.join(dir, 'api-restored-blocked');
  const resBlocked = await call('restore', { source: legacyDir, destination: blockedDest });
  assert.equal(resBlocked.status, 400);
  assert.match(resBlocked.body.error, /Unverified legacy backup/);

  const allowedDest = path.join(dir, 'api-restored-allowed');
  const resAllowed = await call('restore', { source: legacyDir, destination: allowedDest, allowUnverified: true });
  assert.equal(resAllowed.status, 200);
  assert.equal(resAllowed.body.result.warnings[0].code, 'legacy-unverified-backup');
});

test('desktop lifecycle: bad JAVA_HOME, corrupt/dir JAR, duplicate start, busy port, EULA untouched, and shutdown', async (t) => {
  const dir = await makeTempDir(t, 'vh-life-guards-');
  const { javaHome } = await buildMockJavaHome(dir);
  const serverDir = path.join(dir, 'server');
  await fs.mkdir(serverDir);
  await fs.writeFile(path.join(serverDir, 'server.jar'), 'mock-jar');
  await fs.mkdir(path.join(serverDir, 'dir.jar'));

  // 1. Bad JAVA_HOME: select succeeds, start rejects with bad-java
  {
    const badEnv = { USERPROFILE: dir, HOME: dir, JAVA_HOME: path.join(dir, 'broken-jdk') };
    const { call } = await startDesktop(t, badEnv);
    assert.equal((await call('select', { path: serverDir })).status, 200);
    const badJavaStart = await call('start', { jar: 'server.jar' });
    assert.equal(badJavaStart.status, 400);
    assert.match(badJavaStart.body.error, /Configured JAVA_HOME/);
    const st = (await call('status')).body.result;
    assert.equal(st.lastFailureCode, 'bad-java');
  }

  // 2. Main lifecycle desktop with valid mock JAVA_HOME
  const homeDir = path.join(dir, 'home-valid');
  await fs.mkdir(homeDir);
  const { call, getOutput } = await startDesktop(t, { USERPROFILE: homeDir, HOME: homeDir, JAVA_HOME: javaHome });
  assert.equal((await call('select', { path: serverDir })).status, 200);

  // Non-regular JAR (directory) & missing JAR
  const dirJar = await call('start', { jar: 'dir.jar' });
  assert.equal(dirJar.status, 400);
  assert.match(dirJar.body.error, /regular file/);
  assert.equal((await call('status')).body.result.lastFailureCode, 'corrupt-jar');

  const missingJar = await call('start', { jar: 'nope.jar' });
  assert.equal(missingJar.status, 400);
  assert.equal((await call('status')).body.result.lastFailureCode, 'corrupt-jar');

  // Symlink JAR test when privilege exists
  const symJarPath = path.join(serverDir, 'sym.jar');
  let symlinkCreated = false;
  try {
    await fs.symlink(path.join(serverDir, 'server.jar'), symJarPath, 'file');
    symlinkCreated = true;
  } catch (err) {
    if (!['EPERM', 'EACCES'].includes(err.code)) throw err;
  }
  if (symlinkCreated) {
    try {
      const symRes = await call('start', { jar: 'sym.jar' });
      assert.equal(symRes.status, 400);
      assert.match(symRes.body.error, /regular file/);
    } finally {
      await fs.unlink(symJarPath);
    }
  }

  // 3. EULA untouched + eula-not-accepted + stopped + suppress Unexpected server exit
  const eulaPath = path.join(serverDir, 'eula.txt');
  await fs.writeFile(eulaPath, 'eula=false\n', 'utf8');
  await fs.writeFile(path.join(serverDir, 'mock-mode.txt'), 'eula', 'utf8');
  assert.equal((await call('start', { jar: 'server.jar' })).status, 200);
  const eulaStatus = await pollStatus(call, (s) => !s.running);
  assert.equal(eulaStatus.serverState, 'stopped');
  assert.equal(eulaStatus.lastFailureCode, 'eula-not-accepted');
  assert.equal(await fs.readFile(eulaPath, 'utf8'), 'eula=false\n');
  const eulaLogs = eulaStatus.lines.join('\n');
  assert.doesNotMatch(eulaLogs, /Unexpected server exit/);
  assert.match(eulaLogs, /Accept eula\.txt manually/);

  // 4a. Busy TCP port probe ({ exclusive: true }) before spawn
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen({ port: 0, host: '127.0.0.1', exclusive: true }, resolve));
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const busyPort = blocker.address().port;
  await fs.writeFile(
    path.join(serverDir, 'server.properties'),
    `server-port=${busyPort}\nserver-ip=127.0.0.1\n`,
    'utf8'
  );
  await fs.writeFile(path.join(serverDir, 'mock-mode.txt'), 'run-stop', 'utf8');
  const portBlocked = await call('start', { jar: 'server.jar' });
  assert.equal(portBlocked.status, 400);
  assert.match(portBlocked.body.error, /already in use/);
  assert.equal((await call('status')).body.result.lastFailureCode, 'port-in-use');

  // Lock file must not remain after aborted start
  const lockPath = path.join(
    homeDir,
    '.voxelhelm',
    'locks',
    createHash('sha256').update(await fs.realpath(serverDir)).digest('hex') + '.lock'
  );
  await assert.rejects(fs.lstat(lockPath), { code: 'ENOENT' });

  // 4b. FAILED TO BIND TO PORT with code === 0 overrides exit state to crashed + port-in-use
  await new Promise((resolve) => blocker.close(resolve));
  await fs.writeFile(path.join(serverDir, 'mock-mode.txt'), 'port-in-use', 'utf8');
  assert.equal((await call('start', { jar: 'server.jar' })).status, 200);
  const bindFailStatus = await pollStatus(call, (s) => !s.running);
  assert.equal(bindFailStatus.serverState, 'crashed');
  assert.equal(bindFailStatus.health.status, 'critical');
  assert.equal(bindFailStatus.lastFailureCode, 'port-in-use');
  assert.doesNotMatch(bindFailStatus.lines.join('\n'), /Unexpected server exit/);

  // 5. Duplicate start rejection while running + normal restart + advisory session.lock warning
  await fs.mkdir(path.join(serverDir, 'world'), { recursive: true });
  await fs.writeFile(path.join(serverDir, 'world', 'session.lock'), Buffer.from([0, 0, 0, 1]));
  await fs.writeFile(path.join(serverDir, 'mock-mode.txt'), 'run-stop', 'utf8');
  const startWithSession = await call('start', { jar: 'server.jar' });
  assert.equal(startWithSession.status, 200);
  assert.equal(startWithSession.body.result.warnings.length, 1);
  assert.equal(startWithSession.body.result.warnings[0].code, 'live-server-warning');
  assert.match(startWithSession.body.result.warnings[0].message, /cannot be universally detected/);
  const runningStatus = await pollStatus(call, (s) => s.running && s.serverState === 'running');
  assert.equal(runningStatus.health.status, 'unknown');
  assert.equal((await call('spark-measure')).status, 200);
  await pollStatus(call, s => s.tickMetrics?.status === 'ready' && Number.isFinite(s.tickMetrics.p95Mspt1m));
  assert.equal((await call('tuning-preview')).body.result.reason, 'tuningNoPressure');
  const beforeBenchmark = await call('benchmark-capture', { label: 'baseline' });
  const afterBenchmark = await call('benchmark-capture', { label: 'after' });
  assert.equal(beforeBenchmark.body.result.tps1m, 19);
  assert.equal((await call('benchmark-list')).body.result.length, 2);
  const sameSample = await call('benchmark-compare', { baselineId: beforeBenchmark.body.result.id, afterId: afterBenchmark.body.result.id });
  assert.equal(sameSample.body.code, 'SAMPLE_ORDER');

  const dupStart = await call('start', { jar: 'server.jar' });
  assert.equal(dupStart.status, 400);
  assert.match(dupStart.body.error, /already running/);

  const autoDir = path.join(dir, 'automatic-backups');
  await fs.mkdir(autoDir);
  const automatic = await call('automation-rule-create', { confirmed: true, action: 'backup.create', params: { destination: autoDir, managedOnly: true }, trigger: { type: 'event', event: 'server.stopped' } });
  assert.equal(automatic.status, 200);
  const restartOk = await call('restart', { jar: 'server.jar' });
  assert.equal(restartOk.status, 200);
  await pollStatus(call, (s) => s.running && s.serverState === 'running');
  assert.deepEqual(await fs.readdir(autoDir), []);

  assert.equal((await call('stop')).status, 200);
  const stoppedStatus = await pollStatus(call, (s) => !s.running);
  assert.equal(stoppedStatus.serverState, 'stopped');
  assert.equal(stoppedStatus.health.status, 'stopped');
  let autoEvent;
  let lastEvents = [];
  const autoDeadline = Date.now() + 20000;
  do {
    const result = await call('automation-list');
    lastEvents = result.body.result.events || [];
    autoEvent = lastEvents.find(event => event.type === 'backup.created');
    if (autoEvent) break;
    await new Promise(resolve => setTimeout(resolve, 30));
  } while (Date.now() < autoDeadline);
  assert.ok(autoEvent, `clean stop should trigger the configured backup (events=${JSON.stringify(lastEvents)}, output=${JSON.stringify(getOutput().slice(-1500))})`);
  assert.equal((await call('backup-verify', { source: autoEvent.path })).body.result.verified, true);
  assert.equal((await call('automation-rule-remove', { ruleId: automatic.body.result.id, confirmed: true })).status, 200);

  const lockDeadline = Date.now() + 2000;
  while (true) {
    try {
      await fs.lstat(lockPath);
      if (Date.now() >= lockDeadline) {
        assert.fail('lock file still present after server stopped');
      }
      await new Promise((r) => setTimeout(r, 25));
    } catch (err) {
      assert.equal(err.code, 'ENOENT');
      break;
    }
  }
});

test('desktop lifecycle: restart/stop 60s timeout recovery, force stop, folder lock contention & stale-PID eviction', async (t) => {
  const dir = await makeTempDir(t, 'vh-life-lock-');
  const { javaHome } = await buildMockJavaHome(dir);
  const serverDir = path.join(dir, 'server');
  const sharedHome = path.join(dir, 'home');
  await fs.mkdir(serverDir);
  await fs.mkdir(sharedHome);
  await fs.writeFile(path.join(serverDir, 'server.jar'), 'mock-jar');
  await fs.writeFile(path.join(serverDir, 'mock-mode.txt'), 'hang-stop', 'utf8');

  const commonEnv = {
    USERPROFILE: sharedHome,
    HOME: sharedHome,
    JAVA_HOME: javaHome,
    VOXELHELM_STOP_TIMEOUT_MS: '300',
  };

  const deskA = await startDesktop(t, commonEnv);
  const deskB = await startDesktop(t, commonEnv);

  assert.equal((await deskA.call('select', { path: serverDir })).status, 200);
  assert.equal((await deskB.call('select', { path: serverDir })).status, 200);

  // Stale-PID lock eviction: write a lock with a dead PID before starting on A
  const lockDir = path.join(sharedHome, '.voxelhelm', 'locks');
  await fs.mkdir(lockDir, { recursive: true });
  const lockPath = path.join(
    lockDir,
    createHash('sha256').update(await fs.realpath(serverDir)).digest('hex') + '.lock'
  );
  await fs.writeFile(
    lockPath,
    JSON.stringify({ pid: 99999999, startedAt: '2020-01-01T00:00:00.000Z' }),
    'utf8'
  );

  // Desk A evicts stale lock and starts hung server
  assert.equal((await deskA.call('start', { jar: 'server.jar' })).status, 200);
  await pollStatus(deskA.call, (s) => s.running && s.serverState === 'running');

  // Desk B is blocked by live per-folder lock held by Desk A
  const lockedStart = await deskB.call('start', { jar: 'server.jar' });
  assert.equal(lockedStart.status, 400);
  assert.match(lockedStart.body.error, /already locked/);
  assert.equal((await deskB.call('status')).body.result.lastFailureCode, 'folder-locked');

  // Restart timeout recovery: must reject AND restore serverState to 'running' (not wedged in 'stopping')
  const restartTimeout = await deskA.call('restart', { jar: 'server.jar' });
  assert.equal(restartTimeout.status, 400);
  assert.match(restartTimeout.body.error, /60 seconds/);
  const afterRestartTimeout = (await deskA.call('status')).body.result;
  assert.equal(afterRestartTimeout.running, true);
  assert.equal(afterRestartTimeout.serverState, 'running');

  // Normal stop timeout recovery: recovers from 'stopping' back to 'running' after timer fires
  assert.equal((await deskA.call('stop')).status, 200);
  const afterStopTimeout = await pollStatus(
    deskA.call,
    (s) => s.serverState === 'running' && s.lines.some((l) => l.includes('stop timed out')),
    4000
  );
  assert.equal(afterStopTimeout.running, true);

  // Force stop terminates hung process and releases folder lock
  const forced = await deskA.call('stop', { force: true });
  assert.equal(forced.status, 200);
  assert.equal(forced.body.result.forced, true);
  const afterForce = await pollStatus(deskA.call, (s) => !s.running);
  assert.equal(afterForce.serverState, 'stopped');
  await assert.rejects(fs.lstat(lockPath), { code: 'ENOENT' });
});

test('hasRunningServer and shutdownManagedServer clean up running child and folder lock', async (t) => {
  const dir = await makeTempDir(t, 'vh-life-shutdown-');
  const { javaHome } = await buildMockJavaHome(dir);
  const serverDir = path.join(dir, 'server');
  const homeDir = path.join(dir, 'home');
  await fs.mkdir(serverDir);
  await fs.mkdir(homeDir);
  await fs.writeFile(path.join(serverDir, 'server.jar'), 'mock-jar');
  await fs.writeFile(path.join(serverDir, 'mock-mode.txt'), 'hang-stop', 'utf8');

  const desktopUrl = pathToFileURL(path.join(process.cwd(), 'src', 'desktop.js')).href;
  const runnerScript = `
    import assert from 'node:assert/strict';
    import { createHash } from 'node:crypto';
    import { promises as fs } from 'node:fs';
    import path from 'node:path';
    import { server, token, hasRunningServer, shutdownManagedServer } from ${JSON.stringify(desktopUrl)};

    if (!server.listening) await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    const call = async (action, data = {}) => {
      const r = await fetch('http://127.0.0.1:' + port + '/api', {
        method: 'POST',
        headers: {
          origin: 'http://127.0.0.1:' + port,
          'x-vh-token': token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action, data }),
      });
      return { status: r.status, body: await r.json() };
    };

    const serverDir = process.env.TEST_SERVER_DIR;
    const homeDir = process.env.TEST_HOME_DIR;
    assert.equal(hasRunningServer(), false);
    assert.equal((await call('select', { path: serverDir })).status, 200);
    assert.equal((await call('start', { jar: 'server.jar' })).status, 200);
    assert.equal(hasRunningServer(), true);

    const lockPath = path.join(
      homeDir,
      '.voxelhelm',
      'locks',
      createHash('sha256').update(await fs.realpath(serverDir)).digest('hex') + '.lock'
    );
    await fs.lstat(lockPath);

    await shutdownManagedServer({ timeoutMs: 250 });
    assert.equal(hasRunningServer(), false);
    await assert.rejects(fs.lstat(lockPath), { code: 'ENOENT' });
    server.close();
  `;

  const scriptFile = path.join(dir, 'verify-shutdown.mjs');
  await fs.writeFile(scriptFile, runnerScript, 'utf8');
  await execFileAsync(process.execPath, [scriptFile], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      USERPROFILE: homeDir,
      HOME: homeDir,
      JAVA_HOME: javaHome,
      TEST_SERVER_DIR: serverDir,
      TEST_HOME_DIR: homeDir,
    },
    timeout: 15000,
  });

  // Also verify electron.js retains both close guard and before-quit cleanup
  const electronSrc = await fs.readFile(path.join(process.cwd(), 'src', 'electron.js'), 'utf8');
  assert.match(electronSrc, /win\.on\('close'/);
  assert.match(electronSrc, /hasRunningServer\(\)/);
  assert.match(electronSrc, /app\.on\('before-quit'/);
  assert.match(electronSrc, /shutdownManagedServer/);
});

test('propertyTransactions.history tolerates malformed or non-transaction JSON files', async (t) => {
  const dir = await makeTempDir(t, 'vh-tx-malformed-');
  const server = path.join(dir, 'server');
  const journal = path.join(dir, 'journal');
  await fs.mkdir(server);
  const props = path.join(server, 'server.properties');
  await fs.writeFile(props, 'motd=before\n', 'utf8');

  const tx = propertyTransactions(journal, server);
  await updateProperty(props, 'motd', 'after', tx.record('motd'));

  const bucket = path.join(journal, createHash('sha256').update(server).digest('hex'));
  await fs.writeFile(path.join(bucket, 'legacy-note.json'), '{"unrelated":true}', 'utf8');
  await fs.writeFile(path.join(bucket, '00000000-0000-4000-8000-000000000000.json'), '{not-json', 'utf8');

  const items = await tx.history();
  assert.equal(items.length, 1);
  assert.equal(items[0].key, 'motd');
  assert.equal(items[0].canUndo, true);
});

test('inspectServer skips symlinked or junctioned mods and plugins directories', async (t) => {
  const dir = await makeTempDir(t, 'vh-inspect-symdir-');
  const server = path.join(dir, 'server');
  const externalMods = path.join(dir, 'external-mods');
  const externalPlugins = path.join(dir, 'external-plugins');
  await fs.mkdir(server);
  await fs.mkdir(externalMods);
  await fs.mkdir(externalPlugins);
  await fs.writeFile(path.join(externalMods, 'outside-mod.jar'), 'not-a-zip');
  await fs.writeFile(path.join(externalPlugins, 'outside-plugin.jar'), 'not-a-zip');

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    await fs.symlink(externalMods, path.join(server, 'mods'), linkType);
    await fs.symlink(externalPlugins, path.join(server, 'plugins'), linkType);
  } catch (err) {
    if (['EPERM', 'EACCES'].includes(err.code)) {
      t.skip('No symlink privilege');
      return;
    }
    throw err;
  }

  const report = await inspectServer(server);
  assert.equal(report.items.length, 0);
});

test('desktop exposes authenticated retention and verified recovery jobs', async t => {
  const root = await makeTempDir(t, 'vh-desktop-recovery-');
  const home = path.join(root, 'home'), source = path.join(root, 'server');
  const backups = path.join(root, 'backups'), recovered = path.join(root, 'recovered');
  await Promise.all([fs.mkdir(home), fs.mkdir(source), fs.mkdir(backups), fs.mkdir(recovered)]);
  await fs.writeFile(path.join(source, 'world.dat'), 'recovery data');
  await fs.mkdir(path.join(source, 'mods'));
  await fs.writeFile(path.join(source, 'mods', 'bad.jar'), 'not a JAR');
  await backup(source, path.join(backups, 'snapshot'));
  const { call, url } = await startDesktop(t, { USERPROFILE: home, HOME: home });
  assert.equal((await call('select', { path: source })).status, 200);
  assert.equal((await call('security-scan-start', { mode: 'osv' })).body.code, 'CONSENT_REQUIRED');
  const scanStart = await call('security-scan-start', { mode: 'inventory' });
  let scan;
  const scanDeadline = Date.now() + 8000;
  do {
    scan = (await call('security-scan-status', { jobId: scanStart.body.result.jobId })).body.result;
    if (scan.status !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  } while (Date.now() < scanDeadline);
  assert.equal(scan.status, 'succeeded');
  assert.equal(scan.result.files[0].status, 'unscannable');
  const memory = await call('jvm-memory-recommendation', { expectedPlayers: 10, modCount: 20 });
  assert.equal(memory.status, 200);
  assert.ok(['recommended', 'constrained', 'insufficient-headroom'].includes(memory.body.result.status));
  assert.equal((await call('jvm-memory-recommendation', { expectedPlayers: -1, modCount: 20 })).body.code, 'INVALID_ARGUMENT');
  const preview = await call('backup-retention-preview', { root: backups, policy: { keepLast: 1, daily: 0, weekly: 0, monthly: 0 } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.result.keep[0].name, 'snapshot');
  const input = { backupRoot: backups, recoveryRoot: recovered, snapshotName: 'snapshot', destinationName: 'restored' };
  assert.equal((await call('backup-recovery-start', input)).body.code, 'CONFIRMATION_REQUIRED');
  const rejected = await fetch(url.origin + '/api', { method: 'POST', headers: { origin: url.origin, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'backup-recovery-start', data: { ...input, confirmed: true } }) });
  assert.equal(rejected.status, 403);
  const started = await call('backup-recovery-start', { ...input, confirmed: true });
  assert.equal(started.status, 200);
  const id = started.body.result.jobId;
  let job;
  const deadline = Date.now() + 8000;
  do {
    job = (await call('backup-recovery-status', { jobId: id })).body.result;
    if (job.status !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  assert.equal(job.status, 'succeeded', JSON.stringify(job));
  assert.equal(await fs.readFile(path.join(recovered, 'restored', 'world.dat'), 'utf8'), 'recovery data');
  assert.equal(await fs.readFile(path.join(backups, 'snapshot', 'world.dat'), 'utf8'), 'recovery data');
  assert.equal((await call('backup-recovery-cancel', { jobId: id })).body.code, 'NOT_RUNNING');
  const repeated = await call('backup-recovery-start', { ...input, confirmed: true });
  let repeatedJob;
  do {
    repeatedJob = (await call('backup-recovery-status', { jobId: repeated.body.result.jobId })).body.result;
    if (repeatedJob.status !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  assert.equal(repeatedJob.status, 'failed');
  assert.equal(repeatedJob.errorCode, 'EEXIST');
  assert.equal(await fs.readFile(path.join(recovered, 'restored', 'world.dat'), 'utf8'), 'recovery data');
  await backup(source, path.join(backups, 'second'));
  const reviewed = (await call('backup-retention-preview', { root: backups, policy: { keepLast: 1, daily: 0, weekly: 0, monthly: 0 } })).body.result;
  assert.equal(reviewed.candidates.length, 1);
  assert.equal((await call('backup-retention-apply', { ticket: reviewed.ticket })).body.code, 'CONFIRMATION_REQUIRED');
  const applied = await call('backup-retention-apply', { ticket: reviewed.ticket, confirmed: true });
  assert.equal(applied.status, 200);
  const quarantineId = applied.body.result.quarantineId;
  assert.equal((await call('backup-retention-quarantine-list', { root: backups })).body.result[0].quarantineId, quarantineId);
  const restoredQuarantine = await call('backup-retention-quarantine-restore', { root: backups, quarantineId, confirmed: true });
  assert.equal(restoredQuarantine.status, 200);
  assert.equal(restoredQuarantine.body.result.restored.length, 1);
});

test('scoped desktop credentials enforce server permissions, expiry boundary and revocation', async t => {
  const root = await makeTempDir(t, 'vh-desktop-access-');
  const home = path.join(root, 'home'), serverA = path.join(root, 'server-a'), serverB = path.join(root, 'server-b');
  await Promise.all([fs.mkdir(home), fs.mkdir(serverA), fs.mkdir(serverB)]);
  const { call, url } = await startDesktop(t, { USERPROFILE: home, HOME: home });
  await fs.writeFile(path.join(serverA, 'server.properties'), 'motd=Before\nrcon.password=secret\n');
  assert.equal((await call('select', { path: serverA })).status, 200);
  const context = (await call('access-context')).body.result;
  assert.match(context.serverId, /^[a-f0-9]{64}$/);
  const issued = await call('access-credential-create', { label: 'reader', grants: [{ role: 'viewer', serverId: context.serverId }], ttlSeconds: 120 });
  assert.equal(issued.status, 200);
  const token = issued.body.result.token, id = issued.body.result.id;
  const delegated = async (action, data = {}, extra = {}) => {
    const response = await fetch(url.origin + '/api', { method: 'POST', headers: { origin: url.origin, 'x-vh-token': token, 'content-type': 'application/json', ...extra }, body: JSON.stringify({ action, data }) });
    return { status: response.status, body: response.status === 403 ? null : await response.json() };
  };
  assert.equal('selected' in (await delegated('access-context')).body.result, false);
  const status = await delegated('status');
  assert.equal(status.status, 200);
  assert.deepEqual((await delegated('benchmark-list')).body.result, []);
  const healthHistory = await delegated('health-history');
  assert.equal(healthHistory.status, 200);
  assert.equal(healthHistory.body.result.running, true);
  assert.equal(healthHistory.body.result.events[0].current.status, 'stopped');
  assert.equal('selected' in status.body.result, false);
  assert.equal('lines' in status.body.result, false);
  assert.equal('backupSchedule' in status.body.result, false);
  assert.equal((await delegated('stop')).body.code, 'FORBIDDEN');
  assert.equal((await delegated('start', { jar: 'server.jar' })).body.code, 'FORBIDDEN');
  assert.equal((await delegated('backup-list', { root })).body.code, 'FORBIDDEN');
  assert.equal((await delegated('security-scan-start', { mode: 'osv', allowNetwork: true })).body.code, 'FORBIDDEN');
  const delegatedScan = await delegated('security-scan-start', { mode: 'inventory' });
  assert.equal(delegatedScan.status, 200);
  const scanId = delegatedScan.body.result.jobId;
  let scan;
  for (let attempt = 0; attempt < 100; attempt++) {
    scan = (await delegated('security-scan-status', { jobId: scanId })).body.result;
    if (scan.status !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(scan.status, 'succeeded');
  assert.equal((await delegated('security-scan-cancel', { jobId: scanId })).body.code, 'FORBIDDEN');
  assert.equal((await delegated('access-credential-list', {}, { cookie: 'vh_session=' + url.hash.slice(1) })).body.code, 'FORBIDDEN');
  const invalid = await fetch(url.origin + '/api', { method: 'POST', headers: { origin: url.origin, 'x-vh-token': 'invalid', cookie: 'vh_session=' + url.hash.slice(1), 'content-type': 'application/json' }, body: JSON.stringify({ action: 'status' }) });
  assert.equal(invalid.status, 403);
  assert.equal((await call('access-credential-list')).body.result.some(item => item.id === id && !('token' in item) && !('tokenHash' in item)), true);
  const scopedAdmin = (await call('access-credential-create', { label: 'config', grants: [{ role: 'administrator', serverId: context.serverId }], ttlSeconds: 120 })).body.result;
  const backups = path.join(root, 'automation-backups');
  await fs.mkdir(backups);
  const approval = await call('automation-rule-create', { confirmed: true, action: 'backup.create', params: { destination: backups, managedOnly: true }, trigger: { type: 'event', event: 'server.stopped' } });
  assert.equal(approval.status, 200);
  const adminCall = async (action, data = {}) => {
    const response = await fetch(url.origin + '/api', { method: 'POST', headers: { origin: url.origin, 'x-vh-token': scopedAdmin.token, 'content-type': 'application/json' }, body: JSON.stringify({ action, data }) });
    return { status: response.status, body: response.status === 403 ? null : await response.json() };
  };
  const automation = await adminCall('automation-rule-create', { confirmed: true, action: 'backup.create', params: { destination: backups, managedOnly: true }, trigger: { type: 'event', event: 'server.stopped' } });
  assert.equal(automation.status, 200);
  assert.ok((await delegated('automation-list')).body.result.rules.some(rule => rule.id === automation.body.result.id));
  assert.equal((await delegated('automation-rule-remove', { ruleId: automation.body.result.id, confirmed: true })).body.code, 'FORBIDDEN');
  assert.equal((await delegated('automation-rule-resume', { ruleId: automation.body.result.id, confirmed: true })).body.code, 'FORBIDDEN');
  assert.deepEqual((await adminCall('automation-rule-resume', { ruleId: automation.body.result.id, confirmed: true })).body.result, { id: automation.body.result.id, resumed: false });
  const configResponse = await fetch(url.origin + '/api', { method: 'POST', headers: { origin: url.origin, 'x-vh-token': scopedAdmin.token, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'property', data: { key: 'motd', value: 'After' } }) });
  assert.equal(configResponse.status, 200);
  assert.match(await fs.readFile(path.join(serverA, 'server.properties'), 'utf8'), /motd=After/);
  const forbiddenRead = await fetch(url.origin + '/api', { method: 'POST', headers: { origin: url.origin, 'x-vh-token': scopedAdmin.token, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'properties-read' }) });
  assert.equal((await forbiddenRead.json()).code, 'FORBIDDEN');
  await call('access-credential-revoke', { id: scopedAdmin.id });
  assert.equal((await adminCall('automation-list')).status, 403);
  assert.equal((await call('automation-rule-remove', { ruleId: automation.body.result.id, confirmed: true })).status, 200);
  assert.equal((await call('automation-rule-remove', { ruleId: approval.body.result.id, confirmed: true })).status, 200);

  assert.equal((await call('select', { path: serverB })).status, 200);
  assert.equal((await delegated('status')).body.code, 'FORBIDDEN');
  assert.equal((await delegated('health-history')).body.code, 'FORBIDDEN');
  assert.equal((await call('select', { path: serverA })).status, 200);
  assert.equal((await call('access-credential-revoke', { id })).status, 200);
  assert.equal((await delegated('status')).status, 403);
  assert.equal((await call('status')).status, 200);
});

test('desktop automation stops a managed mock server after its ready event', async t => {
  const root = await makeTempDir(t, 'vh-auto-stop-');
  const { javaHome } = await buildMockJavaHome(root);
  const server = path.join(root, 'server'), home = path.join(root, 'home');
  await Promise.all([fs.mkdir(server), fs.mkdir(home)]);
  await fs.writeFile(path.join(server, 'server.jar'), 'mock-jar');
  await fs.writeFile(path.join(server, 'eula.txt'), 'eula=false\n');
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  await fs.writeFile(path.join(server, 'server.properties'), `server-ip=127.0.0.1\nserver-port=${port}\n`);
  const { call } = await startDesktop(t, { USERPROFILE: home, HOME: home, JAVA_HOME: javaHome });
  assert.equal((await call('select', { path: server })).status, 200);
  const rule = await call('automation-rule-create', { confirmed: true, action: 'server.stop', params: {}, trigger: { type: 'event', event: 'server.started' } });
  assert.equal(rule.status, 200);
  assert.equal((await call('start', { jar: 'server.jar' })).status, 200);
  let stopped = false, completed = false;
  const deadline = Date.now() + 8000;
  do {
    const status = (await call('status')).body.result;
    const automation = (await call('automation-list')).body.result;
    stopped = status.serverState === 'stopped';
    completed = automation.events.some(event => event.ruleId === rule.body.result.id && event.type === 'completed');
    if (stopped && completed) break;
    await new Promise(resolve => setTimeout(resolve, 30));
  } while (Date.now() < deadline);
  assert.equal(completed, true);
  assert.equal(stopped, true);
  assert.equal(await fs.readFile(path.join(server, 'eula.txt'), 'utf8'), 'eula=false\n');
});

test('desktop connects an explicitly approved pinned plugin and dispatches scoped jobs', async t => {
  const root = await makeTempDir(t, 'vh-plugin-http-'), serverDir = path.join(root, 'server'), home = path.join(root, 'home');
  await Promise.all([fs.mkdir(serverDir), fs.mkdir(home)]);
  const cert = await fs.readFile(new URL('./fixtures/plugin-test-cert.pem', import.meta.url));
  const key = await fs.readFile(new URL('./fixtures/plugin-test-key.pem', import.meta.url));
  const peers = new Set();
  const plugin = tls.createServer({ cert, key }, socket => {
    peers.add(socket); socket.on('close', () => peers.delete(socket));
    let buffer = '';
    socket.on('data', chunk => { buffer += chunk; while (buffer.includes('\n')) { const i = buffer.indexOf('\n'), frame = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1); if (frame.type === 'invoke') socket.write(JSON.stringify({ type: 'result', id: frame.id, value: { ok: true } }) + '\n'); } });
  });
  await new Promise((resolve, reject) => plugin.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(async () => { for (const socket of peers) socket.destroy(); await new Promise(resolve => plugin.close(resolve)); });
  const { call, url } = await startDesktop(t, { USERPROFILE: home, HOME: home });
  assert.equal((await call('select', { path: serverDir })).status, 200);
  const fingerprint = new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase();
  const manifest = { id: 'local-test', commands: [{ name: 'check', permission: 'server.read' }], events: [] };
  assert.equal((await call('plugin-connect', { port: plugin.address().port, fingerprint, manifest })).body.code, 'INVALID_INPUT');
  assert.equal((await call('plugin-connect', { port: plugin.address().port, fingerprint, manifest, confirmed: true })).status, 200);
  const serverId = (await call('access-context')).body.result.serverId;
  const credential = (await call('access-credential-create', { label: 'plugin-admin', grants: [{ role: 'administrator', serverId }], ttlSeconds: 120 })).body.result;
  const delegated = async (action, data = {}) => {
    const response = await fetch(url.origin + '/api', { method: 'POST', headers: { origin: url.origin, 'x-vh-token': credential.token, 'content-type': 'application/json' }, body: JSON.stringify({ action, data }) });
    return response.json();
  };
  assert.equal((await delegated('plugin-list')).result[0].pluginId, 'local-test');
  assert.equal((await delegated('plugin-disconnect', { pluginId: 'local-test' })).code, 'FORBIDDEN');
  const job = (await delegated('plugin-dispatch', { pluginId: 'local-test', kind: 'command', operation: 'check' })).result;
  let status;
  for (let i = 0; i < 100; i++) { status = (await delegated('plugin-job-status', { jobId: job.jobId })).result; if (status.status !== 'running') break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(status.status, 'succeeded');
  assert.deepEqual(status.result, { ok: true });
  assert.equal((await call('plugin-disconnect', { pluginId: 'local-test' })).status, 200);
});

test('scoped desktop lab prepares an isolated clone without executing the server', async t => {
  const jar = metadata => {
    const name = Buffer.from('fabric.mod.json'), body = Buffer.from(JSON.stringify(metadata));
    const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20,4); local.writeUInt32LE(body.length,18); local.writeUInt32LE(body.length,22); local.writeUInt16LE(name.length,26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20,4); central.writeUInt16LE(20,6); central.writeUInt32LE(body.length,20); central.writeUInt32LE(body.length,24); central.writeUInt16LE(name.length,28);
    end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1,8); end.writeUInt16LE(1,10); end.writeUInt32LE(46+name.length,12); end.writeUInt32LE(30+name.length+body.length,16);
    return Buffer.concat([local,name,body,central,name,end]);
  };
  const root = await makeTempDir(t, 'vh-lab-http-'), serverDir = path.join(root, 'server'), home = path.join(root, 'home');
  await Promise.all([fs.mkdir(serverDir), fs.mkdir(home)]);
  await fs.mkdir(path.join(serverDir, 'mods'));
  await fs.writeFile(path.join(serverDir, 'server.jar'), 'opaque server bytes');
  await fs.writeFile(path.join(serverDir, 'mods', 'main.jar'), jar({ id: 'main', version: '1.0', depends: { lib: '>=2' } }));
  const candidate = path.join(root, 'lib.jar');
  await fs.writeFile(candidate, jar({ id: 'lib', version: '2.1' }));
  const updateCandidate = path.join(root, 'main-update.jar');
  await fs.writeFile(updateCandidate, jar({ id: 'main', version: '2.0', depends: { lib: '>=2' } }));
  await fs.writeFile(path.join(serverDir, 'world.dat'), 'world stays here');
  const { call, url } = await startDesktop(t, { USERPROFILE: home, HOME: home });
  assert.equal((await call('select', { path: serverDir })).status, 200);
  const serverId = (await call('access-context')).body.result.serverId;
  const credential = (await call('access-credential-create', { label: 'lab-operator', grants: [{ role: 'operator', serverId }], ttlSeconds: 120 })).body.result;
  const delegated = async (action, data = {}) => {
    const response = await fetch(url.origin + '/api', { method: 'POST', headers: { origin: url.origin, 'x-vh-token': credential.token, 'content-type': 'application/json' }, body: JSON.stringify({ action, data }) });
    return response.json();
  };
  assert.equal((await delegated('lab-candidate-import', { confirmed: true, source: path.join(serverDir, 'server.jar'), candidateName: 'file.jar' })).code, 'FORBIDDEN');
  assert.equal((await delegated('lab-candidate-options', { projectId: 'Abc12345', minecraft: '1.20.1', allowNetwork: true })).code, 'FORBIDDEN');
  assert.equal((await call('lab-candidate-options', { projectId: 'Abc12345', minecraft: '1.20.1' })).body.code, 'CONSENT_REQUIRED');
  const started = await delegated('lab-clone-start', { confirmed: true, serverJar: 'server.jar', cloneName: 'base' });
  assert.ok(started.result?.jobId, JSON.stringify(started));
  let job;
  for (let i = 0; i < 200; i++) { const response = await delegated('lab-job-status', { jobId: started.result.jobId }); job = response.result; if (job?.status !== 'running') break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(job.status, 'succeeded', JSON.stringify(job));
  assert.deepEqual((await delegated('lab-list')).result.clones, ['base']);
  const clone = path.join(home, '.voxelhelm', 'lab', serverId, 'clones', 'base');
  assert.equal(await fs.readFile(path.join(clone, 'server.jar'), 'utf8'), 'opaque server bytes');
  await assert.rejects(fs.lstat(path.join(clone, 'world.dat')), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(path.join(clone, 'eula.txt')), { code: 'ENOENT' });
  const imported = await call('lab-candidate-import', { confirmed: true, source: candidate, candidateName: 'lib.jar' });
  assert.equal(imported.status, 200);
  let importStatus;
  for (let i = 0; i < 200; i++) { importStatus = (await call('lab-job-status', { jobId: imported.body.result.jobId })).body.result; if (importStatus.status !== 'running') break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(importStatus.status, 'succeeded', JSON.stringify(importStatus));
  const repair = await delegated('lab-repair-start', { confirmed: true, cloneName: 'base', revisionName: 'fixed', candidateName: 'lib.jar', dependency: 'lib' });
  assert.ok(repair.result?.jobId, JSON.stringify(repair));
  let repaired;
  for (let i = 0; i < 200; i++) { repaired = (await delegated('lab-job-status', { jobId: repair.result.jobId })).result; if (repaired.status !== 'running') break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(repaired.status, 'succeeded', JSON.stringify(repaired));
  assert.equal(repaired.result.findings.some(item => item.kind === 'potential-missing' && item.dependency === 'lib'), false);
  const verify = await delegated('lab-revision-verify', { confirmed: true, revisionName: 'fixed' });
  let verified;
  for (let i = 0; i < 200; i++) { verified = (await delegated('lab-job-status', { jobId: verify.result.jobId })).result; if (verified.status !== 'running') break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(verified.status, 'succeeded', JSON.stringify(verified));
  assert.equal(verified.result.revisionDigest, repaired.result.revisionDigest);
  const updateImport = await call('lab-candidate-import', { confirmed: true, source: updateCandidate, candidateName: 'main-update.jar' });
  let importedUpdate;
  for (let i = 0; i < 200; i++) { importedUpdate = (await call('lab-job-status', { jobId: updateImport.body.result.jobId })).body.result; if (importedUpdate.status !== 'running') break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(importedUpdate.status, 'succeeded', JSON.stringify(importedUpdate));
  const update = await delegated('lab-update-start', { confirmed: true, cloneName: 'base', revisionName: 'updated', targetName: 'main.jar', candidateName: 'main-update.jar' });
  let updated;
  for (let i = 0; i < 200; i++) { updated = (await delegated('lab-job-status', { jobId: update.result.jobId })).result; if (updated.status !== 'running') break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(updated.status, 'succeeded', JSON.stringify(updated));
  assert.deepEqual((await delegated('lab-list')).result.revisions, ['fixed', 'updated']);
  assert.equal(await fs.readFile(path.join(serverDir, 'world.dat'), 'utf8'), 'world stays here');
});

test('desktop container enrollment requires owner approval and scopes privileged controls', async t => {
  const root = await makeTempDir(t, 'vh-docker-http-'), serverDir = path.join(root, 'server'), home = path.join(root, 'home');
  await Promise.all([fs.mkdir(serverDir), fs.mkdir(home)]);
  const executable = path.join(root, process.platform === 'win32' ? 'docker.exe' : 'docker');
  await fs.writeFile(executable, 'controlled fixture', { mode: 0o700 });
  const { call, url } = await startDesktop(t, { USERPROFILE: home, HOME: home });
  assert.equal((await call('select', { path: serverDir })).status, 200);
  const preview = await call('docker-preview', { executable });
  assert.equal(preview.status, 200);
  const input = { executable, sha256: preview.body.result.sha256, containerId: 'a'.repeat(64) };
  assert.equal((await call('docker-enroll', input)).body.code, 'INVALID_CONFIG');
  assert.equal((await call('docker-enroll', { ...input, confirmed: true })).status, 200);
  const serverId = (await call('access-context')).body.result.serverId;
  const credential = (await call('access-credential-create', { label: 'container-operator', grants: [{ permission: 'container.manage', effect: 'allow', serverId }], ttlSeconds: 120 })).body.result;
  const delegated = async (action, data = {}) => {
    const response = await fetch(url.origin + '/api', { method: 'POST', headers: { origin: url.origin, 'x-vh-token': credential.token, 'content-type': 'application/json' }, body: JSON.stringify({ action, data }) });
    return response.json();
  };
  assert.equal((await delegated('docker-info')).result.configured, true);
  assert.equal((await delegated('docker-enroll', { ...input, confirmed: true })).code, 'FORBIDDEN');
  assert.equal((await delegated('docker-manage', { operation: 'start' })).code, 'CONFIRMATION_REQUIRED');
  assert.equal((await call('docker-remove', { confirmed: true })).status, 200);
});

test('desktop enrolls pinned SSH machine profiles with scoped access', async t => {
  const root = await makeTempDir(t, 'vh-machine-http-'), serverDir = path.join(root, 'server'), home = path.join(root, 'home');
  await Promise.all([fs.mkdir(serverDir), fs.mkdir(home)]);
  const knownHostsFile = path.join(root, 'known_hosts'), identityFile = path.join(root, 'identity');
  await fs.writeFile(knownHostsFile, 'example.invalid ssh-ed25519 test\n', { mode: 0o600 });
  await fs.writeFile(identityFile, 'PRIVATE TEST KEY', { mode: 0o600 });
  const { call, url } = await startDesktop(t, { USERPROFILE: home, HOME: home });
  assert.equal((await call('select', { path: serverDir })).status, 200);
  const data = { machineId: 'remote-one', host: 'example.invalid', user: 'minecraft', port: 22, service: 'minecraft.service', knownHostsFile, identityFile };
  const preview = await call('machine-preview', data);
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal((await call('machine-enroll', { ...data, ...preview.body.result })).body.code, 'CONFIRMATION_REQUIRED');
  assert.equal((await call('machine-enroll', { ...data, ...preview.body.result, confirmed: true })).status, 200);
  const serverId = (await call('access-context')).body.result.serverId;
  const credential = (await call('access-credential-create', { label: 'remote', grants: [{ permission: 'remote.manage', effect: 'allow', serverId }], ttlSeconds: 120 })).body.result;
  const delegated = async (action, value = {}) => {
    const response = await fetch(url.origin + '/api', { method: 'POST', headers: { origin: url.origin, 'x-vh-token': credential.token, 'content-type': 'application/json' }, body: JSON.stringify({ action, data: value }) });
    return response.json();
  };
  const machines = (await delegated('machine-list')).result;
  assert.equal(machines[0].machineId, 'remote-one');
  assert.equal('identityFile' in machines[0], false);
  assert.equal((await delegated('machine-manage', { machineId: 'remote-one', operation: 'start' })).code, 'CONFIRMATION_REQUIRED');
  assert.equal((await delegated('machine-remove', { machineId: 'remote-one', confirmed: true })).code, 'FORBIDDEN');
  assert.equal((await call('machine-remove', { machineId: 'remote-one', confirmed: true })).status, 200);
});
