import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { updateProperty } from '../src/core.js';
import { propertyTransactions } from '../src/transactions.js';

async function setup(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mst-transaction-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const server = path.join(folder, 'server');
  const file = path.join(server, 'server.properties');
  const journal = path.join(folder, 'history');
  await fs.mkdir(server);
  await fs.writeFile(file, 'view-distance=12\r\nsimulation-distance=10\r\n');
  return { file, server, journal, changes: propertyTransactions(journal, server) };
}

test('rolls back checked bytes after reopening the journal and preserves the newer file', async t => {
  const { file, server, journal, changes } = await setup(t);
  const original = await fs.readFile(file);
  await updateProperty(file, 'view-distance', '8', changes.record('view-distance'));
  const edited = await fs.readFile(file);
  const reopened = propertyTransactions(journal, server);
  const [entry] = await reopened.history();
  assert.equal(entry.key, 'view-distance');
  assert.equal(entry.canUndo, true);
  assert.equal('backup' in entry, false);
  const undoBackup = await reopened.undo(entry.id);
  assert.deepEqual(await fs.readFile(file), original);
  assert.deepEqual(await fs.readFile(undoBackup), edited);
  assert.ok((await reopened.history()).some(change => change.reverses === entry.id && change.canUndo));
});

test('refuses invalid IDs, a changed target, and a tampered backup', async t => {
  const { file, changes } = await setup(t);
  const backup = await updateProperty(file, 'view-distance', '8', changes.record('view-distance'));
  const edited = await fs.readFile(file);
  const [entry] = await changes.history();
  await assert.rejects(changes.undo('../outside'), /Invalid change ID/);
  await fs.appendFile(file, '# external edit\r\n');
  await assert.rejects(changes.undo(entry.id), /changed since/);
  assert.match(await fs.readFile(file, 'utf8'), /external edit/);
  await fs.writeFile(file, edited);
  await fs.writeFile(backup, 'tampered');
  await assert.rejects(changes.undo(entry.id), /verification failed/);
  assert.deepEqual(await fs.readFile(file), edited);
});
