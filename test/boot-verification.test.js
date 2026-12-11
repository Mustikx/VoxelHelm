import test from 'node:test';
import assert from 'node:assert/strict';
import { createBootVerification } from '../src/boot-verification.js';
import { createModIsolation } from '../src/mod-isolation.js';

const principal = { id: 'operator', grants: [{ role: 'operator', serverId: 'server' }] };
const revisionDigest = 'a'.repeat(64);
const request = { principal, serverId: 'server', revisionId: 'revision-1', revisionDigest };
const ready = { status: 'ready', ready: true, processRunning: true, revisionDigest };
const create = runner => createBootVerification({ runInVerifiedSandbox: runner, resolvePrincipal: async () => principal });

test('verifies explicit readiness bound to the requested immutable digest', async () => {
  let input;
  const result = await create(async args => { input = args; return ready; }).verify(request);
  assert.equal(result.status, 'verified'); assert.equal(result.revisionDigest, revisionDigest);
  assert.equal(input.revisionId, request.revisionId); assert.equal(input.revisionDigest, revisionDigest);
  assert.ok(input.signal instanceof AbortSignal);
});

test('treats missing or ambiguous readiness and mismatched revisions as inconclusive', async () => {
  for (const result of [undefined, {}, { ...ready, ready: undefined }, { ...ready, processRunning: false }, { ...ready, revisionDigest: 'b'.repeat(64) }, { ...ready, status: 'unknown' }]) {
    assert.equal((await create(async () => result).verify(request)).status, 'inconclusive');
  }
});

test('requires and rechecks server-scoped authorization', async () => {
  let calls = 0, checks = 0;
  const service = createBootVerification({ runInVerifiedSandbox: async () => { calls++; return ready; }, resolvePrincipal: async () => ++checks === 1 ? principal : { id: principal.id, grants: [] } });
  await assert.rejects(service.verify(request), { code: 'FORBIDDEN' }); assert.equal(calls, 1);
  await assert.rejects(create(async () => ready).verify({ ...request, serverId: 'other' }), { code: 'FORBIDDEN' });
});

test('times out and keeps the slot until an uncooperative backend settles', async () => {
  let release, entered, received;
  const started = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const pending = create(async ({ signal }) => { received = signal; entered(); await gate; return ready; }).verify({ ...request, timeoutMs: 15 });
  await started;
  assert.equal((await pending).reason, 'timeout'); assert.equal(received.aborted, true);
  await assert.rejects(create(async () => ready).verify(request), { code: 'BUSY' });
  const isolation = createModIsolation({ runInVerifiedSandbox: async () => 'pass', resolvePrincipal: async () => principal });
  await assert.rejects(isolation.isolate({ principal, serverId: 'server', mods: ['a'] }), { code: 'BUSY' });
  release(); await new Promise(resolve => setImmediate(resolve));
  assert.equal((await create(async () => ready).verify(request)).status, 'verified');
});

test('cancels and sanitizes dependency errors', async () => {
  const abort = new AbortController();
  const pending = create(async ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('secret')), { once: true }))).verify({ ...request, signal: abort.signal });
  await new Promise(resolve => setImmediate(resolve)); abort.abort();
  await assert.rejects(pending, { code: 'ABORTED' });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(create(async () => { throw new Error('secret'); }).verify(request), error => error.code === 'SANDBOX_FAILED' && !error.message.includes('secret'));
  await assert.rejects(createBootVerification({ runInVerifiedSandbox: async () => ready, resolvePrincipal: async () => { throw new Error('secret'); } }).verify(request), error => error.code === 'AUTHORIZATION_UNAVAILABLE' && !error.message.includes('secret'));
});

test('rejects invalid revision bindings and backend configuration', async () => {
  assert.throws(() => createBootVerification({}), { code: 'INVALID_ARGUMENT' });
  for (const revisionId of ['../revision', '-flag', 'a/b', 'a\n']) await assert.rejects(create(async () => ready).verify({ ...request, revisionId }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(create(async () => ready).verify({ ...request, revisionDigest: 'a'.repeat(63) }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(create(async () => ready).verify({ ...request, timeoutMs: 300_001 }), { code: 'INVALID_ARGUMENT' });
});


test('validates server IDs and isolates observer errors', async () => {
  const verifier = create(async () => ready);
  for (const serverId of [' * ', 'bad\nserver', 'bad\u0000server']) {
    await assert.rejects(verifier.verify({ ...request, serverId }), { code: 'INVALID_ARGUMENT' });
  }
  const phases = [];
  const result = await verifier.verify({ ...request, onProgress: ({ phase }) => {
    phases.push(phase);
    if (phase === 'authorizing') throw new Error('observer failed');
    return Promise.reject(new Error('observer rejected'));
  } });
  assert.equal(result.status, 'verified');
  assert.deepEqual(phases, ['authorizing', 'starting', 'checking']);
});
