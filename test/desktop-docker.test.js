import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createDesktopDocker } from '../src/desktop-docker.js';

async function setup(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vh-docker-desktop-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const executable = path.join(root, process.platform === 'win32' ? 'docker.exe' : 'docker');
  await fs.writeFile(executable, 'controlled fixture', { mode: 0o700 });
  const server = path.join(root, 'server'), serverId = createHash('sha256').update(server).digest('hex'), containerId = 'a'.repeat(64);
  const actor = { id: 'operator', grants: [{ permission: 'container.manage', effect: 'allow', serverId }] };
  let current = actor, running = false;
  const calls = [];
  const service = createDesktopDocker({ selectedServer: () => server, resolvePrincipal: async id => current?.id === id ? current : null, runner: async (_file, args, options) => {
    calls.push({ args, options });
    if (args[0] === 'start') running = true;
    if (args[0] === 'stop') running = false;
    return { stdout: JSON.stringify([{ Id: containerId, State: { Running: running }, Mounts: [], HostConfig: { Privileged: false, Memory: 1024 ** 3, NanoCpus: 1e9, PidsLimit: 128, Devices: [], CapAdd: [] } }]) };
  } });
  return { service, executable, containerId, actor, calls, revoke: () => { current = null; } };
}

test('owner-approved pinned executable and container support scoped status and confirmed lifecycle', async t => {
  const f = await setup(t), preview = await f.service.preview({ executable: f.executable });
  assert.equal(preview.sha256, createHash('sha256').update('controlled fixture').digest('hex'));
  await assert.rejects(f.service.enroll({ executable: f.executable, sha256: preview.sha256, containerId: f.containerId }), { code: 'INVALID_CONFIG' });
  await f.service.enroll({ executable: f.executable, sha256: preview.sha256, containerId: f.containerId, confirmed: true });
  assert.equal((await f.service.info(f.actor)).configured, true);
  assert.equal((await f.service.manage({ operation: 'status' }, f.actor)).running, false);
  await assert.rejects(f.service.manage({ operation: 'start' }, f.actor), { code: 'CONFIRMATION_REQUIRED' });
  assert.equal((await f.service.manage({ operation: 'start', confirmed: true }, f.actor)).running, true);
  assert.equal((await f.service.manage({ operation: 'stop', confirmed: true }, f.actor)).running, false);
  assert.ok(f.calls.every(call => call.options.shell === false && call.options.env.DOCKER_HOST === undefined));
  await assert.rejects(f.service.remove({ confirmed: true }, f.actor), { code: 'FORBIDDEN' });
  await f.service.remove({ confirmed: true });
  assert.equal((await f.service.info()).configured, false);
});

test('changed executable and revoked credentials fail closed before invocation', async t => {
  const f = await setup(t), preview = await f.service.preview({ executable: f.executable });
  await f.service.enroll({ executable: f.executable, sha256: preview.sha256, containerId: f.containerId, confirmed: true });
  await fs.writeFile(f.executable, 'modified binary');
  await assert.rejects(f.service.manage({ operation: 'status' }, f.actor), { code: 'CONTAINER_OPERATION_FAILED' });
  assert.equal(f.calls.length, 0);
  f.revoke();
  await assert.rejects(f.service.info(f.actor), { code: 'FORBIDDEN' });
});

test('expected container ID prevents acting on a changed enrollment', async t => {
  const f = await setup(t), preview = await f.service.preview({ executable: f.executable });
  await f.service.enroll({ executable: f.executable, sha256: preview.sha256, containerId: f.containerId, confirmed: true });
  const other = 'b'.repeat(64);
  await assert.rejects(f.service.manage({ operation: 'start', confirmed: true, expectedContainerId: other }), { code: 'ENROLLMENT_CHANGED' });
  await assert.rejects(f.service.remove({ confirmed: true, expectedContainerId: other }), { code: 'ENROLLMENT_CHANGED' });
  await assert.rejects(f.service.manage({ operation: 'start', confirmed: true, expectedContainerId: f.containerId, expectedSha256: 'f'.repeat(64) }), { code: 'ENROLLMENT_CHANGED' });
  assert.equal(f.calls.length, 0);
  assert.equal((await f.service.info()).containerId, f.containerId);
});
