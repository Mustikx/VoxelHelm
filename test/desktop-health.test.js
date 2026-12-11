import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDesktopHealth } from '../src/desktop-health.js';

const viewer = { id: 'reader', grants: [{ role: 'viewer', serverId: 'one' }] };

test('monitors selected server transitions, scopes history, and clears it on selection change', async t => {
  let state = 'stopped';
  const service = createDesktopHealth({ intervalMs: 1000, sample: async () => ({ state }) });
  t.after(() => service.shutdown());
  await service.select('one');
  await sleep(10);
  assert.equal(service.read(viewer).health.status, 'stopped');
  state = 'crashed';
  await sleep(1100);
  const snapshot = service.read(viewer);
  assert.deepEqual(snapshot.events.map(event => event.current.status), ['stopped', 'critical']);
  snapshot.events[0].current.reasons.push('changed');
  assert.deepEqual(service.read(viewer).events[0].current.reasons, []);
  await service.select('two');
  assert.throws(() => service.read(viewer), { code: 'FORBIDDEN' });
  await sleep(10);
  assert.equal(service.read().events.length, 1);
  assert.equal(service.read().events[0].serverId, 'two');
});

test('shutdown interrupts an in-flight sampler and prevents later selection', async () => {
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const service = createDesktopHealth({ sample: (_id, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Error('aborted')), { once: true });
    entered();
  }) });
  await service.select('one');
  await ready;
  await service.shutdown();
  await assert.rejects(service.select('two'), { code: 'MONITOR_CLOSED' });
});

test('concurrent selections serialize monitor replacement without leaking a sampler', async () => {
  let release, entered;
  const blocked = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const sampled = [];
  const service = createDesktopHealth({ intervalMs: 1000, sample: async (id, signal) => {
    sampled.push(id);
    if (id === 'one') { entered(); await blocked; }
    return { state: 'stopped' };
  } });
  await service.select('one');
  await started;
  const second = service.select('two');
  const third = service.select('three');
  release();
  await Promise.all([second, third]);
  await sleep(10);
  assert.equal(service.read().events[0].serverId, 'three');
  assert.deepEqual(sampled, ['one', 'two', 'three']);
  await sleep(1100);
  assert.deepEqual(sampled, ['one', 'two', 'three', 'three']);
  await service.shutdown();
});
