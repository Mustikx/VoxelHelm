import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExperienceRouter } from '../src/experience-api.js';
import { executeContentPlan } from '../src/content-manager.js';
import { readFileText, writeFileText, deleteEntry } from '../src/file-manager.js';
import { runSshCommand } from '../src/ssh-remote.js';
import { dict } from '../src/ui/strings.js';

test('Security: file-manager rejects traversal, Windows reserved names, and >2 MiB files', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-sec-fm-'));
  try {
    await assert.rejects(() => writeFileText(dir, 'CON.txt', 'hi'), /Unsafe path/i);
    await assert.rejects(() => writeFileText(dir, '../../evil.txt', 'hi'), /Unsafe path/i);
    await assert.rejects(() => writeFileText(dir, 'huge.txt', 'a'.repeat(2 * 1024 * 1024 + 10)), /exceeds/i);
    await assert.rejects(() => readFileText(dir, 'NUL'), /Unsafe path/i);
    await assert.rejects(() => deleteEntry(dir, '', { confirmed: true }), /Refused to delete server root/i);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Failure-recovery: executeContentPlan rolls back all files on cancellation or untrusted host mid-batch', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-rb-'));
  try {
    const modsDir = path.join(dir, 'mods');
    await fs.mkdir(modsDir, { recursive: true });
    await fs.writeFile(path.join(modsDir, 'existing.jar'), 'original-bytes');

    const ctrl = new AbortController();
    ctrl.abort();

    const plan = {
      actions: [
        {
          action: 'update',
          provider: 'modrinth',
          projectId: 'p1',
          slug: 'p1',
          title: 'Mod 1',
          contentType: 'mod',
          versionId: 'v2',
          versionNumber: '2.0',
          filename: 'existing.jar',
          previousFilename: 'existing.jar',
          targetDir: modsDir,
          targetPath: path.join(modsDir, 'existing.jar'),
          url: 'https://cdn.modrinth.com/data/p1/existing.jar',
          hashes: {},
        },
      ],
    };

    await assert.rejects(() => executeContentPlan({ serverDir: dir, plan, signal: ctrl.signal }), /rolled back/i);
    assert.equal(await fs.readFile(path.join(modsDir, 'existing.jar'), 'utf8'), 'original-bytes');

    // Untrusted CDN host mid-batch
    const badHostPlan = {
      actions: [
        { ...plan.actions[0], url: 'https://evil.example.com/payload.jar' },
      ],
    };
    await assert.rejects(() => executeContentPlan({ serverDir: dir, plan: badHostPlan }), /untrusted download host/i);
    assert.equal(await fs.readFile(path.join(modsDir, 'existing.jar'), 'utf8'), 'original-bytes');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Experience API router enforces server selection, redacts secrets, and wires all domains', async () => {
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-exp-state-'));
  const serverDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-exp-srv-'));
  try {
    let selected = null;
    const router = createExperienceRouter({
      stateRoot,
      getSelected: () => selected,
      getChild: () => null,
      sendServerCommand: async () => {},
    });

    await assert.rejects(() => router('files-list', {}), /Select a server folder/i);

    const savedSettings = await router('exp-settings-save', { curseforgeApiKey: 'secret-cf-key', cloudAiOptIn: true });
    assert.equal(savedSettings.hasCurseForgeKey, true);
    assert.equal('curseforgeApiKey' in savedSettings, false);

    const contract = await router('exp-contract-info', {});
    assert.equal(contract.branch, 'dev/v2-experience');

    selected = serverDir;
    await router('files-create', { path: 'notes.txt', kind: 'file' });
    await router('files-write', { path: 'notes.txt', content: 'hello' });
    const read = await router('files-read', { path: 'notes.txt' });
    assert.equal(read.content, 'hello');

    const compose = await router('docker-compose-write', { memoryMb: 2048 });
    assert.ok(compose.content.includes('MEMORY: "2048M"'));

    await assert.rejects(() => runSshCommand({ host: 'invalid host;', username: 'u', command: 'ls' }), /Invalid SSH host/i);
  } finally {
    await fs.rm(stateRoot, { recursive: true, force: true });
    await fs.rm(serverDir, { recursive: true, force: true });
  }
});

test('UI has all 18 sections, 3-language parity, and zero unsafe DOM sinks in v2-views.js', async () => {
  const html = await fs.readFile(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  const v2Views = await fs.readFile(new URL('../src/ui/v2-views.js', import.meta.url), 'utf8');

  assert.equal(/\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|document\.write/.test(v2Views), false);

  const expectedPages = [
    'overview', 'servers', 'console', 'mods', 'files', 'players', 'worlds',
    'performance', 'sandbox', 'doctor', 'compatibility', 'security',
    'configuration', 'backups', 'automation', 'network', 'docker', 'discord',
    'remote', 'devtools', 'settings',
  ];
  for (const page of expectedPages) {
    assert.ok(html.includes(`data-page="${page}"`), `Missing nav button for ${page}`);
    assert.ok(html.includes(`data-view="${page}"`), `Missing view section for ${page}`);
  }

  const enKeys = Object.keys(dict.en).sort();
  assert.deepEqual(Object.keys(dict.tr).sort(), enKeys);
  assert.deepEqual(Object.keys(dict.ru).sort(), enKeys);
});
