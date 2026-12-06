import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { diagnoseFile, redact, stripControlChars } from '../src/doctor.js';
import { analyzeFile, findSimpleProperty, searchModrinth, updateProperty, validatePropertyValue } from '../src/core.js';
import { compatibleVersions, versionByHash } from '../src/modrinth.js';
import { readModJar } from '../src/archive.js';
import { aiAdvice } from '../src/ai.js';
import { inspectServer } from '../src/inspect.js';
import { resolveJava, verifyJavaExecutable } from '../src/environment.js';

function makeStoredZip(entries) {
  const parts = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const body = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(body.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }
  const cdStart = offset;
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(cdStart, 16);
  return Buffer.concat([...parts, ...centrals, end]);
}

test('doctor missing-dependency rule resists pathological ReDoS lines', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-redos-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'redos.log');
  const evilLine = 'requires version ' + 'a '.repeat(4000) + 'without matching end\n';
  await fs.writeFile(log, evilLine + 'OutOfMemoryError\n');
  const start = performance.now();
  const report = await diagnoseFile(log);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 500, `Expected linear scan under 500ms, got ${elapsed}ms`);
  assert.equal(report.findings[0].code, 'memory');
});

test('redact strips ANSI escapes, bidi overrides, IPv6, URL credentials, quoted secrets, and Basic auth without corrupting HH:MM:SS timestamps', () => {
  const dirty = '[20:56:32 INFO]: Done (1.234s)! \x1b[31mError\x1b[0m \u202espoof https://admin:superpass@host.local:8443/cb password="my secret value" Authorization: Basic dXNlcjpwYXNz 2001:db8::1 [fe80::1]:25565 ::ffff:192.0.2.1';
  const clean = redact(dirty);
  assert.ok(clean.startsWith('[20:56:32 INFO]: Done (1.234s)!'), `Timestamp must remain intact, got: ${clean}`);
  for (const leak of ['\x1b', '\u202e', 'superpass', 'my secret value', 'dXNlcjpwYXNz', '2001:db8::1', 'fe80::1', '192.0.2.1']) {
    assert.ok(!clean.includes(leak), `Should not expose ${leak}`);
  }
  assert.equal(stripControlChars('\x1b[32mok\x1b[0m\u202d'), 'ok');
});

test('Modrinth client blocks redirects and caps oversized JSON responses', async () => {
  const redirectFetcher = async (_url, opts) => {
    assert.equal(opts.redirect, 'error');
    throw TypeError('redirect blocked');
  };
  await assert.rejects(searchModrinth('spark', redirectFetcher), /redirect/);
  await assert.rejects(compatibleVersions('spark', 'fabric', '1.21.4', redirectFetcher), /redirect/);
  await assert.rejects(versionByHash('a'.repeat(128), redirectFetcher), /redirect/);

  const hugeBody = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(3 * 1024 * 1024));
      controller.close();
    },
  });
  await assert.rejects(
    searchModrinth('spark', async () => new Response(hugeBody, { status: 200 })),
    /size limit/
  );
});

test('findSimpleProperty escapes regex metacharacters and aiAdvice ignores prototype language keys', async () => {
  const prop = findSimpleProperty('a+b=1\na[x]=2\n', 'a[x]');
  assert.equal(prop?.value, '2');

  let systemPrompt = '';
  const fakeFetch = async (url, opts) => {
    if (String(url).endsWith('/show')) {
      return Response.json({ model_info: { 'general.architecture': 'llama' } });
    }
    const payload = JSON.parse(opts.body);
    systemPrompt = payload.messages[0].content;
    return Response.json({ message: { content: 'Check logs.' } });
  };
  await aiAdvice({ enabled: true, model: 'qwen2.5:3b', prompt: 'help', language: 'constructor' }, fakeFetch);
  assert.match(systemPrompt, /in English\./);
});

test('validatePropertyValue rejects out-of-range and invalid typed values while updateProperty rejects >4096 chars', async (t) => {
  assert.throws(() => validatePropertyValue('pvp', 'maybe'), /boolean/);
  assert.throws(() => validatePropertyValue('difficulty', 'nightmare'), /choice/);
  assert.throws(() => validatePropertyValue('server-port', '70000'), /range/);
  assert.throws(() => validatePropertyValue('view-distance', 'abc'), /integer/);
  assert.doesNotThrow(() => validatePropertyValue('view-distance', '10'));

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-proplen-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'server.properties');
  await fs.writeFile(file, 'motd=hi\n');
  await assert.rejects(updateProperty(file, 'motd', 'x'.repeat(5000)), /Invalid property/);
});

