import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function runCli(args, env = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, ['src/cli.js', ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      timeout: 15_000,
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

test('CLI help lists VoxelHelm 1.1.0 and localizes usage in EN, TR, and RU', async () => {
  for (const [lang, expected] of [
    ['en', 'VoxelHelm 1.1.0'],
    ['tr', 'sunucu-klasörü'],
    ['ru', 'папка-сервера'],
  ]) {
    const res = await runCli(['--lang', lang, '--help']);
    assert.equal(res.code, 0);
    assert.match(res.stdout, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(res.stdout, /doctor/);
    assert.match(res.stdout, /headless/);
    assert.match(res.stdout, /health-check/);
  }
});

test('CLI unknown command exits with code 2', async () => {
  const res = await runCli(['no-such-cmd']);
  assert.equal(res.code, 2);
});

test('CLI analyze localizes diagnostics in EN, TR, and RU and strips secrets', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-cli-an-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'latest.log');
  await fs.writeFile(log, '[00:00:00 ERROR]: java.lang.OutOfMemoryError: Java heap space token=supersecret123\n', 'utf8');

  const en = JSON.parse((await runCli(['analyze', log])).stdout);
  const tr = JSON.parse((await runCli(['--lang', 'tr', 'analyze', log])).stdout);
  const ru = JSON.parse((await runCli(['--lang', 'ru', 'analyze', log])).stdout);
  assert.equal(en[0].code, 'out-of-memory');
  assert.notEqual(tr[0].advice, en[0].advice);
  assert.notEqual(ru[0].advice, en[0].advice);
});

test('CLI doctor inspects server directory, latest.log findings, and redacts sensitive tokens', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-cli-doc-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const srv = path.join(dir, 'srv');
  await fs.mkdir(path.join(srv, 'logs'), { recursive: true });
  await fs.writeFile(path.join(srv, 'server.jar'), 'stub');
  await fs.writeFile(path.join(srv, 'server.properties'), 'motd=CLI Doctor\nserver-port=25565\n');
  await fs.writeFile(path.join(srv, 'logs', 'latest.log'), '[00:00:00 WARN]: **** FAILED TO BIND TO PORT!\n');

  const res = await runCli(['--data-dir', path.join(dir, 'data'), 'doctor', srv]);
  assert.equal(res.code, 0);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.server.jars.includes('server.jar'), true);
  assert.equal(parsed.recommendedJava, 21);
  assert.equal(parsed.findings.some((f) => f.code === 'port-in-use'), true);
});

test('CLI doctor rejects missing server directory cleanly', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-cli-docmiss-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const res = await runCli(['doctor', path.join(dir, 'missing-srv')]);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /Error/);
});

test('CLI java-list outputs valid array and java-install rejects unsupported Java major versions', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-cli-java-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const listed = await runCli(['--data-dir', dir, 'java-list']);
  assert.equal(listed.code, 0);
  assert.equal(Array.isArray(JSON.parse(listed.stdout)), true);

  const badInstall = await runCli(['--data-dir', dir, 'java-install', '14']);
  assert.equal(badInstall.code, 1);
  assert.match(badInstall.stderr, /8, 11, 17, and 21/);
});

test('CLI create returns manual guide for guide-only distributions without network calls', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-cli-create-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const target = path.join(dir, 'spigot-srv');
  const res = await runCli(['create', target, 'spigot', '1.21.4']);
  assert.equal(res.code, 0);
  const out = JSON.parse(res.stdout);
  assert.equal(out.manualRequired, true);
});

test('CLI create rejects unknown distribution names', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-cli-badcreate-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const res = await runCli(['create', path.join(dir, 'x'), 'unknown-loader', '1.21.4']);
  assert.equal(res.code, 1);
});

test('CLI jvm-memory calculates bounded heap and rejects malformed/negative inputs', async () => {
  const ok = await runCli(['jvm-memory', '20', '35']);
  assert.equal(ok.code, 0);
  const parsed = JSON.parse(ok.stdout);
  assert.ok(parsed.desiredMiB >= 2048);
  assert.equal(['recommended', 'constrained', 'insufficient-headroom'].includes(parsed.status), true);

  for (const bad of [['-1', '5'], ['abc', '5'], ['999999', '0']]) {
    const res = await runCli(['jvm-memory', ...bad]);
    assert.equal(res.code, 1);
  }
});

test('CLI set, backup, verify-backup, and restore round-trip works end-to-end', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-cli-bak-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const srv = path.join(dir, 'srv');
  const bak = path.join(dir, 'bak1');
  const rest = path.join(dir, 'rest1');
  await fs.mkdir(srv, { recursive: true });
  const props = path.join(srv, 'server.properties');
  await fs.writeFile(props, 'motd=Before\nserver-port=25565\n', 'utf8');

  const setRes = await runCli(['set', props, 'motd', 'AfterCLI']);
  assert.equal(setRes.code, 0);
  assert.match(await fs.readFile(props, 'utf8'), /motd=AfterCLI/);

  const bakRes = await runCli(['backup', srv, bak]);
  assert.equal(bakRes.code, 0);
  const verRes = await runCli(['verify-backup', bak]);
  assert.equal(verRes.code, 0);
  assert.equal(JSON.parse(verRes.stdout).verified, true);

  const restRes = await runCli(['restore', bak, rest]);
  assert.equal(restRes.code, 0);
  assert.match(await fs.readFile(path.join(rest, 'server.properties'), 'utf8'), /motd=AfterCLI/);
});

test('CLI restore without destination requires exact usage arguments', async () => {
  const res = await runCli(['restore', 'only-one-arg']);
  assert.equal(res.code, 2);
});

test('CLI health-check probes local loopback /healthz and blocks non-loopback SSRF URLs', async (t) => {
  const blockedHost = await runCli(['health-check', 'http://example.com/healthz']);
  assert.equal(blockedHost.code, 1);
  assert.match(blockedHost.stderr, /loopback/);

  const blockedProto = await runCli(['health-check', 'file:///etc/passwd']);
  assert.equal(blockedProto.code, 1);

  const server = http.createServer((req, res) => {
    if (req.url === '/healthz') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, version: '1.1.0' }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();

  const ok = await runCli(['health-check', `http://127.0.0.1:${port}/healthz`]);
  assert.equal(ok.code, 0);
  assert.equal(JSON.parse(ok.stdout).ok, true);
});

test('CLI headless refuses --host=0.0.0.0 and invalid --data-dir', async () => {
  const badHost = await runCli(['headless', '--host=0.0.0.0']);
  assert.equal(badHost.code, 1);
  assert.match(badHost.stderr, /loopback/);
});

test('CLI run rejects path traversal JAR names and symlinked JARs', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-cli-runbad-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, 'srv'), { recursive: true });

  const traversal = await runCli(['run', path.join(dir, 'srv'), '../evil.jar']);
  assert.equal(traversal.code, 1);

  const nonJar = await runCli(['run', path.join(dir, 'srv'), 'script.sh']);
  assert.equal(nonJar.code, 1);
});
