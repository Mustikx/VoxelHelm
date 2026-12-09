import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectProxyConfig, upsertProxyBackend, createSleepWakeProxy, createPlayitManager } from '../src/network-manager.js';
import { createDiscordBridge, parseMinecraftChatLine } from '../src/discord-bridge.js';
import { validateSshTarget } from '../src/ssh-remote.js';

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

test('inspectProxyConfig and upsertProxyBackend read and update velocity.toml and config.yml', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-proxy-'));
  try {
    await fs.writeFile(
      path.join(dir, 'velocity.toml'),
      'bind = "0.0.0.0:25577"\nplayer-info-forwarding-mode = "modern"\n\n[servers]\nlobby = "127.0.0.1:25566"\ntry = ["lobby"]\n'
    );
    const info = await inspectProxyConfig(dir);
    assert.equal(info.proxyType, 'velocity');
    assert.equal(info.servers[0].name, 'lobby');

    const updated = await upsertProxyBackend(dir, { name: 'survival', address: '127.0.0.1:25567' });
    assert.ok(updated.servers.some((s) => s.name === 'survival' && s.address === '127.0.0.1:25567'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('createSleepWakeProxy responds to status ping and triggers onWake on login handshake', async () => {
  let woken = false;
  const port = 35565 + Math.floor(Math.random() * 1000);
  const proxy2 = createSleepWakeProxy({
    port,
    host: '127.0.0.1',
    motd: 'Sleeping test',
    onWake: () => {
      woken = true;
    },
  });
  await proxy2.start();
  try {
    const pingRes = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ port, host: '127.0.0.1' }, () => {
        sock.write(buildHandshakePacket(1));
      });
      const chunks = [];
      sock.on('data', (d) => chunks.push(d));
      sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      sock.on('error', reject);
    });
    assert.ok(pingRes.includes('Sleeping test'));
    assert.equal(woken, false);

    await new Promise((resolve, reject) => {
      const sock = net.createConnection({ port, host: '127.0.0.1' }, () => {
        sock.write(buildHandshakePacket(2));
      });
      sock.resume();
      sock.on('end', resolve);
      sock.on('error', reject);
    });
    assert.equal(woken, true);
  } finally {
    await proxy2.stop();
  }
});

test('playit.gg requires opt-in, Discord bridge redacts secrets and relays chat, SSH validates targets', async () => {
  const playit = createPlayitManager();
  assert.throws(() => playit.start({ optedIn: false }), /opt-in/i);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-disc-'));
  try {
    const bridge = createDiscordBridge(dir);
    await bridge.saveConfig({
      enabled: true,
      webhookUrl: 'https://discord.com/api/webhooks/123456/secret-token',
    });
    const status = bridge.status();
    assert.equal(status.hasWebhook, true);
    assert.equal('webhookUrl' in status, false);

    let postedBody = null;
    await bridge.sendNotification('Server started', {
      fetcher: async (_url, opts) => {
        postedBody = JSON.parse(opts.body);
        return new Response(null, { status: 204 });
      },
    });
    assert.equal(postedBody.content, 'Server started');

    const parsed = parseMinecraftChatLine('[12:00:00] [Server thread/INFO]: <Steve> hello world');
    assert.deepEqual(parsed, { kind: 'chat', player: 'Steve', message: 'hello world' });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }

  assert.throws(() => validateSshTarget({ host: 'bad host;', username: 'root' }), /Invalid SSH host/i);
  assert.deepEqual(validateSshTarget({ host: '192.168.1.10', port: 2222, username: 'mcadmin' }), {
    host: '192.168.1.10',
    port: 2222,
    username: 'mcadmin',
    keyPath: '',
  });
});
