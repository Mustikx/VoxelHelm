import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup, BACKUP_MANIFEST_FILE } from '../src/backup.js';
import { planBackupRetention } from '../src/retention.js';

const principal = { id: 'reader', grants: [{ role: 'viewer', serverId: 'server-1' }] };
const policy = { keepLast: 1, daily: 2, weekly: 0, monthly: 0 };

test('retention keeps recent verified periods and preserves every snapshot', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-retention-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'server');
  const snapshots = path.join(root, 'snapshots');
  await fs.mkdir(source);
  await fs.mkdir(snapshots);
  await fs.writeFile(path.join(source, 'world.dat'), 'world');
  for (const [name, date] of [['one', '2026-01-01T12:00:00Z'], ['two', '2026-01-02T12:00:00Z'], ['three', '2026-01-02T13:00:00Z']]) {
    const target = path.join(snapshots, name);
    await backup(source, target);
    const file = path.join(target, BACKUP_MANIFEST_FILE);
    const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
    manifest.createdAt = date;
    await fs.writeFile(file, JSON.stringify(manifest));
  }
  await fs.mkdir(path.join(snapshots, 'legacy'));
  await fs.writeFile(path.join(snapshots, 'legacy', 'world.dat'), 'legacy');
  const result = await planBackupRetention({ principal, serverId: 'server-1', root: snapshots, policy });
  assert.deepEqual(result.keep.map(x => x.name), ['three', 'one']);
  assert.deepEqual(result.candidates.map(x => x.name), ['two']);
  assert.deepEqual(result.unverified.map(x => x.name), ['legacy']);
  const periods = await planBackupRetention({ principal, serverId: 'server-1', root: snapshots, policy: { keepLast: 1, daily: 0, weekly: 1, monthly: 1 } });
  assert.deepEqual(periods.keep.map(x => x.name), ['three']);
  await fs.writeFile(path.join(snapshots, 'two', 'world.dat'), 'tampered');
  const afterTampering = await planBackupRetention({ principal, serverId: 'server-1', root: snapshots, policy });
  assert.equal(afterTampering.candidates.some(x => x.name === 'two'), false);
  assert.deepEqual((await fs.readdir(snapshots)).sort(), ['legacy', 'one', 'three', 'two']);
});

test('retention rejects invalid policy, access and cancellation', async () => {
  const request = { principal, serverId: 'server-1', root: os.tmpdir(), policy };
  await assert.rejects(planBackupRetention({ ...request, serverId: 'other' }), { code: 'FORBIDDEN' });
  await assert.rejects(planBackupRetention({ ...request, policy: { ...policy, keepLast: 0 } }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(planBackupRetention({ ...request, root: 'relative' }), { code: 'INVALID_ARGUMENT' });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(planBackupRetention(request, { signal: controller.signal }), { code: 'CANCELLED' });
});
