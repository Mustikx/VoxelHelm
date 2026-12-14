import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { assertSafeFilename } from '../src/content-manager.js';
import { resolveSafeServerPath, writeFileText, deleteEntry, copyFileBetweenServers } from '../src/file-manager.js';
import { extractTarGzSafely, setServerResourceLimits } from '../src/java-manager.js';
import { authorizeDesktopAction, restrictDesktopResult } from '../src/desktop-access.js';
import { authorize, isValidGrant, requirePermission } from '../src/authorization.js';
import { validateRemoteServiceTarget } from '../src/remote.js';
import { redact, stripControlChars } from '../src/doctor.js';
import { validatePropertyValue } from '../src/properties.js';

function xorshift32(seed) {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

function makeTarHeader({ name, prefix = '', size = 0, type = '0', rawSize = null, linkname = '', badChecksum = false }) {
  const h = Buffer.alloc(512, 0);
  Buffer.from(name, 'utf8').copy(h, 0);
  Buffer.from('0000644', 'ascii').copy(h, 100);
  Buffer.from('0000000', 'ascii').copy(h, 108);
  Buffer.from('0000000', 'ascii').copy(h, 116);
  if (rawSize) rawSize.copy(h, 124);
  else Buffer.from(size.toString(8).padStart(11, '0'), 'ascii').copy(h, 124);
  Buffer.from('00000000000', 'ascii').copy(h, 136);
  h.fill(0x20, 148, 156);
  h[156] = type.charCodeAt(0);
  if (linkname) Buffer.from(linkname, 'utf8').copy(h, 157);
  Buffer.from('ustar', 'ascii').copy(h, 257);
  Buffer.from('00', 'ascii').copy(h, 263);
  if (prefix) Buffer.from(prefix, 'utf8').copy(h, 345);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  if (badChecksum) sum += 7;
  Buffer.from(sum.toString(8).padStart(6, '0') + '\0 ', 'ascii').copy(h, 148);
  return h;
}

function packTar(entries) {
  const chunks = [];
  for (const { header, body = Buffer.alloc(0) } of entries) {
    chunks.push(header, body);
    const pad = (512 - (body.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks));
}

// --- 1. Filename & Path Traversal Negative Matrix (45 tests) ---
const UNSAFE_FILENAMES = [
  '', '.', '..', '../evil.jar', '..\\evil.jar', 'sub/mod.jar', 'sub\\mod.jar',
  'mod\x00.jar', 'mod\x07.jar', 'mod\n.jar', 'mod\r.jar', 'mod\x1b.jar', 'mod\x7f.jar',
  'mod\u202eevil.jar', 'mod\u2066evil.jar', 'mod.jar.', 'mod.jar ', 'con', 'CON.jar',
  'prn.txt', 'aux', 'nul.jar', 'com1.jar', 'com9.log', 'lpt1', 'lpt5.dat',
  'a'.repeat(256) + '.jar', 'foo/../../bar.jar', '/etc/passwd', 'C:\\Windows\\cmd.exe',
  'D:evil.jar', 'a'.repeat(260), '\\\\server\\share\\x.jar', 'mod..jar.', ' ',
];

for (let i = 0; i < UNSAFE_FILENAMES.length; i++) {
  const sample = UNSAFE_FILENAMES[i];
  test(`security-filename-${i + 1}: rejects unsafe filename ${JSON.stringify(sample).slice(0, 40)}`, () => {
    assert.throws(() => assertSafeFilename(sample), /Unsafe content filename/);
  });
}

const UNSAFE_REL_PATHS = [
  '../secret.txt', '..\\secret.txt', 'logs/../../outside.txt', './../outside',
  'logs/CON/file.txt', 'plugins/NUL', 'mods/COM3.jar', 'config/LPT2.yml',
  'bad\x00path.txt', 'a/b/c/../../../../../../x',
];

for (let i = 0; i < UNSAFE_REL_PATHS.length; i++) {
  const rel = UNSAFE_REL_PATHS[i];
  test(`security-path-${i + 1}: resolveSafeServerPath rejects ${JSON.stringify(rel)}`, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-path-'));
    try {
      await assert.rejects(() => resolveSafeServerPath(tmp, rel), /Unsafe|escapes|Invalid/);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
}

// --- 2. Destructive File Guard Negative Tests (6 tests) ---
test('security-file-1: deleteEntry denies missing confirmation', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-del-'));
  try {
    await fs.writeFile(path.join(tmp, 'keep.txt'), 'ok');
    await assert.rejects(() => deleteEntry(tmp, 'keep.txt', { confirmed: false }), /confirmation/i);
    assert.equal(await fs.readFile(path.join(tmp, 'keep.txt'), 'utf8'), 'ok');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('security-file-2: deleteEntry denies empty/root deletion even with confirmed=true', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-delroot-'));
  try {
    await assert.rejects(() => deleteEntry(tmp, '', { confirmed: true }), /root/i);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('security-file-3: writeFileText rejects oversized payload > 2 MiB', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-size-'));
  try {
    await assert.rejects(() => writeFileText(tmp, 'huge.txt', 'A'.repeat(2 * 1024 * 1024 + 1)), /exceeds 2 MiB/i);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('security-file-4: writeFileText rejects non-string types', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-type-'));
  try {
    for (const val of [null, undefined, 123, {}, []]) {
      await assert.rejects(() => writeFileText(tmp, 'bad.txt', val), /must be a string/i);
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('security-file-5: copyFileBetweenServers refuses overwrite unless explicit flag set', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-cp-'));
  const a = path.join(tmp, 'a');
  const b = path.join(tmp, 'b');
  await fs.mkdir(a, { recursive: true });
  await fs.mkdir(b, { recursive: true });
  await fs.writeFile(path.join(a, 'x.cfg'), 'new');
  await fs.writeFile(path.join(b, 'x.cfg'), 'old');
  try {
    await assert.rejects(() => copyFileBetweenServers(a, 'x.cfg', b, 'x.cfg'), /already exists/i);
    assert.equal(await fs.readFile(path.join(b, 'x.cfg'), 'utf8'), 'old');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('security-file-6: copyFileBetweenServers enforces maxBytes size cap', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-cpmax-'));
  const a = path.join(tmp, 'a');
  const b = path.join(tmp, 'b');
  await fs.mkdir(a, { recursive: true });
  await fs.mkdir(b, { recursive: true });
  await fs.writeFile(path.join(a, 'big.bin'), Buffer.alloc(1024, 1));
  try {
    await assert.rejects(() => copyFileBetweenServers(a, 'big.bin', b, 'big.bin', { maxBytes: 512 }), /limit/i);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

// --- 3. TAR/GZIP Archive Security Negative Scenarios (35 tests) ---
const TAR_ATTACKS = [
  ['tar-slip-dotdot', () => packTar([{ header: makeTarHeader({ name: '../pwn.txt', size: 3 }), body: Buffer.from('pwn') }])],
  ['tar-slip-deep', () => packTar([{ header: makeTarHeader({ name: 'a/b/../../../pwn.txt', size: 3 }), body: Buffer.from('pwn') }])],
  ['tar-abs-unix', () => packTar([{ header: makeTarHeader({ name: '/etc/cron.d/pwn', size: 1 }), body: Buffer.from('x') }])],
  ['tar-abs-win-drive', () => packTar([{ header: makeTarHeader({ name: 'C:/Windows/pwn.dll', size: 1 }), body: Buffer.from('x') }])],
  ['tar-backslash-slip', () => packTar([{ header: makeTarHeader({ name: 'a\\..\\..\\pwn.txt', size: 1 }), body: Buffer.from('x') }])],
  ['tar-prefix-slip', () => packTar([{ header: makeTarHeader({ name: 'pwn.txt', prefix: '../../outside', size: 1 }), body: Buffer.from('x') }])],
  ['tar-symlink', () => packTar([{ header: makeTarHeader({ name: 'link', type: '2', linkname: '/etc/passwd' }) }])],
  ['tar-hardlink', () => packTar([{ header: makeTarHeader({ name: 'hlink', type: '1', linkname: '../host.txt' }) }])],
  ['tar-char-device', () => packTar([{ header: makeTarHeader({ name: 'dev', type: '3' }) }])],
  ['tar-block-device', () => packTar([{ header: makeTarHeader({ name: 'blk', type: '4' }) }])],
  ['tar-fifo-pipe', () => packTar([{ header: makeTarHeader({ name: 'fifo', type: '6' }) }])],
  ['tar-bad-checksum', () => packTar([{ header: makeTarHeader({ name: 'ok.txt', size: 2, badChecksum: true }), body: Buffer.from('hi') }])],
  ['tar-negative-octal', () => packTar([{ header: makeTarHeader({ name: 'neg.txt', rawSize: Buffer.from('-0000000001\0') }) }])],
  ['tar-non-octal-size', () => packTar([{ header: makeTarHeader({ name: 'nan.txt', rawSize: Buffer.from('ZZZZZZZZZZZ\0') }) }])],
  ['tar-duplicate-file', () => packTar([
    { header: makeTarHeader({ name: 'dup.txt', size: 1 }), body: Buffer.from('a') },
    { header: makeTarHeader({ name: 'dup.txt', size: 1 }), body: Buffer.from('b') },
  ])],
  ['tar-file-over-dir', () => packTar([
    { header: makeTarHeader({ name: 'sub/', type: '5' }) },
    { header: makeTarHeader({ name: 'sub', size: 1 }), body: Buffer.from('b') },
  ])],
  ['tar-dir-over-file', () => packTar([
    { header: makeTarHeader({ name: 'sub', size: 1 }), body: Buffer.from('a') },
    { header: makeTarHeader({ name: 'sub/', type: '5' }) },
  ])],
  ['tar-pax-traversal', () => {
    const rec = '20 path=../evil.txt\n';
    return packTar([
      { header: makeTarHeader({ name: 'pax', type: 'x', size: rec.length }), body: Buffer.from(rec) },
      { header: makeTarHeader({ name: 'safe.txt', size: 1 }), body: Buffer.from('x') },
    ]);
  }],
  ['tar-pax-malformed-len', () => {
    const rec = '0 path=abc\n';
    return packTar([{ header: makeTarHeader({ name: 'pax', type: 'x', size: rec.length }), body: Buffer.from(rec) }]);
  }],
  ['tar-pax-nonnumeric-len', () => {
    const rec = 'abc path=abc\n';
    return packTar([{ header: makeTarHeader({ name: 'pax', type: 'x', size: rec.length }), body: Buffer.from(rec) }]);
  }],
  ['tar-pax-missing-nl', () => {
    const rec = '12 path=abc';
    return packTar([{ header: makeTarHeader({ name: 'pax', type: 'x', size: rec.length }), body: Buffer.from(rec) }]);
  }],
  ['tar-pax-overflow-size', () => {
    const rec = '31 size=99999999999999999999\n';
    return packTar([
      { header: makeTarHeader({ name: 'pax', type: 'x', size: rec.length }), body: Buffer.from(rec) },
      { header: makeTarHeader({ name: 'a.txt', size: 0 }) },
    ]);
  }],
  ['tar-gnu-longname-traversal', () => {
    const longPath = Buffer.from('../../outside-long.txt\0');
    return packTar([
      { header: makeTarHeader({ name: '././@LongLink', type: 'L', size: longPath.length }), body: longPath },
      { header: makeTarHeader({ name: 'placeholder', size: 1 }), body: Buffer.from('x') },
    ]);
  }],
  ['tar-truncated-body', () => {
    const h = makeTarHeader({ name: 'trunc.bin', size: 5000 });
    return gzipSync(Buffer.concat([h, Buffer.from('short')]));
  }],
  ['tar-non-gzip-raw', () => Buffer.from('NOT A GZIP STREAM AT ALL')],
  ['tar-empty-buffer', () => Buffer.alloc(0)],
  ['tar-random-garbage', () => Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff, 0x00, 0x99])],
  ['tar-base256-huge', () => {
    const raw = Buffer.alloc(12, 0xff);
    raw[0] = 0x80;
    return packTar([{ header: makeTarHeader({ name: 'huge', rawSize: raw }) }]);
  }],
  ['tar-global-pax-bom', () => {
    const rec = '18 path=../glob\n';
    return packTar([
      { header: makeTarHeader({ name: 'pax_g', type: 'g', size: rec.length }), body: Buffer.from(rec) },
      { header: makeTarHeader({ name: 'ok.txt', size: 1 }), body: Buffer.from('1') },
    ]);
  }],
];

for (const [label, makePayload] of TAR_ATTACKS) {
  test(`security-tar: rejects adversarial payload '${label}'`, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-tar-'));
    try {
      const tgz = path.join(tmp, 'evil.tar.gz');
      const out = path.join(tmp, 'out');
      await fs.writeFile(tgz, makePayload());
      await assert.rejects(() => extractTarGzSafely(tgz, out, { maxBytes: 1024 * 1024, maxEntries: 50 }));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
}

test('security-tar-bomb: rejects gzip expansion exceeding maxBytes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-bomb-'));
  try {
    const body = Buffer.alloc(200_000, 0x41);
    const tgz = path.join(tmp, 'bomb.tar.gz');
    await fs.writeFile(tgz, packTar([{ header: makeTarHeader({ name: 'big.txt', size: body.length }), body }]));
    await assert.rejects(() => extractTarGzSafely(tgz, path.join(tmp, 'out'), { maxBytes: 10_000 }), /maximum extracted byte limit/i);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('security-tar-entry-bomb: rejects archive exceeding maxEntries', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-ecnt-'));
  try {
    const entries = Array.from({ length: 25 }, (_, idx) => ({ header: makeTarHeader({ name: `f${idx}.txt`, size: 0 }) }));
    const tgz = path.join(tmp, 'many.tar.gz');
    await fs.writeFile(tgz, packTar(entries));
    await assert.rejects(() => extractTarGzSafely(tgz, path.join(tmp, 'out'), { maxEntries: 10 }), /entry limit/i);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

// Ensure at least 4 non-empty security archive checks round-trip cleanly too when empty entries valid
for (const name of ['a/good.txt', 'b/c/ok.json', 'nested/deep/data.bin', 'README.md']) {
  test(`security-tar-safe-member: allows safe normalized member '${name}' strictly inside dest`, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-oktar-'));
    try {
      const tgz = path.join(tmp, 'safe.tar.gz');
      const out = path.join(tmp, 'out');
      await fs.writeFile(tgz, packTar([{ header: makeTarHeader({ name, size: 2 }), body: Buffer.from('ok') }]));
      await extractTarGzSafely(tgz, out);
      assert.equal(await fs.readFile(path.join(out, name), 'utf8'), 'ok');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
}

// --- 4. RBAC & Scope Isolation Negative Vectors (45 tests) ---
const SRV_ID = 'a'.repeat(64);
const OTHER_SRV = 'b'.repeat(64);
const VIEWER_PRINCIPAL = { id: 'usr-viewer', grants: [{ role: 'viewer', serverId: SRV_ID }] };
const OPERATOR_PRINCIPAL = { id: 'usr-op', grants: [{ role: 'operator', serverId: SRV_ID }] };
const DENIED_ADMIN = {
  id: 'usr-denied',
  grants: [
    { role: 'administrator', serverId: SRV_ID },
    { effect: 'deny', permission: 'server.stop', serverId: SRV_ID },
  ],
};

const VIEWER_DENIED_ACTIONS = [
  'stop', 'property', 'property-undo', 'auto-restart-configure', 'plugin-dispatch',
  'lab-isolate-start', 'lab-deploy-apply', 'docker-manage', 'machine-manage',
  'automation-rule-create', 'automation-cancel', 'security-scan-cancel', 'spark-measure',
  'start', 'backup', 'restore', 'files-write', 'files-delete', 'files-copy-between',
  'server-limits-set', 'notifications-clear', 'mod-profile-apply', 'remote-dashboard-configure',
];

for (const action of VIEWER_DENIED_ACTIONS) {
  test(`security-rbac-viewer: viewer is denied '${action}'`, () => {
    assert.throws(() => authorizeDesktopAction(VIEWER_PRINCIPAL, action, {}, '/srv/mc'), /Permission denied/);
  });
}

const LEGACY_DENIED_ALL = [
  'select', 'start', 'backup', 'restore', 'command', 'files-delete',
  'files-copy-between', 'server-limits-set', 'notifications-clear',
  'exp-settings-save', 'remote-dashboard-configure', 'access-credential-create',
];

for (const action of LEGACY_DENIED_ALL) {
  test(`security-rbac-admin-legacy: delegated operator/legacy boundary blocks unscoped '${action}'`, () => {
    assert.throws(() => authorizeDesktopAction(OPERATOR_PRINCIPAL, action, {}, '/srv/mc'), /Permission denied/);
  });
}

test('security-rbac-explicit-deny: explicit deny overrides administrator role grant', () => {
  assert.equal(authorize(DENIED_ADMIN, 'server.stop', SRV_ID), false);
  assert.throws(() => requirePermission(DENIED_ADMIN, 'server.stop', SRV_ID), /Permission denied/);
});

test('security-rbac-cross-server: server-scoped viewer cannot read another serverId', () => {
  assert.equal(authorize(VIEWER_PRINCIPAL, 'server.read', OTHER_SRV), false);
});

test('security-rbac-force-stop: operator cannot force-stop without server.configure', () => {
  assert.throws(() => authorizeDesktopAction(OPERATOR_PRINCIPAL, 'stop', { force: true }, '/srv/mc'), /Permission denied/);
});

test('security-rbac-osv-scan: viewer cannot run OSV network scan without security.manage', () => {
  assert.throws(() => authorizeDesktopAction(VIEWER_PRINCIPAL, 'security-scan-start', { mode: 'osv' }, '/srv/mc'), /Permission denied/);
});

test('security-rbac-invalid-grants: malformed grant objects are strictly rejected', () => {
  for (const g of [
    null, [], {}, { role: 'superadmin', serverId: '*' },
    { role: 'viewer', serverId: '' }, { permission: 'server.read', effect: 'grant', serverId: SRV_ID },
    { role: 'viewer', permission: 'server.stop', effect: 'allow', serverId: SRV_ID },
  ]) {
    assert.equal(isValidGrant(g), false);
  }
});

test('security-rbac-status-scrub: restrictDesktopResult strips host paths, logs, and backup metadata', () => {
  const scrubbed = restrictDesktopResult('status', {
    selected: 'C:\\secret\\path',
    running: true,
    serverState: 'running',
    lines: ['secret log'],
    backupSchedule: { destination: 'C:\\secret' },
    appMemory: 999,
    health: { status: 'healthy', reasons: [] },
  });
  assert.equal(scrubbed.selected, undefined);
  assert.equal(scrubbed.lines, undefined);
  assert.equal(scrubbed.backupSchedule, undefined);
  assert.equal(scrubbed.appMemory, undefined);
});

// --- 5. Command Injection & SSH / JVM Flag Injection Negative Vectors (40 tests) ---
const EVIL_JVM_FLAGS = [
  '-javaagent:/tmp/pwn.jar', '-agentlib:jdwp=transport=dt_socket,server=y',
  '-XX:OnOutOfMemoryError=calc.exe', '-XX:OnError=sh -c id',
  '-Djavax.net.ssl.trustStore=/tmp/evil', '-Xbootclasspath/a:/tmp/evil.jar',
  '-XX:+UseG1GC; whoami', '-XX:+UseG1GC && rm -rf /', '-XX:+UseG1GC\n-javaagent:x',
  '$(id)', '`whoami`', '-XX:+UnlockDiagnosticVMOptions', '--add-opens=java.base/java.lang=ALL-UNNAMED',
  '-XX:FlightRecorderOptions=stackdepth=10', '-Xmx999999G', '-Xms1G',
];

for (let i = 0; i < EVIL_JVM_FLAGS.length; i++) {
  const flag = EVIL_JVM_FLAGS[i];
  test(`security-jvm-${i + 1}: rejects non-allowlisted JVM flag '${flag.slice(0, 32)}'`, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-jvm-'));
    try {
      await assert.rejects(() => setServerResourceLimits(tmp, { jvmFlags: [flag] }), /allowlist/i);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
}

test('security-jvm-ranges: rejects out-of-range memoryMb and inverted bounds', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-mem-'));
  try {
    for (const bad of [
      { memoryMb: 64 }, { memoryMb: 999999 }, { memoryMb: -1 }, { memoryMb: 1024.5 },
      { minMemoryMb: 32 }, { minMemoryMb: 4096, memoryMb: 2048 }, { jvmFlags: 'not-an-array' },
      { jvmFlags: Array(25).fill('-XX:+UseG1GC') },
    ]) {
      await assert.rejects(() => setServerResourceLimits(tmp, bad));
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

const EVIL_SSH_TARGETS = [
  { label: 'missing-keys', data: { host: '127.0.0.1', user: 'mc', port: 22, service: 'mc.service' } },
  { label: 'cmd-host', data: { host: 'example.com;id', user: 'mc', port: 22, service: 'mc.service', knownHostsFile: __filenameSafe(), identityFile: __filenameSafe() } },
  { label: 'backtick-host', data: { host: '`whoami`', user: 'mc', port: 22, service: 'mc.service', knownHostsFile: __filenameSafe(), identityFile: __filenameSafe() } },
  { label: 'dash-user-opt', data: { host: '127.0.0.1', user: '-oProxyCommand=id', port: 22, service: 'mc.service', knownHostsFile: __filenameSafe(), identityFile: __filenameSafe() } },
  { label: 'bad-port-0', data: { host: '127.0.0.1', user: 'mc', port: 0, service: 'mc.service', knownHostsFile: __filenameSafe(), identityFile: __filenameSafe() } },
  { label: 'bad-port-high', data: { host: '127.0.0.1', user: 'mc', port: 70000, service: 'mc.service', knownHostsFile: __filenameSafe(), identityFile: __filenameSafe() } },
  { label: 'service-traversal', data: { host: '127.0.0.1', user: 'mc', port: 22, service: '../evil.service', knownHostsFile: __filenameSafe(), identityFile: __filenameSafe() } },
  { label: 'service-shell', data: { host: '127.0.0.1', user: 'mc', port: 22, service: 'mc;rm.service', knownHostsFile: __filenameSafe(), identityFile: __filenameSafe() } },
  { label: 'service-nosuffix', data: { host: '127.0.0.1', user: 'mc', port: 22, service: 'voxelhelm', knownHostsFile: __filenameSafe(), identityFile: __filenameSafe() } },
  { label: 'rel-keyfile', data: { host: '127.0.0.1', user: 'mc', port: 22, service: 'mc.service', knownHostsFile: 'relative/hosts', identityFile: __filenameSafe() } },
  { label: 'quote-keyfile', data: { host: '127.0.0.1', user: 'mc', port: 22, service: 'mc.service', knownHostsFile: '/tmp/a"b', identityFile: __filenameSafe() } },
  { label: 'pct-keyfile', data: { host: '127.0.0.1', user: 'mc', port: 22, service: 'mc.service', knownHostsFile: '/tmp/%HOME%', identityFile: __filenameSafe() } },
  { label: 'null-keyfile', data: { host: '127.0.0.1', user: 'mc', port: 22, service: 'mc.service', knownHostsFile: '/tmp/a\0b', identityFile: __filenameSafe() } },
  { label: 'long-host', data: { host: 'a'.repeat(254) + '.org', user: 'mc', port: 22, service: 'mc.service', knownHostsFile: __filenameSafe(), identityFile: __filenameSafe() } },
];

function __filenameSafe() {
  return path.resolve('package.json');
}

for (const item of EVIL_SSH_TARGETS) {
  test(`security-ssh-${item.label}: validateRemoteServiceTarget rejects`, async () => {
    await assert.rejects(() => validateRemoteServiceTarget(item.data));
  });
}

// --- 6. Secret Redaction, Log Control Injection, & Property Injection (35 tests) ---
const SECRET_SAMPLES = [
  ['bearer-header', 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig', 'eyJhbGciOiJIUzI1NiJ9'],
  ['basic-header', 'Authorization: Basic dXNlcjpwYXNzd29yZA==', 'dXNlcjpwYXNzd29yZA=='],
  ['url-creds-pg', 'jdbc postgres://dbadmin:Sup3rSecr3tPass@10.20.30.40:5432/mc', 'Sup3rSecr3tPass'],
  ['url-creds-https', 'https://svc:tok_abc_999@hooks.example.org/wh', 'tok_abc_999'],
  ['kv-password', 'rcon.password=mySecretRcon99!', 'mySecretRcon99!'],
  ['kv-quoted', 'api_key="cf_live_881239912abc"', 'cf_live_881239912abc'],
  ['kv-single', "refresh_token='ref_tok_00112233'", 'ref_tok_00112233'],
  ['kv-client-secret', 'client-secret: s3cr3t_oauth_key', 's3cr3t_oauth_key'],
  ['ipv4-mask', 'Player connected from 192.168.44.12:51922', '192.168.44.12'],
  ['ipv6-loopback', 'Connected [::1]:25565', '::1'],
  ['ipv6-full', 'Source 2001:0db8:85a3:0000:0000:8a2e:0370:7334 failed', '2001:0db8'],
];

for (const [label, line, secret] of SECRET_SAMPLES) {
  test(`security-redact-${label}: strips sensitive material`, () => {
    const out = redact(line);
    assert.equal(out.includes(secret), false, `Secret leaked in: ${out}`);
  });
}

const CONTROL_INJECTIONS = [
  ['ansi-csi', '\x1b[31mRED\x1b[0m'],
  ['ansi-osc-reset', '\x1b[2Jclear'],
  ['bidi-rlo', 'safe\u202eevil'],
  ['bidi-lri', 'a\u2066b\u2069c'],
  ['null-byte', 'abc\x00def'],
  ['bell-bs', 'a\x07\x08b'],
];

for (const [label, sample] of CONTROL_INJECTIONS) {
  test(`security-ctrl-${label}: stripControlChars neutralizes terminal/BiDi spoof`, () => {
    const clean = stripControlChars(sample);
    assert.equal(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(clean), false);
  });
}

const PROP_INJECTIONS = [
  ['motd', 'hello\nenable-rcon=true'],
  ['motd', 'hello\r\nserver-port=9999'],
  ['level-name', '../world'],
  ['level-name', 'world\\evil'],
  ['server-port', '0'],
  ['server-port', '65536'],
  ['server-port', '25565;id'],
  ['rcon.port', '-1'],
  ['view-distance', '1'],
  ['view-distance', '64'],
  ['difficulty', 'nightmare'],
  ['gamemode', 'godmode'],
  ['pvp', 'maybe'],
  ['online-mode', '1'],
  ['op-permission-level', '9'],
  ['spawn-protection', '-5'],
  ['max-players', '9999999'],
  ['network-compression-threshold', '-2'],
];

for (let i = 0; i < PROP_INJECTIONS.length; i++) {
  const [key, val] = PROP_INJECTIONS[i];
  test(`security-prop-${i + 1}: rejects invalid/newline property value for '${key}'`, () => {
    assert.throws(() => validatePropertyValue(key, val));
  });
}

// --- 7. Deterministic Seeded PRNG Property-Based Fuzzing (25 tests) ---
for (let runIdx = 0; runIdx < 25; runIdx++) {
  test(`security-prng-fuzz-${runIdx + 1}: property fuzzing keeps filenames, paths, and TAR confinement invariant`, async () => {
    const rng = xorshift32(0x517cc1b7 + runIdx * 97);
    const nastyAlphabet = 'abcXYZ012./\\CON..\x00\x1b\n\u202e-_ ';
    for (let iter = 0; iter < 40; iter++) {
      const len = Math.floor(rng() * 30);
      let s = '';
      for (let k = 0; k < len; k++) s += nastyAlphabet[Math.floor(rng() * nastyAlphabet.length)];
      let passed = false;
      try {
        assertSafeFilename(s);
        passed = true;
      } catch {}
      if (passed) {
        assert.equal(s.includes('/') || s.includes('\\') || s === '.' || s === '..' || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s), false);
      }
    }

    // Fuzz octal tar header rejection invariants
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), `vh-fuzz-${runIdx}-`));
    try {
      const evilName = rng() > 0.5 ? `../fuzz_${runIdx}.txt` : `dir_${runIdx}\\..\\esc.txt`;
      const payload = packTar([{ header: makeTarHeader({ name: evilName, size: 4 }), body: Buffer.from('fuzz') }]);
      const tgz = path.join(tmp, 'fuzz.tar.gz');
      const out = path.join(tmp, 'out');
      await fs.writeFile(tgz, payload);
      await assert.rejects(() => extractTarGzSafely(tgz, out));
      const escaped = await fs.lstat(path.join(tmp, `fuzz_${runIdx}.txt`)).then(() => true).catch(() => false);
      assert.equal(escaped, false);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
}
