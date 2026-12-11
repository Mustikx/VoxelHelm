import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { listWorlds, inspectWorldRegions, deleteWorldRegion } from '../src/world-manager.js';
import { createAutomationWorkspace } from '../src/scripting-tools.js';
import { cloudAiAdvice } from '../src/ai-cloud.js';

function buildLevelDat(name = 'My World') {
  const str = (s) => {
    const b = Buffer.from(s, 'utf8');
    const len = Buffer.alloc(2);
    len.writeUInt16BE(b.length);
    return Buffer.concat([len, b]);
  };
  const parts = [
    Buffer.from([10]), str(''), // root
    Buffer.from([10]), str('Data'),
    Buffer.from([8]), str('LevelName'), str(name),
    Buffer.from([3]), str('GameType'), Buffer.from([0, 0, 0, 0]),
    Buffer.from([0]), // end Data
    Buffer.from([0]), // end root
  ];
  return gzipSync(Buffer.concat(parts));
}

test('world-manager inspects level.dat, region .mca chunks, and enforces delete guards', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-wld-'));
  try {
    await fs.mkdir(path.join(dir, 'world', 'region'), { recursive: true });
    await fs.writeFile(path.join(dir, 'world', 'level.dat'), buildLevelDat('Survival SMP'));

    const mca = Buffer.alloc(8192);
    // Mark 2 populated chunks in header
    mca[0] = 0; mca[1] = 0; mca[2] = 2; mca[3] = 1;
    mca[4] = 0; mca[5] = 0; mca[6] = 3; mca[7] = 2;
    await fs.writeFile(path.join(dir, 'world', 'region', 'r.0.0.mca'), mca);

    const worlds = await listWorlds(dir);
    assert.equal(worlds.length, 1);
    assert.equal(worlds[0].meta.levelName, 'Survival SMP');

    const regions = await inspectWorldRegions(dir, 'world', 'overworld');
    assert.equal(regions.totalChunks, 2);
    assert.equal(regions.regions[0].file, 'r.0.0.mca');

    await assert.rejects(
      () => deleteWorldRegion(dir, 'world', 'overworld', 'r.0.0.mca', { confirmed: true, serverRunning: true }),
      /Stop the server/i
    );
    await deleteWorldRegion(dir, 'world', 'overworld', 'r.0.0.mca', { confirmed: true, serverRunning: false });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('scripting-tools saves, lists, runs, and deletes automation scripts', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-scr-'));
  try {
    const ws = createAutomationWorkspace(dir);
    const saved = await ws.saveScript({
      id: 'daily-save',
      name: 'Daily Save',
      trigger: 'interval',
      intervalMinutes: 30,
      commands: ['say Saving world...', 'save-all'],
    });
    assert.equal(saved.commands.length, 2);

    const list = await ws.listScripts();
    assert.equal(list.length, 1);

    const ran = [];
    await ws.runScript('daily-save', async (cmd) => ran.push(cmd));
    assert.deepEqual(ran, ['say Saving world...', 'save-all']);

    await ws.deleteScript('daily-save', { confirmed: true });
    assert.equal((await ws.listScripts()).length, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('cloudAiAdvice requires explicit opt-in and redacts secrets', async () => {
  await assert.rejects(() => cloudAiAdvice({ enabled: true, cloudOptIn: false, apiKey: 'k', prompt: 'hi' }), /opt-in/i);

  let sentUser = '';
  const res = await cloudAiAdvice(
    {
      enabled: true,
      cloudOptIn: true,
      apiKey: 'test-key',
      prompt: 'Error with token=supersecret123',
      language: 'en',
    },
    async (_url, opts) => {
      sentUser = JSON.parse(opts.body).messages[1].content;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Check your configuration.' } }] }), { status: 200 });
    }
  );
  assert.equal(res.answer, 'Check your configuration.');
  assert.equal(sentUser.includes('supersecret123'), false);
});