test('archive reader handles malformed null nested jar entries cleanly', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-arch-null-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const jar = path.join(dir, 'bad-nested.jar');
  const buf = makeStoredZip([
    ['fabric.mod.json', JSON.stringify({ id: 'okmod', version: '1.0.0', jars: [null, { file: 'META-INF/jars/nope.txt' }] })],
  ]);
  await fs.writeFile(jar, buf);
  const res = await readModJar(jar);
  assert.equal(res.length, 1);
  assert.equal(res[0].id, 'okmod');
});

test('desktop HTTP session enforces Host, Origin, CSP, timing-safe auth, and rejects analyzeFile on missing/special paths', async (t) => {
  const proc = spawn(process.execPath, ['src/desktop.js'], { cwd: process.cwd() });
  t.after(() => proc.kill());

  let output = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('desktop startup timeout')), 5000);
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

  const indexRes = await fetch(url.origin + '/');
  const csp = indexRes.headers.get('content-security-policy') || '';
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /form-action 'none'/);

  // Wrong token rejected
  const wrongTokenRes = await fetch(url.origin + '/api', {
    method: 'POST',
    headers: { origin: url.origin, 'x-vh-token': '0'.repeat(48), 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'status' }),
  });
  assert.equal(wrongTokenRes.status, 403);

  // Valid x-vh-token accepted
  const okRes = await fetch(url.origin + '/api', {
    method: 'POST',
    headers: { origin: url.origin, 'x-vh-token': url.hash.slice(1), 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'status' }),
  });
  assert.equal(okRes.status, 200);

  // Multi-byte ?launch= token returns 403 cleanly (not 400 RangeError)
  const badLaunchRes = await fetch(url.origin + '/?launch=' + encodeURIComponent('ü'.repeat(32)), { redirect: 'manual' });
  assert.equal(badLaunchRes.status, 403);

  // Mismatched Host header rejected cleanly
  const http = await import('node:http');
  const hostStatus = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: Number(url.port), path: '/', method: 'GET', headers: { Host: 'evil.local' } },
      (res) => { res.resume(); resolve(res.statusCode); }
    );
    req.on('error', reject);
    req.end();
  });
  assert.equal(hostStatus, 403);

  await assert.rejects(analyzeFile(path.join(os.tmpdir(), 'does-not-exist-vh.log')));
});

test('redact resists ReDoS on repeated !\\ and &\\\\ payloads and handles escaped quotes and trailing backslash at EOL', () => {
  const dqEvil = 'token="' + '!\\'.repeat(4500);
  const sqEvil1 = "password='" + '&\\'.repeat(4500);
  const sqEvil2 = "secret='" + '&\\\\'.repeat(4500);

  const start = performance.now();
  const dqOut = redact(dqEvil);
  const sqOut1 = redact(sqEvil1);
  const sqOut2 = redact(sqEvil2);
  const elapsed = performance.now() - start;

  assert.ok(elapsed < 250, `Expected linear redaction under 250ms, got ${elapsed}ms`);
  assert.equal(dqOut, 'token=[REDACTED]');
  assert.equal(sqOut1, 'password=[REDACTED]');
  assert.equal(sqOut2, 'secret=[REDACTED]');

  // Valid escaped quotes inside quoted secrets must remain redacted without eating trailing fields
  assert.equal(redact('password="abc\\"def" keep=1'), 'password=[REDACTED] keep=1');
  assert.equal(redact("secret='foo\\'bar' next=2"), "secret=[REDACTED] next=2");

  // Lone trailing backslash at EOL / EOF must terminate cleanly
  assert.equal(redact('token="abc\\'), 'token=[REDACTED]');
  assert.equal(redact("token='abc\\"), 'token=[REDACTED]');
  assert.equal(redact('token="abc\\\nkeep=1'), 'token=[REDACTED]\nkeep=1');
  assert.equal(redact("token='abc\\\r\nkeep=2"), "token=[REDACTED]\r\nkeep=2");
});

test('desktop POST /api rejects non-plain-object payloads and invalid action/data with HTTP 400', async (t) => {
  const proc = spawn(process.execPath, ['src/desktop.js'], { cwd: process.cwd() });
  t.after(() => proc.kill());

  let output = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('desktop startup timeout')), 10000);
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

  const headers = {
    origin: url.origin,
    'x-vh-token': url.hash.slice(1),
    'content-type': 'application/json',
  };

  const invalidBodies = [
    'null',
    '"status"',
    '42',
    '["status"]',
    JSON.stringify({ action: 123, data: {} }),
    JSON.stringify({ action: 'status', data: 'str' }),
    JSON.stringify({ action: 'status', data: ['a'] }),
    JSON.stringify({ action: 'status', data: null }),
  ];

  for (const body of invalidBodies) {
    const res = await fetch(url.origin + '/api', { method: 'POST', headers, body });
    assert.equal(res.status, 400, `Expected HTTP 400 for payload ${body}, got ${res.status}`);
  }
});

