import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveDistributionDownload,
  installModpack,
  migrateServerVersion,
} from '../src/server-creator.js';
import { buildDockerComposeYaml, writeDockerCompose, checkDockerAvailability } from '../src/docker-manager.js';

// Minimal uncompressed ZIP builder for testing .mrpack and Zip Slip archives
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8); // store
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10); // store
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, dataBuf);
    centralParts.push(central);
    offset += local.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

test('resolveDistributionDownload resolves Quilt, Forge, and NeoForge installer URLs', async () => {
  const mockFetch = async (url) => {
    const u = String(url);
    if (u === 'https://meta.quiltmc.org/v3/versions/game') return new Response(JSON.stringify([{ version: '1.21.4', stable: true }]));
    if (u.startsWith('https://meta.quiltmc.org/v3/versions/loader/')) return new Response(JSON.stringify([{ loader: { version: '0.28.0' } }]));
    if (u === 'https://meta.quiltmc.org/v3/versions/installer') return new Response(JSON.stringify([{ version: '0.12.1' }]));
    if (u.includes('promotions_slim.json')) return new Response(JSON.stringify({ promos: { '1.21.4-recommended': '54.1.0' } }));
    if (u.includes('maven.neoforged.net/api/maven/versions')) return new Response(JSON.stringify({ versions: ['21.4.120', '21.4.125'] }));
    throw Error('Unexpected URL: ' + u);
  };

  const quilt = await resolveDistributionDownload('quilt', '1.21.4', { fetcher: mockFetch });
  assert.equal(quilt.isInstaller, true);
  assert.match(quilt.url, /quilt-installer-0\.12\.1\.jar/);

  const forge = await resolveDistributionDownload('forge', '1.21.4', { fetcher: mockFetch });
  assert.equal(forge.isInstaller, true);
  assert.match(forge.url, /1\.21\.4-54\.1\.0/);

  const neoforge = await resolveDistributionDownload('neoforge', '1.21.4', { fetcher: mockFetch });
  assert.equal(neoforge.isInstaller, true);
  assert.match(neoforge.url, /21\.4\.125/);
});

test('installModpack extracts overrides, skips client-only files, verifies SHA-512, and blocks Zip Slip', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-mp-'));
  try {
    const modBytes = Buffer.from('server-mod-jar');
    const sha512 = createHash('sha512').update(modBytes).digest('hex');

    const indexJson = {
      name: 'TestPack',
      versionId: '1.0.0',
      dependencies: { minecraft: '1.21.4' },
      files: [
        {
          path: 'mods/lithium.jar',
          hashes: { sha512 },
          env: { client: 'optional', server: 'required' },
          downloads: ['https://cdn.modrinth.com/data/lithium/lithium.jar'],
        },
        {
          path: 'mods/iris.jar',
          hashes: { sha512 },
          env: { client: 'required', server: 'unsupported' },
          downloads: ['https://cdn.modrinth.com/data/iris/iris.jar'],
        },
      ],
    };

    const mrpackPath = path.join(dir, 'pack.mrpack');
    await fs.writeFile(
      mrpackPath,
      buildZip([
        { name: 'modrinth.index.json', data: JSON.stringify(indexJson) },
        { name: 'overrides/config/test.cfg', data: 'ok=true\n' },
        { name: 'server-overrides/ops.json', data: '[]\n' },
      ])
    );

    const targetDir = path.join(dir, 'installed');
    const res = await installModpack(mrpackPath, targetDir, {
      installLoader: false,
      fetcher: async (u) => {
        if (String(u).includes('lithium.jar')) return new Response(modBytes, { status: 200 });
        throw Error('Unexpected download: ' + u);
      },
    });

    assert.equal(res.overridesExtracted, 2);
    assert.deepEqual(res.installedFiles, ['mods/lithium.jar']);
    assert.deepEqual(res.skippedClientOnly, ['mods/iris.jar']);
    assert.equal(await fs.readFile(path.join(targetDir, 'config', 'test.cfg'), 'utf8'), 'ok=true\n');

    // Zip Slip rejection
    const evilPack = path.join(dir, 'evil.mrpack');
    await fs.writeFile(
      evilPack,
      buildZip([
        { name: 'modrinth.index.json', data: JSON.stringify({ name: 'Evil', files: [] }) },
        { name: 'overrides/../../outside.txt', data: 'pwn' },
      ])
    );
    await assert.rejects(() => installModpack(evilPack, path.join(dir, 'evil-out'), { installLoader: false }), /Unsafe archive entry|invalid relative path/i);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('migrateServerVersion creates backup and updates server JAR, and docker-manager writes valid compose YAML', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-mig-'));
  try {
    const srvDir = path.join(dir, 'srv');
    const bakDir = path.join(dir, 'backups', 'pre-migration');
    await fs.mkdir(srvDir, { recursive: true });
    await fs.mkdir(path.dirname(bakDir), { recursive: true });
    await fs.writeFile(path.join(srvDir, 'server.properties'), 'motd=Old\n');

    const jarBytes = Buffer.from('purpur-1.21.4');
    const res = await migrateServerVersion(srvDir, {
      distribution: 'purpur',
      targetMinecraftVersion: '1.21.4',
      createBackup: true,
      backupDestination: bakDir,
      fetcher: async (url) => {
        if (String(url) === 'https://api.purpurmc.org/v2/purpur') {
          return new Response(JSON.stringify({ versions: ['1.21.4'] }));
        }
        return new Response(jarBytes, { status: 200 });
      },
    });

    assert.equal(res.migrated, true);
    assert.ok(res.backup);
    assert.equal(res.server.jar, 'purpur-1.21.4.jar');

    const compose = buildDockerComposeYaml({ distribution: 'purpur', minecraftVersion: '1.21.4', memoryMb: 4096, eulaAccepted: false });
    assert.match(compose, /EULA: "FALSE"/);
    assert.match(compose, /MEMORY: "4096M"/);
    const written = await writeDockerCompose(srvDir, { distribution: 'purpur' });
    assert.ok(written.path.endsWith('docker-compose.yml'));
    const dockerStatus = await checkDockerAvailability();
    assert.equal(typeof dockerStatus.available, 'boolean');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
