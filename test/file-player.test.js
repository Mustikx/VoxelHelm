import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { listDirectory, readFileText, writeFileText, createEntry, renameEntry, deleteEntry } from '../src/file-manager.js';
import { parseNbt } from '../src/nbt-reader.js';
import { listPlayers, inspectPlayerProfile, mutatePlayerList } from '../src/player-manager.js';

function buildTestNbtCompound() {
  // Root compound "" with Int Health=20, List Inventory=[{id:"minecraft:diamond", Slot:0, Count:5}]
  const parts = [];
  const str = (s) => {
    const b = Buffer.from(s, 'utf8');
    const len = Buffer.alloc(2);
    len.writeUInt16BE(b.length);
    return Buffer.concat([len, b]);
  };
  parts.push(Buffer.from([10]), str('')); // root compound
  parts.push(Buffer.from([5]), str('Health')); // float
  const f = Buffer.alloc(4);
  f.writeFloatBE(20.0);
  parts.push(f);
  parts.push(Buffer.from([3]), str('XpLevel')); // int
  const i = Buffer.alloc(4);
  i.writeInt32BE(12);
  parts.push(i);
  parts.push(Buffer.from([9]), str('Inventory'), Buffer.from([10])); // list of compounds
  const l = Buffer.alloc(4);
  l.writeInt32BE(1);
  parts.push(l);
  parts.push(Buffer.from([8]), str('id'), str('minecraft:diamond'));
  parts.push(Buffer.from([1]), str('Slot'), Buffer.from([0]));
  parts.push(Buffer.from([1]), str('Count'), Buffer.from([5]));
  parts.push(Buffer.from([0])); // end item compound
  parts.push(Buffer.from([0])); // end root compound
  return gzipSync(Buffer.concat(parts));
}

test('file-manager enforces path traversal safety and performs CRUD', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-fm-'));
  try {
    await createEntry(dir, 'config/custom.yml', 'file');
    await writeFileText(dir, 'config/custom.yml', 'enabled: true\n');
    const read = await readFileText(dir, 'config/custom.yml');
    assert.equal(read.content, 'enabled: true\n');

    await renameEntry(dir, 'config/custom.yml', 'config/renamed.yml');
    const listed = await listDirectory(dir, 'config');
    assert.equal(listed.items[0].name, 'renamed.yml');
    assert.equal(listed.items[0].editable, true);

    await assert.rejects(() => readFileText(dir, '../outside.txt'), /Unsafe path/i);
    await assert.rejects(() => deleteEntry(dir, 'config/renamed.yml', { confirmed: false }), /confirmation/i);
    await deleteEntry(dir, 'config/renamed.yml', { confirmed: true });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('nbt-reader and player-manager parse playerdata, stats, advancements, and mutate lists', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-pl-'));
  try {
    const uuid = '12345678-1234-1234-1234-123456789abc';
    await fs.writeFile(path.join(dir, 'usercache.json'), JSON.stringify([{ uuid, name: 'Steve' }]));
    await fs.mkdir(path.join(dir, 'world', 'stats'), { recursive: true });
    await fs.mkdir(path.join(dir, 'world', 'advancements'), { recursive: true });
    await fs.mkdir(path.join(dir, 'world', 'playerdata'), { recursive: true });

    await fs.writeFile(
      path.join(dir, 'world', 'stats', `${uuid}.json`),
      JSON.stringify({ stats: { 'minecraft:custom': { 'minecraft:play_time': 72000, 'minecraft:deaths': 2 } } })
    );
    await fs.writeFile(
      path.join(dir, 'world', 'advancements', `${uuid}.json`),
      JSON.stringify({ 'minecraft:story/root': { done: true }, 'minecraft:story/mine_stone': { done: false } })
    );
    await fs.writeFile(path.join(dir, 'world', 'playerdata', `${uuid}.dat`), buildTestNbtCompound());

    const nbt = parseNbt(await fs.readFile(path.join(dir, 'world', 'playerdata', `${uuid}.dat`)));
    assert.equal(nbt.value.Health, 20);
    assert.equal(nbt.value.Inventory[0].id, 'minecraft:diamond');

    const listed = await listPlayers(dir);
    assert.equal(listed.players.length, 1);
    assert.equal(listed.players[0].name, 'Steve');

    const profile = await inspectPlayerProfile(dir, uuid);
    assert.equal(profile.stats.deaths, 2);
    assert.equal(profile.advancementsCompleted, 1);
    assert.equal(profile.nbtProfile.xpLevel, 12);
    assert.equal(profile.nbtProfile.inventory[0].count, 5);

    await mutatePlayerList(dir, 'whitelist', 'add', { uuid, name: 'Steve' });
    const afterWl = await listPlayers(dir);
    assert.equal(afterWl.players[0].whitelisted, true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
