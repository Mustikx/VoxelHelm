import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import yaml from 'yaml';
import { adoptiumPlatform, extractTarGzSafely } from '../src/java-manager.js';

function createTarRecord(name, body = Buffer.alloc(0), { type = '0', mode = 0o755 } = {}) {
  const header = Buffer.alloc(512, 0);
  const nameBuf = Buffer.from(name, 'utf8');
  assert.ok(nameBuf.length <= 100, `Test tar name too long: ${name}`);
  nameBuf.copy(header, 0);
  Buffer.from(mode.toString(8).padStart(7, '0'), 'ascii').copy(header, 100);
  Buffer.from('0000000', 'ascii').copy(header, 108);
  Buffer.from('0000000', 'ascii').copy(header, 116);
  Buffer.from(body.length.toString(8).padStart(11, '0'), 'ascii').copy(header, 124);
  Buffer.from('00000000000', 'ascii').copy(header, 136);
  header.fill(0x20, 148, 156);
  header[156] = type.charCodeAt(0);
  Buffer.from('ustar', 'ascii').copy(header, 257);
  Buffer.from('00', 'ascii').copy(header, 263);

  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  Buffer.from(sum.toString(8).padStart(6, '0') + '\0 ', 'ascii').copy(header, 148);

  const padLen = (512 - (body.length % 512)) % 512;
  return Buffer.concat([header, body, Buffer.alloc(padLen, 0)]);
}

function buildTarGz(entries) {
  const chunks = entries.map((e) => createTarRecord(e.name, Buffer.from(e.body || ''), e));
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks));
}

test('adoptiumPlatform maps Linux, Windows, and macOS x64/arm64 to Adoptium targets', () => {
  assert.deepEqual(adoptiumPlatform('linux', 'x64'), { osName: 'linux', archName: 'x64' });
  assert.deepEqual(adoptiumPlatform('linux', 'arm64'), { osName: 'linux', archName: 'aarch64' });
  assert.deepEqual(adoptiumPlatform('win32', 'x64'), { osName: 'windows', archName: 'x64' });
  assert.deepEqual(adoptiumPlatform('win32', 'arm64'), { osName: 'windows', archName: 'aarch64' });
  assert.deepEqual(adoptiumPlatform('darwin', 'arm64'), { osName: 'mac', archName: 'aarch64' });
  assert.throws(() => adoptiumPlatform('linux', 'riscv64'), /Unsupported platform/);
});

test('extractTarGzSafely extracts valid Linux/ARM64 Java tarballs and handles PAX paths', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-tgz-ok-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const paxLineBody = 'path=temurin-21/bin/java\n';
  const paxPayload = `${Buffer.byteLength(paxLineBody) + 3} ${paxLineBody}`;
  const paxRecord = createTarRecord('PaxHeaders/java', Buffer.from(paxPayload, 'utf8'), { type: 'x', mode: 0o644 });
  const binRecord = createTarRecord('placeholder', Buffer.from('#!/bin/sh\necho ok\n', 'utf8'), { type: '0', mode: 0o755 });
  const dirRecord = createTarRecord('temurin-21/', Buffer.alloc(0), { type: '5', mode: 0o755 });
  const relRecord = createTarRecord('temurin-21/release', Buffer.from('JAVA_VERSION="21.0.5"\n', 'utf8'), { type: '0', mode: 0o644 });

  const archive = path.join(dir, 'temurin-aarch64.tar.gz');
  const dest = path.join(dir, 'out');
  await fs.writeFile(archive, gzipSync(Buffer.concat([dirRecord, paxRecord, binRecord, relRecord, Buffer.alloc(1024, 0)])));

  await extractTarGzSafely(archive, dest);
  assert.equal(await fs.readFile(path.join(dest, 'temurin-21', 'bin', 'java'), 'utf8'), '#!/bin/sh\necho ok\n');
  assert.equal(await fs.readFile(path.join(dest, 'temurin-21', 'release'), 'utf8'), 'JAVA_VERSION="21.0.5"\n');
});

test('extractTarGzSafely rejects traversal, backslash escapes, absolute paths, symlinks, and hardlinks', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-tgz-bad-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const cases = [
    { label: 'dotdot traversal', entries: [{ name: '../escape.txt', body: 'bad' }] },
    { label: 'absolute path', entries: [{ name: '/tmp/escape.txt', body: 'bad' }] },
    { label: 'backslash traversal', entries: [{ name: 'sub\\..\\escape.txt', body: 'bad' }] },
    { label: 'symlink entry', entries: [{ name: 'temurin/link', type: '2', body: '' }] },
    { label: 'hardlink entry', entries: [{ name: 'temurin/hardlink', type: '1', body: '' }] },
  ];

  for (const c of cases) {
    const tgzPath = path.join(dir, `${c.label.replace(/\s+/g, '_')}.tar.gz`);
    const dest = path.join(dir, `out-${c.label.replace(/\s+/g, '_')}`);
    await fs.writeFile(tgzPath, buildTarGz(c.entries));
    await assert.rejects(extractTarGzSafely(tgzPath, dest), /Unsafe|Path traversal|Unsupported/, `Expected rejection for ${c.label}`);
  }
});

