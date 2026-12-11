import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMachineRegistry } from '../src/machine-registry.js';

const principal = { id: 'alice', grants: [{ permission: 'remote.manage', effect: 'allow', serverId: 'one' }] };
async function fixture(t, resolvePrincipal = async value => value) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-registry-'));
  if (process.platform !== 'win32') await fs.chmod(dir, 0o700);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, options: { stateDir: dir, resolvePrincipal } };
}

test('durably enrolls, lists and removes scoped machine identities', async t => {
  const { options } = await fixture(t);
  const registry = await openMachineRegistry(options);
  await registry.enroll(principal, { machineId: 'machine-1', serverId: 'one' });
  await assert.rejects(registry.list(principal, 'two'), { code: 'FORBIDDEN' });
  await assert.rejects(openMachineRegistry(options), { code: 'REGISTRY_LOCKED' });
  await registry.close();
  const reopened = await openMachineRegistry(options);
  assert.deepEqual(await reopened.list(principal, 'one'), [{ machineId: 'machine-1', serverId: 'one' }]);
  await reopened.remove(principal, 'one', 'machine-1');
  assert.deepEqual(await reopened.list(principal, 'one'), []);
  await reopened.close();
});

test('rejects credentials, commands, malformed identities and duplicate machines', async t => {
  const { options } = await fixture(t); const registry = await openMachineRegistry(options);
  for (const item of [{ machineId: 'm', serverId: 'one', token: 'secret' }, { machineId: 'm', serverId: 'one', command: 'echo' }, { machineId: '../m', serverId: 'one' }, { machineId: 'm', serverId: '*' }]) await assert.rejects(registry.enroll(principal, item), { code: 'INVALID_ARGUMENT' });
  await registry.enroll(principal, { machineId: 'm', serverId: 'one' });
  await assert.rejects(registry.enroll(principal, { machineId: 'm', serverId: 'one' }), { code: 'ALREADY_ENROLLED' });
  await registry.close();
});

test('revocation during enrollment fails closed without writing state', async t => {
  let calls = 0; const { options, dir } = await fixture(t, async () => ++calls === 1 ? principal : { id: 'alice', grants: [] });
  const registry = await openMachineRegistry(options);
  await assert.rejects(registry.enroll(principal, { machineId: 'm', serverId: 'one' }), { code: 'FORBIDDEN' });
  await assert.rejects(fs.stat(path.join(dir, 'machine-registry.json')), { code: 'ENOENT' });
  await registry.close();
});

test('corrupt state fails closed and releases lock', async t => {
  const { options, dir } = await fixture(t);
  await fs.writeFile(path.join(dir, 'machine-registry.json'), '{', { mode: 0o600 });
  await assert.rejects(openMachineRegistry(options), { code: 'CORRUPT_STATE' });
  await assert.rejects(fs.stat(path.join(dir, '.machine-registry.lock')), { code: 'ENOENT' });
});


test('revocation after staging preserves existing state and removes the temporary file', async t => {
  let calls = 0;
  const { options, dir } = await fixture(t, async () => ++calls < 3 ? principal : { id: 'alice', grants: [] });
  const before = JSON.stringify({ version: 1, machines: [] });
  await fs.writeFile(path.join(dir, 'machine-registry.json'), before, { mode: 0o600 });
  const registry = await openMachineRegistry(options);
  await assert.rejects(registry.enroll(principal, { machineId: 'm', serverId: 'one' }), { code: 'FORBIDDEN' });
  assert.equal(await fs.readFile(path.join(dir, 'machine-registry.json'), 'utf8'), before);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['.machine-registry.lock', 'machine-registry.json']);
  await registry.close();
});

test('rejects a registry file that grows between metadata inspection and opening', async t => {
  const { options, dir } = await fixture(t);
  const file = path.join(dir, 'machine-registry.json');
  await fs.writeFile(file, JSON.stringify({ version: 1, machines: [] }), { mode: 0o600 });
  const originalOpen = fs.open;
  fs.open = async (name, ...args) => {
    if (path.basename(name) === 'machine-registry.json' && typeof args[0] === 'number') await fs.appendFile(file, Buffer.alloc(1024 * 1024));
    return originalOpen.call(fs, name, ...args);
  };
  try { await assert.rejects(openMachineRegistry(options), { code: 'CORRUPT_STATE' }); }
  finally { fs.open = originalOpen; }
});



test('rejects a registry file replaced after inspection', async t => {
  const { options, dir } = await fixture(t);
  const file = path.join(dir, 'machine-registry.json');
  await fs.writeFile(file, JSON.stringify({ version: 1, machines: [] }), { mode: 0o600 });
  const originalOpen = fs.open;
  fs.open = async (name, ...args) => {
    if (path.basename(name) === 'machine-registry.json' && typeof args[0] === 'number') {
      await fs.rename(file, path.join(dir, 'old.json'));
      await fs.writeFile(file, JSON.stringify({ version: 1, machines: [] }), { mode: 0o600 });
    }
    return originalOpen.call(fs, name, ...args);
  };
  try { await assert.rejects(openMachineRegistry(options), { code: 'CORRUPT_STATE' }); }
  finally { fs.open = originalOpen; }
});
