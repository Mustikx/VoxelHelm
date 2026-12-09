import test from 'node:test';
import assert from 'node:assert/strict';
import { createModIsolation } from '../src/mod-isolation.js';

const principal = { id: 'operator', grants: [{ role: 'operator', serverId: 'server' }] };
const request = { principal, serverId: 'server', mods: ['a', 'b', 'c'] };
const service = runner => createModIsolation({ runInVerifiedSandbox: runner, resolvePrincipal: async () => principal });

test('isolates a single cause using deterministic sandbox observations', async () => {
  const seen = [];
  const result = await service(async ({ mods }) => { seen.push(mods); return mods.includes('b') ? 'fail' : 'pass'; }).isolate(request);
  assert.equal(result.status, 'isolated'); assert.equal(result.mod, 'b'); assert.equal(result.runs, 16); assert.equal(seen.length, 16);
});

test('reports interactions, multiple causes, non-monotonic and inconsistent observations', async () => {
  const cases = [
    [mods => mods.includes('a') && mods.includes('b'), 'multiple causes or mod interaction'],
    [mods => mods.includes('a') || mods.includes('b'), 'multiple causes or mod interaction'],
    [mods => mods.includes('a') && !mods.includes('b'), 'non-monotonic failure'],
  ];
  for (const [predicate, reason] of cases) {
    const result = await service(async ({ mods }) => predicate(mods) ? 'fail' : 'pass').isolate(request);
    assert.equal(result.status, 'inconclusive'); assert.equal(result.reason, reason);
  }
  let count = 0;
  assert.equal((await service(async () => ++count % 2 ? 'pass' : 'fail').isolate(request)).reason, 'inconsistent sandbox results');
});

test('requires authorization, checks revocation and propagates cancellation', async () => {
  let calls = 0;
  const denied = createModIsolation({ runInVerifiedSandbox: async () => { calls++; }, resolvePrincipal: async () => ({ id: principal.id, grants: [] }) });
  await assert.rejects(denied.isolate(request), { code: 'FORBIDDEN' }); assert.equal(calls, 0);
  await assert.rejects(service(async () => 'pass').isolate({ ...request, serverId: 'other' }), { code: 'FORBIDDEN' });
  const controller = new AbortController();
  await assert.rejects(service(async () => { controller.abort(); return 'pass'; }).isolate({ ...request, signal: controller.signal }), { code: 'ABORTED' });
});

test('allows only one active run across service instances', async () => {
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const first = service(async () => { entered(); await gate; return 'pass'; }).isolate(request);
  await started;
  await assert.rejects(service(async () => 'pass').isolate(request), { code: 'BUSY' });
  release(); assert.equal((await first).reason, 'failure not reproduced');
});

test('bounds inputs and treats missing sandbox outcomes as inconclusive', async () => {
  assert.throws(() => createModIsolation({}), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(service(async () => 'pass').isolate({ ...request, mods: Array.from({ length: 9 }, (_, i) => String(i)) }), { code: 'INVALID_ARGUMENT' });
  assert.equal((await service(async () => undefined).isolate(request)).reason, 'sandbox result unavailable');
});


test('stops at the run budget and reports progress without claiming isolation', async () => {
  const progress = []; let calls = 0;
  const result = await service(async ({ mods }) => { calls++; return mods.includes('a') ? 'fail' : 'pass'; })
    .isolate({ ...request, maxRuns: 5, onProgress: p => progress.push(p) });
  assert.deepEqual(result, { status: 'inconclusive', reason: 'run budget exhausted', runs: 0 });
  assert.equal(calls, 0);
  assert.deepEqual(progress, []);
  const completed = await service(async ({ mods }) => mods.includes('a') ? 'fail' : 'pass')
    .isolate({ ...request, maxRuns: 16, onProgress: p => progress.push(p) });
  assert.equal(completed.status, 'isolated');
  assert.deepEqual(progress.map(p => p.runs), Array.from({ length: 16 }, (_, i) => i + 1));
  assert.deepEqual(progress[15], { runs: 16, maxRuns: 16, totalRuns: 16 });
  const defaultBudget = await service(async () => 'pass').isolate({ ...request, mods: ['a', 'b', 'c', 'd', 'e'] });
  assert.equal(defaultBudget.reason, 'run budget exhausted'); assert.equal(defaultBudget.runs, 0);
  await assert.rejects(service(async () => 'pass').isolate({ ...request, maxRuns: 513 }), { code: 'INVALID_ARGUMENT' });
});

test('stops before the next run when access is revoked', async () => {
  let calls = 0;
  const isolation = createModIsolation({
    runInVerifiedSandbox: async () => { calls++; return 'pass'; },
    resolvePrincipal: async () => calls ? { id: principal.id, grants: [] } : principal,
  });
  await assert.rejects(isolation.isolate(request), { code: 'FORBIDDEN' });
  assert.equal(calls, 1);
});


test('ignores thrown and rejected progress notifications', async () => {
  let notifications = 0;
  const result = await service(async ({ mods }) => mods.includes('a') ? 'fail' : 'pass').isolate({
    ...request,
    onProgress: () => {
      notifications++;
      if (notifications % 2) throw new Error('observer failed');
      return Promise.reject(new Error('observer rejected'));
    },
  });
  assert.equal(result.status, 'isolated');
  assert.equal(notifications, 16);
});


test('rejects unsafe mod identifiers before invoking the backend', async () => {
  let calls = 0;
  const isolation = service(async () => { calls++; return 'pass'; });
  for (const mod of ['../evil', 'a/evil', 'a\\evil', '-option', '.hidden', 'a..b', 'a\n', 'a b', 'a;cmd', 'é', 'x'.repeat(257)]) {
    await assert.rejects(isolation.isolate({ ...request, mods: [mod] }), { code: 'INVALID_ARGUMENT' });
  }
  assert.equal(calls, 0);
  const result = await isolation.isolate({ ...request, mods: ['mod.name_1+build-2'] });
  assert.equal(result.reason, 'failure not reproduced');
});


test('sanitizes dependency failures and preserves cancellation', async () => {
  const secret = 'sensitive backend details';
  const rejectSecret = async () => { throw new Error(secret); };
  const auth = createModIsolation({ runInVerifiedSandbox: async () => 'pass', resolvePrincipal: rejectSecret });
  await assert.rejects(auth.isolate(request), error => error.code === 'AUTHORIZATION_UNAVAILABLE' && !error.message.includes(secret));
  await assert.rejects(service(rejectSecret).isolate(request), error => error.code === 'SANDBOX_FAILED' && !error.message.includes(secret));
  const controller = new AbortController();
  await assert.rejects(service(async () => { controller.abort(); throw new Error(secret); }).isolate({ ...request, signal: controller.signal }), { code: 'ABORTED' });
});

test('rejects malformed signals and wildcard server targets', async () => {
  const isolation = service(async () => 'pass');
  await assert.rejects(isolation.isolate({ ...request, signal: 'bad' }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(isolation.isolate({ ...request, serverId: ' * ' }), { code: 'INVALID_ARGUMENT' });
});
