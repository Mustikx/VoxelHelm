import test from 'node:test';
import assert from 'node:assert/strict';
import { createPluginHost } from '../src/plugin-sdk.js';

const admin = { id: 'admin', grants: [{ role: 'administrator', serverId: 'one' }] };
const viewer = { id: 'viewer', grants: [{ role: 'viewer', serverId: 'one' }] };
const manifest = { id: 'example', commands: [{ name: 'start', permission: 'server.start' }], events: [{ name: 'status', permission: 'server.read' }] };
const request = { principal: admin, serverId: 'one', pluginId: 'example', kind: 'command', operation: 'start' };
const resolvePrincipal = ({ principal }) => principal;

test('declared commands and events dispatch with scoped permissions and cloned JSON', async () => {
  const host = createPluginHost({ resolvePrincipal });
  const progress = [];
  host.register({ principal: admin, serverId: 'one', manifest, transport: { invoke({ kind, payload, progress }) { payload.changed = true; progress({ step: 1 }); return { kind, payload }; } } });
  const input = { value: 2 };
  assert.deepEqual(await host.dispatch({ ...request, payload: input, onProgress: p => progress.push(p) }), { kind: 'command', payload: { value: 2, changed: true } });
  assert.deepEqual(input, { value: 2 });
  assert.deepEqual(progress, [{ step: 1 }]);
  assert.equal((await host.dispatch({ ...request, principal: viewer, kind: 'event', operation: 'status', payload: {} })).kind, 'event');
  await assert.rejects(host.dispatch({ ...request, principal: viewer }), { code: 'FORBIDDEN' });
  await assert.rejects(host.dispatch({ ...request, serverId: 'two' }), { code: 'NOT_FOUND' });
  await assert.rejects(host.dispatch({ ...request, operation: 'unknown' }), { code: 'NOT_FOUND' });
  host.unregister({ principal: admin, serverId: 'one', pluginId: 'example' });
  await assert.rejects(host.dispatch(request), { code: 'NOT_FOUND' });
});

test('registration and data boundaries fail closed', async () => {
  const host = createPluginHost({ resolvePrincipal });
  const transport = { invoke: () => null };
  assert.throws(() => host.register({ principal: viewer, serverId: 'one', manifest, transport }), { code: 'FORBIDDEN' });
  assert.throws(() => host.register({ principal: admin, serverId: 'one', manifest: { id: '../bad' }, transport }), { code: 'INVALID_INPUT' });
  assert.throws(() => host.register({ principal: admin, serverId: 'one', manifest: { ...manifest, commands: [...manifest.commands, ...manifest.commands] }, transport }), { code: 'INVALID_INPUT' });
  host.register({ principal: admin, serverId: 'one', manifest, transport });
  assert.throws(() => host.register({ principal: admin, serverId: 'one', manifest, transport }), { code: 'CONFLICT' });
  await assert.rejects(host.dispatch({ ...request, payload: 'x'.repeat(65536) }), { code: 'INVALID_INPUT' });
  await assert.rejects(host.dispatch({ ...request, payload: 1n }), { code: 'INVALID_INPUT' });
});

test('timeout and cancellation abort the transport and ignore late progress', async () => {
  const host = createPluginHost({ resolvePrincipal, timeoutMs: 15 });
  let adapterSignal, report;
  host.register({ principal: admin, serverId: 'one', manifest, transport: { invoke({ signal, progress }) { adapterSignal = signal; report = progress; return new Promise(() => {}); } } });
  const progress = [];
  await assert.rejects(host.dispatch({ ...request, onProgress: p => progress.push(p) }), { code: 'TIMEOUT' });
  assert.equal(adapterSignal.aborted, true);
  report({ late: true });
  assert.deepEqual(progress, []);
  const controller = new AbortController();
  const pending = host.dispatch({ ...request, signal: controller.signal });
  await Promise.resolve();
  controller.abort();
  await assert.rejects(pending, { code: 'CANCELLED' });
  assert.equal(adapterSignal.aborted, true);
});

