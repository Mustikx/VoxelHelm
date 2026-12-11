import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { backup, BACKUP_MANIFEST_FILE } from '../src/backup.js';
import { createRetentionQuarantine } from '../src/retention-quarantine.js';

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-retention-quarantine-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const serverRoot = path.join(root, 'server'), backupRoot = path.join(root, 'backups');
  await Promise.all([fs.mkdir(serverRoot), fs.mkdir(backupRoot)]);
  await fs.writeFile(path.join(serverRoot, 'world.dat'), 'world');
  for (const [name, day] of [['one', 1], ['two', 2], ['three', 3]]) {
    const dir = path.join(backupRoot, name);
    await backup(serverRoot, dir);
    const file = path.join(dir, BACKUP_MANIFEST_FILE), manifest = JSON.parse(await fs.readFile(file, 'utf8'));
    manifest.createdAt = `2026-01-0${day}T12:00:00Z`;
    await fs.writeFile(file, JSON.stringify(manifest));
  }
  const serverId = createHash('sha256').update(await fs.realpath(serverRoot)).digest('hex');
  const principal = { id: 'owner', grants: [{ role: 'administrator', serverId }] };
  let current = principal, now = 1000, checks = 0, revokeAt = Infinity;
  const service = createRetentionQuarantine({ clock: () => now, resolvePrincipal: async () => ++checks >= revokeAt ? null : current });
  const base = { principal, serverId, serverRoot, root: backupRoot };
  const policy = { keepLast: 1, daily: 0, weekly: 0, monthly: 0 };
  return { service, base, policy, backupRoot, setClock: value => { now = value; }, revoke: () => { current = null; }, revokeAfter: count => { checks = 0; revokeAt = count; } };
}

test('confirmed retention quarantines, recovers, and explicitly purges verified candidates', async t => {
  const f = await setup(t), preview = await f.service.preview({ ...f.base, policy: f.policy });
  assert.deepEqual(preview.candidates.map(item => item.name), ['two', 'one']);
  await assert.rejects(f.service.apply({ ...f.base, ticket: preview.ticket }), { code: 'CONFIRMATION_REQUIRED' });
  const result = await f.service.apply({ ...f.base, ticket: preview.ticket, confirmed: true });
  assert.deepEqual(result.moved, ['two', 'one']);
  assert.equal((await f.service.list(f.base))[0].snapshots.length, 2);
  assert.equal(await fs.readFile(path.join(f.backupRoot, 'three', 'world.dat'), 'utf8'), 'world');
  assert.deepEqual((await f.service.restore({ ...f.base, quarantineId: result.quarantineId, confirmed: true })).restored, ['two', 'one']);
  assert.deepEqual((await fs.readdir(f.backupRoot)).sort(), ['one', 'three', 'two']);
  const again = await f.service.preview({ ...f.base, policy: f.policy });
  const staged = await f.service.apply({ ...f.base, ticket: again.ticket, confirmed: true });
  await assert.rejects(f.service.purge({ ...f.base, quarantineId: staged.quarantineId }), { code: 'CONFIRMATION_REQUIRED' });
  assert.deepEqual((await f.service.purge({ ...f.base, quarantineId: staged.quarantineId, confirmed: true })).removed, ['two', 'one']);
  assert.deepEqual(await fs.readdir(f.backupRoot), ['three']);
});

test('expired, changed and revoked plans never delete a backup', async t => {
  const f = await setup(t);
  const expired = await f.service.preview({ ...f.base, policy: f.policy });
  f.setClock(expired.expiresAt);
  await assert.rejects(f.service.apply({ ...f.base, ticket: expired.ticket, confirmed: true }), { code: 'PLAN_EXPIRED' });
  const changed = await f.service.preview({ ...f.base, policy: f.policy });
  await fs.writeFile(path.join(f.backupRoot, 'one', 'world.dat'), 'tampered');
  await assert.rejects(f.service.apply({ ...f.base, ticket: changed.ticket, confirmed: true }), { code: 'PLAN_CHANGED' });
  assert.deepEqual((await fs.readdir(f.backupRoot)).sort(), ['one', 'three', 'two']);
  f.revoke();
  await assert.rejects(f.service.preview({ ...f.base, policy: f.policy }), { code: 'FORBIDDEN' });
});

test('revocation during quarantine restores already moved snapshots', async t => {
  const f = await setup(t), preview = await f.service.preview({ ...f.base, policy: f.policy });
  f.revokeAfter(3);
  await assert.rejects(f.service.apply({ ...f.base, ticket: preview.ticket, confirmed: true }), { code: 'FORBIDDEN' });
  assert.deepEqual((await fs.readdir(f.backupRoot)).sort(), ['one', 'three', 'two']);
});

test('purge protects the last verified backup and rejects overlapping roots', async t => {
  const f = await setup(t), preview = await f.service.preview({ ...f.base, policy: f.policy });
  const result = await f.service.apply({ ...f.base, ticket: preview.ticket, confirmed: true });
  await fs.rm(path.join(f.backupRoot, 'three'), { recursive: true });
  await assert.rejects(f.service.purge({ ...f.base, quarantineId: result.quarantineId, confirmed: true }), { code: 'LAST_BACKUP' });
  await assert.rejects(f.service.preview({ ...f.base, root: f.base.serverRoot, policy: f.policy }), { code: 'INVALID_ARGUMENT' });
  assert.equal((await f.service.list(f.base))[0].snapshots.length, 2);
});

test('recovery preserves the journal and remaining backups when a quarantined snapshot is missing', async t => {
  const f = await setup(t), preview = await f.service.preview({ ...f.base, policy: f.policy });
  const result = await f.service.apply({ ...f.base, ticket: preview.ticket, confirmed: true });
  await fs.rm(path.join(f.backupRoot, '.vh-retention-' + result.quarantineId, 'one'), { recursive: true });
  await assert.rejects(f.service.restore({ ...f.base, quarantineId: result.quarantineId, confirmed: true }), { code: 'RECOVERY_REQUIRED' });
  assert.deepEqual((await f.service.list(f.base))[0].snapshots, ['two']);
  assert.equal(await fs.readFile(path.join(f.backupRoot, '.vh-retention-' + result.quarantineId, 'two', 'world.dat'), 'utf8'), 'world');
});
