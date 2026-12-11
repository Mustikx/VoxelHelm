import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, X509Certificate } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import tls from 'node:tls';
import { createDesktopPluginService } from '../src/desktop-plugin.js';

async function fixture(t, handler) {
  const cert = await readFile(new URL('./fixtures/plugin-test-cert.pem', import.meta.url));
  const key = await readFile(new URL('./fixtures/plugin-test-key.pem', import.meta.url));
  const fingerprint = new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase();
  const sockets = new Set();
  const server = tls.createServer({ cert, key }, socket => {
    sockets.add(socket); socket.once('close', () => sockets.delete(socket));
    let pending = '';
    socket.on('data', chunk => {
      pending += chunk.toString('utf8');
      while (pending.includes('\n')) {
        const at = pending.indexOf('\n'), frame = JSON.parse(pending.slice(0, at));
        pending = pending.slice(at + 1);
        handler(socket, frame);
      }
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); });
  return { port: server.address().port, fingerprint };
}
const selected = 'C:/voxelhelm/test-server';
const serverId = createHash('sha256').update(selected).digest('hex');
const manifest = { id: 'example', commands: [{ name: 'inspect', permission: 'server.read' }], events: [] };
async function waitFor(service, id) {
  for (let i = 0; i < 100; i++) { const job = service.status(id); if (job.status !== 'running') return job; await sleep(10); }
  throw Error('Plugin job did not finish');
}

test('a pinned TLS peer runs declared jobs and is disconnected cleanly', async t => {
  let invocations = 0;
  const peer = await fixture(t, (socket, frame) => {
    if (frame.type !== 'invoke') return;
    invocations++;
    socket.write(JSON.stringify({ type: 'progress', id: frame.id, value: { phase: 'working' } }) + '\n');
    socket.write(JSON.stringify({ type: 'result', id: frame.id, value: { received: frame.payload } }) + '\n');
  });
  const service = createDesktopPluginService({ selectedServer: () => selected, resolvePrincipal: () => null });
  t.after(() => service.shutdown());
  await assert.rejects(service.connect({ ...peer, fingerprint: '0'.repeat(64), manifest, confirmed: true }), { code: 'PLUGIN_IDENTITY_MISMATCH' });
  assert.deepEqual(service.list(), []);
  assert.equal(invocations, 0);
  assert.deepEqual(await service.connect({ ...peer, manifest, confirmed: true }), { pluginId: 'example', serverId });
  assert.throws(() => service.start({ pluginId: 'example', kind: 'command', operation: 'inspect', expectedConnectionId: 'stale' }), { code: 'PLUGIN_CHANGED' });
  const job = service.start({ pluginId: 'example', kind: 'command', operation: 'inspect', payload: { value: 42 } });
  const result = await waitFor(service, job.jobId);
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(result.result, { received: { value: 42 } });
  assert.deepEqual(result.progress, [{ phase: 'working' }]);
  assert.deepEqual(service.disconnect('example'), { ok: true });
  assert.deepEqual(service.list(), []);
  await service.connect({ ...peer, manifest, confirmed: true });
  await sleep(20);
  assert.equal(service.list()[0].pluginId, 'example');
});

test('cancellation signals the pinned peer and settles the job', async t => {
  let resolveStarted, resolveCancelled;
  const started = new Promise(resolve => { resolveStarted = resolve; });
  const cancelled = new Promise(resolve => { resolveCancelled = resolve; });
  const peer = await fixture(t, (_socket, frame) => { if (frame.type === 'invoke') resolveStarted(); if (frame.type === 'cancel') resolveCancelled(); });
  const service = createDesktopPluginService({ selectedServer: () => selected, resolvePrincipal: () => null });
  t.after(() => service.shutdown());
  await service.connect({ ...peer, manifest, confirmed: true });
  const job = service.start({ pluginId: 'example', kind: 'command', operation: 'inspect' });
  await started;
  assert.deepEqual(service.cancel(job.jobId), { accepted: true });
  await Promise.race([cancelled, sleep(2000, undefined, { ref: false }).then(() => { throw Error('Cancellation was not delivered'); })]);
  assert.equal((await waitFor(service, job.jobId)).status, 'cancelled');
});

test('scoped dispatch rechecks permissions and refuses revoked results', async t => {
  let reply, received;
  const arrived = new Promise(resolve => { received = resolve; });
  const peer = await fixture(t, (socket, frame) => {
    if (frame.type !== 'invoke') return;
    reply = () => socket.write(JSON.stringify({ type: 'result', id: frame.id, value: 'secret' }) + '\n');
    received();
  });
  const admin = { id: 'delegate', grants: [{ role: 'administrator', serverId }] };
  const limited = { id: 'limited', grants: [{ permission: 'plugin.manage', effect: 'allow', serverId }] };
  let current = admin;
  const service = createDesktopPluginService({ selectedServer: () => selected, resolvePrincipal: id => id === limited.id ? limited : current?.id === id ? current : null });
  t.after(() => service.shutdown());
  await service.connect({ ...peer, manifest, confirmed: true });
  assert.throws(() => service.start({ pluginId: 'example', kind: 'command', operation: 'inspect' }, limited), { code: 'FORBIDDEN' });
  const job = service.start({ pluginId: 'example', kind: 'command', operation: 'inspect' }, admin);
  await arrived;
  assert.throws(() => service.status(job.jobId, limited), { code: 'FORBIDDEN' });
  current = null;
  reply();
  const result = await waitFor(service, job.jobId);
  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'FORBIDDEN');
  assert.equal(result.result, null);
  assert.throws(() => service.status(job.jobId, admin), { code: 'FORBIDDEN' });
});

test('connection enrollment requires explicit owner confirmation and loopback port', async () => {
  const service = createDesktopPluginService({ selectedServer: () => selected, resolvePrincipal: () => null });
  assert.throws(() => service.list({ id: 'other' }), { code: 'FORBIDDEN' });
  await assert.rejects(service.connect({ port: 1, fingerprint: '0'.repeat(64), manifest }), { code: 'INVALID_INPUT' });
  await assert.rejects(service.connect({ port: 0, fingerprint: '0'.repeat(64), manifest, confirmed: true }), { code: 'INVALID_INPUT' });
  service.shutdown();
});
