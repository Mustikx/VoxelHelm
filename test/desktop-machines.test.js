import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { openDesktopMachines } from '../src/desktop-machines.js';

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vh-machines-desktop-')));
  const server = path.join(root, 'server'), stateDir = path.join(root, 'machines');
  const knownHostsFile = path.join(root, 'known_hosts'), identityFile = path.join(root, 'identity');
  await fs.mkdir(server);
  await fs.writeFile(knownHostsFile, 'host ssh-ed25519 test-key\n', { mode: 0o600 });
  await fs.writeFile(identityFile, 'PRIVATE TEST KEY', { mode: 0o600 });
  const serverId = createHash('sha256').update(server).digest('hex');
  const actor = { id: 'operator', grants: [{ permission: 'remote.manage', effect: 'allow', serverId }] };
  let current = actor;
  const calls = [];
  const options = { stateDir, selectedServer: () => server, resolvePrincipal: async id => current?.id === id ? current : null, execute: async (...args) => { calls.push(args); return 'active'; } };
  const service = await openDesktopMachines(options);
  t.after(async () => { await service.close().catch(() => {}); await fs.rm(root, { recursive: true, force: true }); });
  const data = { machineId: 'remote-one', host: 'example.invalid', user: 'minecraft', port: 22, service: 'minecraft.service', knownHostsFile, identityFile };
  return { root, stateDir, options, service, data, actor, calls, revoke: () => { current = null; } };
}

test('approved SSH identity and service persist and support scoped remote controls', async t => {
  const f = await fixture(t), preview = await f.service.preview(f.data);
  await assert.rejects(f.service.enroll({ ...f.data, ...preview }), { code: 'CONFIRMATION_REQUIRED' });
  await f.service.enroll({ ...f.data, ...preview, confirmed: true });
  const stored = await fs.readFile(path.join(f.stateDir, 'machine-registry.json'), 'utf8');
  assert.equal(stored.includes('PRIVATE TEST KEY'), false);
  await f.service.close();
  const reopened = await openDesktopMachines(f.options);
  const list = await reopened.list(f.actor);
  assert.equal(list[0].machineId, 'remote-one');
  assert.equal('identityFile' in list[0], false);
  await assert.rejects(reopened.enroll({ ...f.data, ...preview, confirmed: true }, f.actor), { code: 'FORBIDDEN' });
  await assert.rejects(reopened.manage({ machineId: 'remote-one', operation: 'start' }, f.actor), { code: 'CONFIRMATION_REQUIRED' });
  assert.equal((await reopened.manage({ machineId: 'remote-one', operation: 'status' }, f.actor)).output, 'active');
  assert.equal((await reopened.manage({ machineId: 'remote-one', operation: 'start', confirmed: true }, f.actor)).output, 'active');
  const [program, args] = f.calls[0];
  assert.equal(program, 'ssh');
  assert.ok(args.includes('-oStrictHostKeyChecking=yes'));
  assert.ok(args.includes('-oForwardAgent=no'));
  assert.deepEqual(args.slice(-4), ['show', '--property=LoadState,ActiveState,SubState', '--', 'minecraft.service']);
  await reopened.close();
});

test('changed host keys, revoked grants and unapproved targets fail before SSH', async t => {
  const f = await fixture(t);
  await assert.rejects(f.service.preview({ ...f.data, host: 'host;bad' }), { code: 'INVALID_ARGUMENT' });
  const preview = await f.service.preview(f.data);
  await f.service.enroll({ ...f.data, ...preview, confirmed: true });
  await fs.writeFile(f.data.knownHostsFile, 'changed host key\n');
  await assert.rejects(f.service.manage({ machineId: 'remote-one', operation: 'status' }, f.actor), { code: 'SSH_CONFIG_CHANGED' });
  assert.equal(f.calls.length, 0);
  f.revoke();
  await assert.rejects(f.service.list(f.actor), { code: 'FORBIDDEN' });
});

test('profile digest rejects stale remote operations and removal', async t => {
  const f = await fixture(t), preview = await f.service.preview(f.data);
  await f.service.enroll({ ...f.data, ...preview, confirmed: true });
  const [profile] = await f.service.list(f.actor);
  assert.match(profile.profileDigest, /^[a-f0-9]{64}$/);
  await assert.rejects(f.service.manage({ machineId: f.data.machineId, operation: 'start', confirmed: true, expectedProfileDigest: 'f'.repeat(64) }, f.actor), { code: 'PROFILE_CHANGED' });
  await assert.rejects(f.service.remove({ machineId: f.data.machineId, confirmed: true, expectedProfileDigest: 'f'.repeat(64) }), { code: 'PROFILE_CHANGED' });
  assert.equal(f.calls.length, 0);
  assert.equal((await f.service.list(f.actor)).length, 1);
});
