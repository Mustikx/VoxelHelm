import test from 'node:test';
import assert from 'node:assert/strict';
import { createDockerManager } from '../src/docker-manager.js';

const id = 'a'.repeat(64);
const principal = { id: 'admin', grants: [{ permission: 'container.manage', effect: 'allow', serverId: 'one' }] };
const details = () => ({ Id: id, State: { Running: false }, Mounts: [], HostConfig: { Privileged: false, Memory: 1024 ** 3, NanoCpus: 1e9, PidsLimit: 128, Devices: [], CapAdd: [] } });
function setup(container = details()) {
  const calls = [];
  const manager = createDockerManager({ executable: process.execPath, containers: [{ serverId: 'one', containerId: id, trusted: true }], resolvePrincipal: async value => value, runner: async (...args) => {
    calls.push(args);
    return { stdout: JSON.stringify([container]) };
  } });
  return { manager, calls };
}

test('authorized operations only use fixed commands and immutable enrolled IDs', async () => {
  const { manager, calls } = setup();
  assert.deepEqual(await manager.manage(principal, 'one', 'status'), { containerId: id, running: false });
  assert.equal((await manager.manage(principal, 'one', 'start')).running, false);
  assert.equal((await manager.manage(principal, 'one', 'stop')).running, false);
  assert.deepEqual(calls.map(call => call[1]), [['inspect', '--type', 'container', id], ['inspect', '--type', 'container', id], ['start', id], ['inspect', '--type', 'container', id], ['inspect', '--type', 'container', id], ['stop', '--time', '5', id], ['inspect', '--type', 'container', id]]);
  for (const [, , options] of calls) {
    assert.equal(options.shell, false);
    assert.equal(options.timeout, 10000);
    assert.equal(options.maxBuffer, 1024 * 1024);
    assert.equal(options.env.DOCKER_HOST, undefined);
  }
});

test('authorization and enrollment fail closed before invoking Docker', async () => {
  const { manager, calls } = setup();
  await assert.rejects(manager.manage(null, 'one', 'start'), { code: 'FORBIDDEN' });
  await assert.rejects(manager.manage(principal, 'two', 'start'), { code: 'FORBIDDEN' });
  await assert.rejects(manager.manage(principal, 'one', 'exec'));
  assert.equal(calls.length, 0);
  assert.throws(() => createDockerManager({ executable: 'docker', containers: [] }));
  assert.throws(() => createDockerManager({ executable: process.execPath, containers: [{ serverId: 'one', containerId: '--privileged', trusted: true }], resolvePrincipal: async value => value }));
  assert.throws(() => createDockerManager({ executable: process.execPath, containers: [{ serverId: 'one', containerId: id }], resolvePrincipal: async value => value }));
});

test('start rejects unsafe or incompletely inspected containers', async () => {
  for (const mutate of [
    c => { c.HostConfig.Privileged = true; }, c => { c.HostConfig.Memory = 0; },
    c => { c.HostConfig.NanoCpus = 5e9; }, c => { c.HostConfig.PidsLimit = -1; },
    c => { c.Mounts = [{ Source: '/var/run/docker.sock' }]; }, c => { c.HostConfig.Devices = [{}]; },
    c => { delete c.Mounts; }, c => { c.Id = 'b'.repeat(64); },
    c => { c.HostConfig.CapAdd = {}; }, c => { delete c.HostConfig.Devices; },
    c => { c.HostConfig.NanoCpus = '1000000000'; }, c => { c.HostConfig.Memory = 1.5; },
  ]) {
    const c = details(); mutate(c);
    const { manager, calls } = setup(c);
    await assert.rejects(manager.manage(principal, 'one', 'start'));
    assert.equal(calls.length, 1);
  }
});

test('runner errors do not leak daemon output or credentials', async () => {
  const manager = createDockerManager({ executable: process.execPath, containers: [{ serverId: 'one', containerId: id, trusted: true }], resolvePrincipal: async value => value, runner: async () => { throw new Error('secret'); } });
  await assert.rejects(manager.manage(principal, 'one', 'status'), { code: 'CONTAINER_OPERATION_FAILED', message: 'Container operation failed' });
});


test('revoked authorization blocks a state change after inspection', async () => {
  let resolutions = 0;
  const calls = [];
  const manager = createDockerManager({ executable: process.execPath, containers: [{ serverId: 'one', containerId: id, trusted: true }],
    resolvePrincipal: async () => ++resolutions === 1 ? principal : { id: 'admin', grants: [] },
    runner: async (...args) => { calls.push(args); return { stdout: JSON.stringify([details()]) }; } });
  await assert.rejects(manager.manage(principal, 'one', 'start'), { code: 'FORBIDDEN' });
  assert.deepEqual(calls.map(call => call[1][0]), ['inspect']);
});

test('a successful start that exits immediately reports the observed stopped state', async () => {
  const { manager } = setup();
  assert.deepEqual(await manager.manage(principal, 'one', 'start'), { containerId: id, running: false });
});


test('resolver cannot substitute another authorized identity or grant an initially unauthorized caller', async () => {
  let calls = 0;
  const manager = createDockerManager({ executable: process.execPath, containers: [{ serverId: 'one', containerId: id, trusted: true }],
    resolvePrincipal: async () => ({ id: 'other-admin', grants: [{ role: 'administrator', serverId: '*' }] }),
    runner: async () => { calls++; return { stdout: JSON.stringify([details()]) }; } });
  await assert.rejects(manager.manage(principal, 'one', 'start'), { code: 'FORBIDDEN' });
  await assert.rejects(manager.manage({ id: 'other-admin', grants: [] }, 'one', 'start'), { code: 'FORBIDDEN' });
  assert.equal(calls, 0);
});


test('enrollment rejects ambiguous or unsafe server scopes and duplicate container IDs', () => {
  const make = containers => createDockerManager({ executable: process.execPath, containers, resolvePrincipal: async value => value });
  for (const serverId of ['', '  ', '*', 'abc*', 'a\n', 'a\u007f', 'a'.repeat(129)]) {
    assert.throws(() => make([{ serverId, containerId: id, trusted: true }]), { code: 'INVALID_CONFIG' });
  }
  assert.throws(() => make([{ serverId: 'one', containerId: id, trusted: true }, { serverId: 'two', containerId: id, trusted: true }]), { code: 'INVALID_CONFIG' });
});


test('constructor rejects missing configuration and batch executables with stable errors', () => {
  for (const config of [undefined, null]) assert.throws(() => createDockerManager(config), { code: 'INVALID_CONFIG' });
  for (const extension of ['cmd', 'BAT']) {
    assert.throws(() => createDockerManager({ executable: `${process.execPath}.${extension}`, containers: [], resolvePrincipal: async value => value }), { code: 'INVALID_CONFIG' });
  }
});

test('accepts Docker null device and capability lists with a valid quota', async () => {
  const c = details();
  Object.assign(c.HostConfig, { Devices: null, CapAdd: null, NanoCpus: 0, CpuQuota: 200000, CpuPeriod: 100000 });
  assert.equal((await setup(c).manager.manage(principal, 'one', 'start')).containerId, id);
});