test('package.json defines Linux (x64/arm64) and Windows (x64/arm64) packaging targets', async () => {
  const pkg = JSON.parse(await fs.readFile(path.resolve('package.json'), 'utf8'));
  assert.equal(pkg.scripts['dist:win:arm64']?.includes('--arm64'), true);
  assert.equal(pkg.scripts['dist:linux']?.includes('--linux'), true);
  assert.equal(pkg.scripts['dist:linux:x64']?.includes('--x64'), true);
  assert.equal(pkg.scripts['dist:linux:arm64']?.includes('--arm64'), true);

  assert.deepEqual(
    pkg.build?.win?.target?.map((t) => ({ target: t.target, arch: t.arch })),
    [
      { target: 'nsis', arch: ['x64', 'arm64'] },
      { target: 'portable', arch: ['x64', 'arm64'] },
    ]
  );
  assert.match(pkg.build?.nsis?.artifactName || '', /\$\{arch\}/);
  assert.match(pkg.build?.portable?.artifactName || '', /\$\{arch\}/);

  assert.equal(pkg.build?.linux?.icon, 'build/icon.png');
  assert.deepEqual(
    pkg.build?.linux?.target?.map((t) => ({ target: t.target, arch: t.arch })),
    [
      { target: 'AppImage', arch: ['x64', 'arm64'] },
      { target: 'deb', arch: ['x64', 'arm64'] },
      { target: 'rpm', arch: ['x64', 'arm64'] },
      { target: 'tar.gz', arch: ['x64', 'arm64'] },
    ]
  );
  await fs.access(path.resolve('build/icon.png'));
});

test('ci.yml includes least-privilege Linux arm64 tests and Windows/Linux packaging jobs', async () => {
  const parsed = yaml.parse(await fs.readFile(path.resolve('.github/workflows/ci.yml'), 'utf8'));
  assert.deepEqual(parsed.permissions, {});

  const armTest = parsed.jobs?.['test-linux-arm64'];
  assert.ok(armTest, 'test-linux-arm64 job must exist');
  assert.deepEqual(armTest.permissions, { contents: 'read' });
  assert.equal(armTest['runs-on'], 'ubuntu-24.04-arm');
  assert.deepEqual([...(armTest.strategy?.matrix?.node || [])].map(Number).sort((a, b) => a - b), [24, 26]);

  const winArmPkg = parsed.jobs?.['package-windows-arm64'];
  assert.ok(winArmPkg, 'package-windows-arm64 job must exist');
  assert.deepEqual(winArmPkg.permissions, { contents: 'read' });

  const linuxPkg = parsed.jobs?.['package-linux'];
  assert.ok(linuxPkg, 'package-linux job must exist');
  assert.deepEqual(linuxPkg.permissions, { contents: 'read' });
  assert.deepEqual(linuxPkg.strategy?.matrix?.include, [
    { arch: 'x64', os: 'ubuntu-latest' },
    { arch: 'arm64', os: 'ubuntu-24.04-arm' },
  ]);
});

test('v1.0.2 UI wiring exposes all experience actions and enforces safe http/https screenshot links', async () => {
  const [viewsSrc, expSrc] = await Promise.all([
    fs.readFile(path.resolve('src/ui/v2-views.js'), 'utf8'),
    fs.readFile(path.resolve('src/experience-api.js'), 'utf8'),
  ]);
  for (const action of [
    'files-rename',
    'players-mutate',
    'discord-status',
    'sleep-status',
    'playit-status',
    'exp-settings-get',
    'ai-cloud-advice',
    'java-get-server',
    'lab-candidate-options',
    'lab-candidate-import',
    'lab-candidate-download',
    'lab-repair-start',
    'lab-update-start',
    'health-history',
    'exp-contract-info',
    'server-migration-compatibility',
    'server-registry-list',
    'auto-restart-configure',
    'metrics-history',
  ]) {
    assert.equal(viewsSrc.includes(`'${action}'`), true, `v2-views.js must wire '${action}'`);
  }
  assert.match(viewsSrc, /\^https\?:\\\/\\\//);
  assert.match(expSrc, /actionsCount:\s*66/);
});
