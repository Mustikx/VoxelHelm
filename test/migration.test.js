import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateLegacyData } from '../src/migration.js';
import { propertyTransactions } from '../src/transactions.js';

test('migrates legacy schedules and transactions without overwriting existing files', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-migrate-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const legacy = path.join(dir, '.mineserver-toolkit');
  const target = path.join(dir, '.voxelhelm');
  const hashDir = 'a'.repeat(64);
  const txId = '11111111-1111-1111-1111-111111111111';

  await fs.mkdir(path.join(legacy, 'schedules'), { recursive: true });
  await fs.mkdir(path.join(legacy, 'transactions', hashDir), { recursive: true });
  await fs.writeFile(path.join(legacy, 'schedules', 'old.json'), '{"active":true,"minutes":60}\n');
  await fs.writeFile(
    path.join(legacy, 'transactions', hashDir, `${txId}.json`),
    JSON.stringify({ id: txId, key: 'motd', backup: 'server.properties.mst-backup-1', before: 'a'.repeat(64), after: 'b'.repeat(64) })
  );

  // Pre-existing file in target should not be overwritten
  await fs.mkdir(path.join(target, 'schedules'), { recursive: true });
  await fs.writeFile(path.join(target, 'schedules', 'old.json'), '{"active":false}\n');

  const first = await migrateLegacyData(legacy, target);
  assert.equal(first.migrated, true);
  assert.equal(first.filesCopied, 1); // tx json copied; schedule skipped because it already existed
  assert.equal(await fs.readFile(path.join(target, 'schedules', 'old.json'), 'utf8'), '{"active":false}\n');
  assert.ok(await fs.readFile(path.join(target, 'transactions', hashDir, `${txId}.json`), 'utf8'));

  // Idempotent on second run
  const second = await migrateLegacyData(legacy, target);
  assert.equal(second.migrated, false);
  assert.equal(second.reason, 'already-migrated');
});

test('transactions support rolling back both .vh-backup- and legacy .mst-backup- records', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-tx-compat-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const serverDir = path.join(dir, 'server');
  const txRoot = path.join(dir, 'tx');
  await fs.mkdir(serverDir, { recursive: true });
  const propFile = path.join(serverDir, 'server.properties');
  const oldContent = Buffer.from('motd=Before\n');
  const newContent = Buffer.from('motd=After\n');
  await fs.writeFile(propFile, newContent);
  const legacyBackupName = 'server.properties.mst-backup-2026-12-01';
  await fs.writeFile(path.join(serverDir, legacyBackupName), oldContent);

  const tx = propertyTransactions(txRoot, serverDir);
  await tx.record('motd')({
    backup: path.join(serverDir, legacyBackupName),
    original: oldContent,
    replacement: newContent,
  });

  const hist = await tx.history();
  assert.equal(hist.length, 1);
  assert.equal(hist[0].canUndo, true);
  await tx.undo(hist[0].id);
  assert.equal(await fs.readFile(propFile, 'utf8'), 'motd=Before\n');
});

test('migration handles missing legacy root and non-directory schedules safely', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-mig-edge-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const none = await migrateLegacyData(path.join(dir, 'absent'), path.join(dir, 't1'));
  assert.equal(none.migrated, false);

  const legacy = path.join(dir, '.mineserver-toolkit');
  const target = path.join(dir, '.voxelhelm');
  const hashDir = 'b'.repeat(64);
  await fs.mkdir(path.join(legacy, 'transactions', hashDir), { recursive: true });
  // Place a regular file instead of directory at legacy/schedules
  await fs.writeFile(path.join(legacy, 'schedules'), 'not-a-directory');
  await fs.writeFile(path.join(legacy, 'transactions', hashDir, '22222222-2222-2222-2222-222222222222.json'), '{}');

  const res = await migrateLegacyData(legacy, target);
  assert.equal(res.migrated, true);
  assert.equal(res.filesCopied, 1);
});
