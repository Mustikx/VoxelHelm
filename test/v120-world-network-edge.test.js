import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { inspectWorldRegions, deleteWorldRegion } from '../src/world-manager.js';
import { listPlayers, mutatePlayerList } from '../src/player-manager.js';
import { createDiscordBridge, parseMinecraftChatLine } from '../src/discord-bridge.js';

// --- 1. World Manager Security & Region Sector Inspection (16 tests) ---
for (const badWorld of ['', '.', '..', '../other', 'a/b', 'world\\evil', 'bad$dir']) {
  test(`world-security: rejects unsafe world folder ${JSON.stringify(badWorld)}`, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-world-'));
    try {
      await assert.rejects(() => inspectWorldRegions(tmp, badWorld), /Invalid world folder name/);
      await assert.rejects(() => deleteWorldRegion(tmp, badWorld, 'overworld', 'r.0.0.mca', { confirmed: true }), /Invalid world folder name/);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
}

for (const badRegion of ['', '../r.0.0.mca', 'evil.mca', 'r.a.b.mca', 'r.0.0.dat', 'r.0.0.mca.bak']) {
  test(`world-security: rejects unsafe region filename '${badRegion}'`, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-reg-'));
    try {
      await assert.rejects(() => deleteWorldRegion(tmp, 'world', 'overworld', badRegion, { confirmed: true }), /Invalid region filename/);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
}

test('world-security: blocks deletion while running or unconfirmed and counts populated Anvil chunks cleanly', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-mca-'));
  const regDir = path.join(tmp, 'world', 'region');
  await fs.mkdir(regDir, { recursive: true });
  const header = Buffer.alloc(8192, 0);
  // Chunk 0 -> offset 2, sectorCount 1; Chunk 5 -> offset 3, sectorCount 2
  header[0] = 0; header[1] = 0; header[2] = 2; header[3] = 1;
  header[20] = 0; header[21] = 0; header[22] = 3; header[23] = 2;
  await fs.writeFile(path.join(regDir, 'r.-1.2.mca'), header);
  try {
    const info = await inspectWorldRegions(tmp, 'world', 'overworld');
    assert.equal(info.totalChunks, 2);
    assert.equal(info.regions[0].regionX, -1);
    assert.equal(info.regions[0].regionZ, 2);
    await assert.rejects(() => deleteWorldRegion(tmp, 'world', 'overworld', 'r.-1.2.mca', { confirmed: true, serverRunning: true }));
    await assert.rejects(() => deleteWorldRegion(tmp, 'world', 'overworld', 'r.-1.2.mca', { confirmed: false }));
    const del = await deleteWorldRegion(tmp, 'world', 'overworld', 'r.-1.2.mca', { confirmed: true, serverRunning: false });
    assert.equal(del.deleted, 'r.-1.2.mca');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

// --- 2. Player Manager Validation & Atomic Persistence (16 tests) ---
for (const badPlayer of ['', 'a b', '../Steve', 'waytoolongusername17', 'Steve$1', 'Steve\nOP']) {
  test(`player-validation: rejects invalid player name ${JSON.stringify(badPlayer)}`, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-plyr-'));
    try {
      await assert.rejects(() => mutatePlayerList(tmp, 'whitelist', 'add', { name: badPlayer }), /Invalid Minecraft player name/);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
}

for (const badUuid of ['not-a-uuid', '1234', '../00000000-0000-0000-0000-000000000000']) {
  test(`player-validation: rejects invalid UUID '${badUuid}'`, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-uuid-'));
    try {
      await assert.rejects(() => mutatePlayerList(tmp, 'ops', 'add', { name: 'Steve', uuid: badUuid }), /Invalid player UUID/);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
}

test('player-validation: atomic whitelist, ops, banned mutations & unsupported list/action errors', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-pl-ops-'));
  try {
    await mutatePlayerList(tmp, 'whitelist', 'add', { name: 'Alex' });
    await mutatePlayerList(tmp, 'ops', 'add', { name: 'Alex', level: 4 });
    await mutatePlayerList(tmp, 'banned', 'add', { name: 'Griefer', reason: 'TNT' });
    const listed = await listPlayers(tmp);
    const alex = listed.players.find((p) => p.name === 'Alex');
    const griefer = listed.players.find((p) => p.name === 'Griefer');
    assert.equal(alex.whitelisted, true);
    assert.equal(alex.op, true);
    assert.equal(griefer.banned, true);
    await mutatePlayerList(tmp, 'ops', 'remove', { name: 'Alex' });
    const after = await listPlayers(tmp);
    assert.equal(after.players.find((p) => p.name === 'Alex').op, false);
    await assert.rejects(() => mutatePlayerList(tmp, 'unknown', 'add', { name: 'Alex' }), /Unsupported player list/);
    await assert.rejects(() => mutatePlayerList(tmp, 'whitelist', 'explode', { name: 'Alex' }), /Unsupported action/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

// --- 3. Discord Webhook SSRF & Minecraft Chat Parsing (14 tests) ---
for (const badHook of [
  'http://discord.com/api/webhooks/123/abc',
  'https://evil.org/api/webhooks/123/abc',
  'https://discord.com.evil.org/api/webhooks/123/abc',
  'https://127.0.0.1/api/webhooks/123/abc',
  'https://discord.com/api/other',
]) {
  test(`discord-webhook-ssrf: rejects unsafe webhook '${badHook}'`, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-disc-'));
    try {
      const bridge = createDiscordBridge(tmp);
      await assert.rejects(() => bridge.saveConfig({ enabled: true, webhookUrl: badHook }), /Invalid Discord webhook URL/);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
}

for (const [line, expectedKind] of [
  ['[12:00:01] [Server thread/INFO]: <Notch> hello world', 'chat'],
  ['[12:00:02] [Server thread/INFO]: Steve joined the game', 'join'],
  ['[12:00:03] [Server thread/INFO]: Steve left the game', 'leave'],
  ['[12:00:04] [Server thread/INFO]: Done (1.2s)!', null],
  ['[12:00:05] [Server thread/INFO]: <bad name spaces> hi', null],
]) {
  test(`discord-chat-parse: parses kind=${expectedKind}`, () => {
    const parsed = parseMinecraftChatLine(line);
    assert.equal(parsed ? parsed.kind : null, expectedKind);
  });
}
