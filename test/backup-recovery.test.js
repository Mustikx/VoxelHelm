import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { backup } from '../src/backup.js';
import { createBackupRecovery } from '../src/backup-recovery.js';

const admin = { id: 'owner', grants: [{ role: 'administrator', serverId: 'one' }] };
const viewer = { id: 'viewer', grants: [{ role: 'viewer', serverId: 'one' }] };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-recover-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'server'), backupRoot = path.join(root, 'backups'), recoveryRoot = path.join(root, 'recovered');
  await Promise.all([fs.mkdir(source), fs.mkdir(backupRoot), fs.mkdir(recoveryRoot)]);
  await fs.writeFile(path.join(source, 'world.dat'), 'protected world');
  await backup(source, path.join(backupRoot, 'snapshot'));
  let current = admin;
  const recover = createBackupRecovery({ resolveServerPaths: async () => ({ serverRoot: source, backupRoot, recoveryRoot }), resolvePrincipal: async () => current });
  return { root, source, backupRoot, recoveryRoot, recover, setPrincipal: value => { current = value; } };
}
const request = { principal: admin, serverId: 'one', snapshotName: 'snapshot', destinationName: 'restored' };

test('authorized recovery verifies, stages, promotes and preserves the source backup', async t => {
  const f = await fixture(t), phases = [];
  const result = await f.recover(request, { onProgress: event => phases.push(event.phase) });
  assert.equal(await fs.readFile(path.join(result.destination, 'world.dat'), 'utf8'), 'protected world');
  assert.equal(await fs.readFile(path.join(f.backupRoot, 'snapshot', 'world.dat'), 'utf8'), 'protected world');
  assert.deepEqual(phases, ['verifying', 'copying', 'verifying-copy', 'promoting', 'completed']);
  await assert.rejects(f.recover(request), { code: 'EEXIST' });
  assert.equal(await fs.readFile(path.join(result.destination, 'world.dat'), 'utf8'), 'protected world');
});

test('cancellation and revoked permission discard staged recovery', async t => {
  const f = await fixture(t), controller = new AbortController(), phases = [];
  await assert.rejects(f.recover(request, { signal: controller.signal, onProgress: event => {
    phases.push(event.phase); if (event.phase === 'copying') controller.abort();
  } }), { code: 'CANCELLED' });
  assert.equal(phases.at(-1), 'cancelled');
  assert.deepEqual(await fs.readdir(f.recoveryRoot), []);
  await assert.rejects(f.recover(request, { onProgress: event => {
    if (event.phase === 'verifying-copy') f.setPrincipal(viewer);
  } }), { code: 'FORBIDDEN' });
  assert.deepEqual(await fs.readdir(f.recoveryRoot), []);
});

test('invalid, unverified, tampered and unauthorized inputs are rejected', async t => {
  const f = await fixture(t);
  await assert.rejects(f.recover({ ...request, principal: viewer }), { code: 'FORBIDDEN' });
  await assert.rejects(f.recover(null), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(f.recover({ ...request, serverId: '*' }), { code: 'INVALID_ARGUMENT' });
  const unsafe = createBackupRecovery({ resolveServerPaths: async () => ({ serverRoot: f.source, backupRoot: f.backupRoot, recoveryRoot: f.source }), resolvePrincipal: async () => admin });
  await assert.rejects(unsafe(request), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(f.recover({ ...request, snapshotName: '../snapshot' }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(f.recover({ ...request, destinationName: 'NUL.txt' }), { code: 'INVALID_ARGUMENT' });
  await fs.mkdir(path.join(f.backupRoot, 'legacy'));
  await fs.writeFile(path.join(f.backupRoot, 'legacy', 'world.dat'), 'legacy');
  await assert.rejects(f.recover({ ...request, snapshotName: 'legacy' }), { code: 'NOT_VERIFIED' });
  await fs.writeFile(path.join(f.backupRoot, 'snapshot', 'world.dat'), 'tampered');
  await assert.rejects(f.recover(request), { code: 'RECOVERY_FAILED' });
  assert.deepEqual(await fs.readdir(f.recoveryRoot), []);
});

test('snapshot symlinks cannot escape the configured backup root', async t => {
  const f = await fixture(t);
  try { await fs.symlink(f.source, path.join(f.backupRoot, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Symlink privilege unavailable'); throw error; }
  await assert.rejects(f.recover({ ...request, snapshotName: 'linked' }), { code: 'INVALID_ARGUMENT' });
  assert.deepEqual(await fs.readdir(f.recoveryRoot), []);
});

test('concurrent recoveries to one destination use an exclusive lock', async t => {
  const f = await fixture(t);
  let entered, release;
  const atPromotion = new Promise(resolve => { entered = resolve; });
  const continuePromotion = new Promise(resolve => { release = resolve; });
  let checks = 0;
  const recover = createBackupRecovery({ resolveServerPaths: async () => ({ serverRoot: f.source, backupRoot: f.backupRoot, recoveryRoot: f.recoveryRoot }), resolvePrincipal: async () => {
    if (++checks === 2) { entered(); await continuePromotion; }
    return admin;
  } });
  const first = recover(request);
  await atPromotion;
  try { await assert.rejects(recover(request), { code: 'RECOVERY_BUSY' }); } finally { release(); }
  await first;
  assert.deepEqual(await fs.readdir(f.recoveryRoot), ['restored']);
});

test('an existing recovery lock is preserved and fails closed', async t => {
  const f = await fixture(t);
  const key = process.platform === 'win32' ? request.destinationName.toLowerCase() : request.destinationName;
  const name = '.vh-recovery-' + createHash('sha256').update(key).digest('hex') + '.lock';
  const lock = path.join(f.recoveryRoot, name);
  await fs.writeFile(lock, 'existing lock');
  await assert.rejects(f.recover(request), { code: 'RECOVERY_BUSY' });
  assert.equal(await fs.readFile(lock, 'utf8'), 'existing lock');
});