test('modrinth compatibleVersions rejects non-string arguments before issuing network requests', async () => {
  let called = 0;
  const neverCalledFetcher = async () => {
    called++;
    throw Error('Fetcher must not be called');
  };

  const badCases = [
    [undefined, 'fabric', '1.21.4'],
    ['spark', undefined, '1.21.4'],
    ['spark', 'fabric', undefined],
    [null, 'fabric', '1.21.4'],
    ['spark', null, '1.21.4'],
    ['spark', 'fabric', null],
    [123, 'fabric', '1.21.4'],
    ['spark', 123, '1.21.4'],
    ['spark', 'fabric', 123],
    [{ toString: () => 'spark' }, 'fabric', '1.21.4'],
    ['spark', { toString: () => 'fabric' }, '1.21.4'],
    ['spark', 'fabric', { toString: () => '1.21.4' }],
  ];

  for (const [project, loader, mc] of badCases) {
    await assert.rejects(
      compatibleVersions(project, loader, mc, neverCalledFetcher),
      /Invalid project, loader or Minecraft version/
    );
  }
  assert.equal(called, 0);
});

test('inspectServer rejects a symlinked or junctioned server root directory', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-inspect-root-sym-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const realRoot = path.join(dir, 'real-server');
  const linkRoot = path.join(dir, 'link-server');
  await fs.mkdir(realRoot);

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    await fs.symlink(realRoot, linkRoot, linkType);
  } catch (e) {
    if (['EPERM', 'EACCES'].includes(e.code)) {
      t.skip('No symlink privilege');
      return;
    }
    throw e;
  }

  await assert.rejects(inspectServer(linkRoot), /Symlinks are not supported/i);
});

test('resolveJava and verifyJavaExecutable ignore or reject direct .cmd/.bat shims without executing or throwing', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-java-direct-shim-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  await fs.mkdir(bin);

  const marker = path.join(dir, 'executed.txt');
  const scriptBody = process.platform === 'win32'
    ? `@echo off\r\necho pwned > "${marker}"\r\n`
    : `#!/bin/sh\ntouch "${marker}"\n`;

  const cmdShim = path.join(bin, 'java.cmd');
  const batShim = path.join(bin, 'java.bat');
  await fs.writeFile(cmdShim, scriptBody, 'utf8');
  await fs.writeFile(batShim, scriptBody, 'utf8');
  if (process.platform !== 'win32') {
    await fs.chmod(cmdShim, 0o755);
    await fs.chmod(batShim, 0o755);
  }

  const resolved = await resolveJava({ JAVA_HOME: dir, PATH: bin });
  assert.equal(resolved, null);
  await assert.rejects(verifyJavaExecutable(cmdShim));
  await assert.rejects(verifyJavaExecutable(batShim));
  await assert.rejects(fs.access(marker));
});

test('resolveJava rejects symlinked .cmd/.bat shims before executing them without throwing', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-java-sym-shim-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  await fs.mkdir(bin);

  const marker = path.join(dir, 'executed.txt');
  const scriptBody = process.platform === 'win32'
    ? `@echo off\r\necho pwned > "${marker}"\r\n`
    : `#!/bin/sh\ntouch "${marker}"\n`;

  const cmdTarget = path.join(dir, 'shim.cmd');
  const batTarget = path.join(dir, 'shim.bat');
  await fs.writeFile(cmdTarget, scriptBody, 'utf8');
  await fs.writeFile(batTarget, scriptBody, 'utf8');
  if (process.platform !== 'win32') {
    await fs.chmod(cmdTarget, 0o755);
    await fs.chmod(batTarget, 0o755);
  }

  const exeName = process.platform === 'win32' ? 'java.exe' : 'java';
  const candidate = path.join(bin, exeName);
  try {
    await fs.symlink(cmdTarget, candidate, 'file');
  } catch (e) {
    if (['EPERM', 'EACCES'].includes(e.code)) {
      t.skip('No symlink privilege');
      return;
    }
    throw e;
  }

  assert.equal(await resolveJava({ JAVA_HOME: dir, PATH: '' }), null);
  await assert.rejects(fs.access(marker));

  await fs.unlink(candidate);
  await fs.symlink(batTarget, candidate, 'file');
  assert.equal(await resolveJava({ JAVA_HOME: dir, PATH: '' }), null);
  await assert.rejects(fs.access(marker));
});
