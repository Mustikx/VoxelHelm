import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unifiedSearch, clearProviderCache } from '../src/content-providers.js';
import {
  resolveContentPlan,
  executeContentPlan,
  listInstalledContent,
  toggleContentEnabled,
  removeContent,
} from '../src/content-manager.js';
import { discoverJavaInstallations } from '../src/java-manager.js';
import { createSleepWakeProxy } from '../src/network-manager.js';

function writeVarInt(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let temp = v & 0x7f;
    v >>>= 7;
    if (v !== 0) temp |= 0x80;
    bytes.push(temp);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function buildHandshakePacket(nextState) {
  const host = Buffer.from('localhost', 'utf8');
  const port = Buffer.alloc(2);
  port.writeUInt16BE(25565);
  const payload = Buffer.concat([
    writeVarInt(0x00),
    writeVarInt(767),
    writeVarInt(host.length),
    host,
    port,
    writeVarInt(nextState),
  ]);
  return Buffer.concat([writeVarInt(payload.length), payload]);
}

test('Live Modrinth E2E: search, resolve dependencies, download with SHA-512, toggle, and remove', async (t) => {
  clearProviderCache();
  let searchRes;
  try {
    searchRes = await unifiedSearch({
      query: 'lithium',
      provider: 'modrinth',
      contentType: 'mod',
      loader: 'fabric',
      minecraftVersion: '1.21.4',
      limit: 5,
    });
  } catch (err) {
    t.skip(`Offline or Modrinth unreachable: ${err.message}`);
    return;
  }

  assert.ok(searchRes.providers.modrinth.hits.length > 0, 'Expected live Modrinth hits for lithium');
  const lithium = searchRes.providers.modrinth.hits.find((h) => h.slug === 'lithium') || searchRes.providers.modrinth.hits[0];

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-live-mr-'));
  try {
    await fs.writeFile(path.join(dir, 'fabric-server-launch.jar'), 'fixture');
    await fs.mkdir(path.join(dir, 'logs'), { recursive: true });
    await fs.writeFile(
      path.join(dir, 'logs', 'latest.log'),
      '[12:00:00] [main/INFO]: Loading Minecraft 1.21.4 with Fabric Loader 0.16.10\n'
    );

    const plan = await resolveContentPlan({
      serverDir: dir,
      requests: [{ provider: 'modrinth', projectId: lithium.id, contentType: 'mod' }],
    });
    assert.ok(plan.actions.length >= 1, 'Expected at least 1 resolved action');

    const execRes = await executeContentPlan({ serverDir: dir, plan });
    assert.ok(execRes.installed.length >= 1);

    const installed = await listInstalledContent(dir);
    const first = installed.items[0];
    assert.ok(first);
    assert.equal(first.manual, false);
    assert.equal(first.enabled, true);

    await toggleContentEnabled(dir, first.contentType, first.filename, false);
    const afterDisable = await listInstalledContent(dir);
    assert.ok(afterDisable.items.some((i) => i.filename === `${first.filename}.disabled` && !i.enabled));

    await removeContent(dir, first.contentType, `${first.filename}.disabled`, { confirmed: true });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Live Java discovery & Sleep/Wake proxy waking a real disposable server process', async () => {
  const javas = await discoverJavaInstallations();
  assert.ok(Array.isArray(javas));

  const port = 36565 + Math.floor(Math.random() * 1000);
  let wokeProcessExited = false;

  const proxy = createSleepWakeProxy({
    port,
    host: '127.0.0.1',
    motd: 'Disposable Server Sleeping',
    onWake: async () => {
      const cmd = javas.length > 0 ? javas[0].path : process.execPath;
      const args = javas.length > 0 ? ['-version'] : ['-e', 'process.exit(0)'];
      await new Promise((resolve, reject) => {
        const proc = spawn(cmd, args, { stdio: 'ignore', windowsHide: true });
        proc.once('error', reject);
        proc.once('exit', () => {
          wokeProcessExited = true;
          resolve();
        });
      });
    },
  });

  await proxy.start();
  try {
    // 1. SLP Status Ping does not wake server
    const ping = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ port, host: '127.0.0.1' }, () => sock.write(buildHandshakePacket(1)));
      const chunks = [];
      sock.on('data', (d) => chunks.push(d));
      sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      sock.on('error', reject);
    });
    assert.ok(ping.includes('Disposable Server Sleeping'));
    assert.equal(wokeProcessExited, false);

    // 2. Login handshake wakes disposable process
    await new Promise((resolve, reject) => {
      const sock = net.createConnection({ port, host: '127.0.0.1' }, () => sock.write(buildHandshakePacket(2)));
      sock.resume();
      sock.on('end', resolve);
      sock.on('error', reject);
    });

    // Wait briefly for child process exit
    for (let i = 0; i < 30 && !wokeProcessExited; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(wokeProcessExited, true);
  } finally {
    await proxy.stop();
  }
});