test('adapter errors and invalid results propagate, and active calls are bounded', async () => {
  const host = createPluginHost({ resolvePrincipal, timeoutMs: 20 });
  let mode = 'error';
  host.register({ principal: admin, serverId: 'one', manifest, transport: { invoke() { if (mode === 'error') throw new Error('adapter failed'); if (mode === 'invalid') return 1n; return new Promise(() => {}); } } });
  await assert.rejects(host.dispatch(request), { code: 'PLUGIN_FAILED', message: 'Plugin operation failed' });
  mode = 'invalid';
  await assert.rejects(host.dispatch(request), { code: 'INVALID_INPUT' });
  mode = 'hang';
  const pending = Array.from({ length: 32 }, () => host.dispatch(request));
  await assert.rejects(host.dispatch(request), { code: 'LIMIT' });
  await Promise.all(pending.map(p => assert.rejects(p, { code: 'TIMEOUT' })));
  await assert.rejects(host.dispatch(request), { code: 'LIMIT' });
});

test('server IDs are concrete and bounded for every operation', async () => {
  const host = createPluginHost({ resolvePrincipal });
  const transport = { invoke: () => null };
  host.register({ principal: admin, serverId: 'one', manifest, transport });
  for (const serverId of ['', ' ', '*', 'x'.repeat(129), 'bad\nserver']) {
    assert.throws(() => host.register({ principal: admin, serverId, manifest: { id: 'other' }, transport }), { code: 'INVALID_INPUT' });
    assert.throws(() => host.unregister({ principal: admin, serverId, pluginId: 'example' }), { code: 'INVALID_INPUT' });
    await assert.rejects(host.dispatch({ ...request, serverId }), { code: 'INVALID_INPUT' });
  }
});

test('live grants are resolved for each dispatch and revoked grants prevent invocation', async () => {
  let current = admin, calls = 0;
  const host = createPluginHost({ resolvePrincipal: () => current });
  host.register({ principal: admin, serverId: 'one', manifest, transport: { invoke() { calls++; return null; } } });
  await host.dispatch(request);
  current = viewer;
  await assert.rejects(host.dispatch(request), { code: 'FORBIDDEN' });
  assert.equal(calls, 1);
  assert.throws(() => createPluginHost(), { code: 'INVALID_INPUT' });
});

test('throwing and asynchronously rejecting progress observers do not affect invocation', async () => {
  const host = createPluginHost({ resolvePrincipal });
  host.register({ principal: admin, serverId: 'one', manifest, transport: { invoke({ progress }) { progress({ step: 1 }); return 'ok'; } } });
  assert.equal(await host.dispatch({ ...request, onProgress() { throw new Error('observer'); } }), 'ok');
  assert.equal(await host.dispatch({ ...request, onProgress: async () => { throw new Error('observer'); } }), 'ok');
});

test('all operations reject substituted identities and stale management grants', async () => {
  let current = admin;
  const host = createPluginHost({ resolvePrincipal: () => current });
  const transport = { invoke: () => null };
  host.register({ principal: admin, serverId: 'one', manifest, transport });
  current = { id: 'admin', grants: [] };
  assert.throws(() => host.register({ principal: admin, serverId: 'one', manifest: { id: 'other' }, transport }), { code: 'FORBIDDEN' });
  assert.throws(() => host.unregister({ principal: admin, serverId: 'one', pluginId: 'example' }), { code: 'FORBIDDEN' });
  await assert.rejects(host.dispatch(request), { code: 'FORBIDDEN' });
  current = admin;
  const imposter = { id: 'imposter', grants: [] };
  assert.throws(() => host.register({ principal: imposter, serverId: 'one', manifest: { id: 'other' }, transport }), { code: 'FORBIDDEN' });
  assert.throws(() => host.unregister({ principal: imposter, serverId: 'one', pluginId: 'example' }), { code: 'FORBIDDEN' });
  await assert.rejects(host.dispatch({ ...request, principal: imposter }), { code: 'FORBIDDEN' });
});

test('resolver failures do not expose sensitive details', () => {
  const host = createPluginHost({ resolvePrincipal() { throw new Error('secret'); } });
  assert.throws(() => host.register({ principal: admin, serverId: 'one', manifest, transport: { invoke: () => null } }),
    { code: 'AUTHORIZATION_UNAVAILABLE', message: 'Authorization unavailable' });
});
