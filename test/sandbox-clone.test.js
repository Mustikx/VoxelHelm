import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createSandboxCloneService } from '../src/sandbox-clone.js';

const operator = { id: 'owner', grants: [{ role: 'operator', serverId: 'one' }] };
const viewer = { id: 'owner', grants: [{ role: 'viewer', serverId: 'one' }] };
const request = { principal: operator, serverId: 'one', serverJar: 'server.jar', cloneName: 'lab-1' };
async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-lab-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const serverRoot = path.join(root, 'server'), sandboxRoot = path.join(root, 'labs');
  await fs.mkdir(serverRoot); await fs.mkdir(sandboxRoot); await fs.mkdir(path.join(serverRoot, 'mods'));
  await fs.writeFile(path.join(serverRoot, 'server.jar'), 'server jar bytes');
  await fs.writeFile(path.join(serverRoot, 'mods', 'example+1.jar'), 'mod jar bytes');
  await fs.writeFile(path.join(serverRoot, 'eula.txt'), 'eula=true');
  await fs.writeFile(path.join(serverRoot, 'credentials.txt'), 'secret');
  await fs.mkdir(path.join(serverRoot, 'world')); await fs.writeFile(path.join(serverRoot, 'world', 'level.dat'), 'world');
  let current = operator;
  const clone = createSandboxCloneService({ resolveRoots: async () => ({ serverRoot, sandboxRoot }), resolvePrincipal: async () => current });
  return { serverRoot, sandboxRoot, clone, setPrincipal: p => { current = p; } };
}

test('clone copies and verifies only the selected JARs without EULA, credentials, or world data', async t => {
  const f = await setup(t), phases = [];
  const result = await f.clone(request, { onProgress: event => phases.push(event.phase) });
  assert.deepEqual((await fs.readdir(result.path)).sort(), ['mods', 'sandbox-manifest.json', 'server.jar']);
  assert.deepEqual(await fs.readdir(path.join(result.path, 'mods')), ['example+1.jar']);
  assert.equal(await fs.readFile(path.join(result.path, 'server.jar'), 'utf8'), 'server jar bytes');
  const manifest = JSON.parse(await fs.readFile(path.join(result.path, 'sandbox-manifest.json'), 'utf8'));
  assert.equal(manifest.files[0].sha256, createHash('sha256').update('server jar bytes').digest('hex'));
  assert.equal(phases.at(-1), 'completed');
  assert.equal(await fs.readFile(path.join(f.serverRoot, 'credentials.txt'), 'utf8'), 'secret');
  await assert.rejects(f.clone(request), { code: 'EEXIST' });
});

test('cancellation and permission revocation leave no clone or staging data', async t => {
  const f = await setup(t), controller = new AbortController();
  await assert.rejects(f.clone(request, { signal: controller.signal, onProgress: event => {
    if (event.phase === 'copying') controller.abort();
  } }), { code: 'CANCELLED' });
  assert.deepEqual(await fs.readdir(f.sandboxRoot), []);
  await assert.rejects(f.clone(request, { onProgress: event => {
    if (event.phase === 'verifying') f.setPrincipal(viewer);
  } }), { code: 'FORBIDDEN' });
  assert.deepEqual(await fs.readdir(f.sandboxRoot), []);
});

test('rejects traversal, changed files, unavailable permissions and overlapping roots', async t => {
  const f = await setup(t);
  await assert.rejects(f.clone({ ...request, cloneName: '../escape' }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(f.clone({ ...request, principal: viewer }), { code: 'FORBIDDEN' });
  const overlap = createSandboxCloneService({ resolveRoots: async () => ({ serverRoot: f.serverRoot, sandboxRoot: f.serverRoot }), resolvePrincipal: async () => operator });
  await assert.rejects(overlap(request), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(f.clone(request, { onProgress: event => {
    if (event.phase === 'copying' && event.completed === 0) writeFileSync(path.join(f.serverRoot, 'server.jar'), 'changed file');
  } }), { code: 'SOURCE_CHANGED' });
  assert.deepEqual(await fs.readdir(f.sandboxRoot), []);
});

test('rejects linked mod directories and JAR files', async t => {
  const f = await setup(t);
  await fs.rm(path.join(f.serverRoot, 'mods'), { recursive: true });
  try { await fs.symlink(f.sandboxRoot, path.join(f.serverRoot, 'mods'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Symlink privilege unavailable'); throw error; }
  await assert.rejects(f.clone(request), { code: 'INVALID_ARGUMENT' });
  assert.deepEqual(await fs.readdir(f.sandboxRoot), []);
});


test('rejects symlinked server JARs without reading their targets', async t => {
  const f = await setup(t);
  await fs.rm(path.join(f.serverRoot, 'server.jar'));
  try { await fs.symlink(path.join(f.serverRoot, 'credentials.txt'), path.join(f.serverRoot, 'server.jar'), 'file'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Symlink privilege unavailable'); throw error; }
  await assert.rejects(f.clone(request), { code: 'INVALID_ARGUMENT' });
  assert.deepEqual(await fs.readdir(f.sandboxRoot), []);
});
