import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHealthMonitor } from '../src/health-monitor.js';

const admin = { id: 'a', grants: [{ role: 'administrator', serverId: 'one' }] };
const viewer = { id: 'v', grants: [{ role: 'viewer', serverId: 'one' }] };

test('monitor reports real transitions without overlapping samples', async t => {
  const events = [];
  let samples = 0, active = 0, max = 0;
  const monitor = createHealthMonitor({ serverId: 'one', intervalMs: 1000, sample: async () => {
    active++; max = Math.max(max, active); samples++;
    await sleep(20); active--;
    return { state: samples === 1 ? 'stopped' : 'crashed' };
  }, onEvent: event => events.push(event) });
  t.after(() => monitor.stop(admin));
  assert.throws(() => monitor.start(viewer), { code: 'FORBIDDEN' });
  monitor.start(admin);
  await sleep(1150);
  assert.equal(max, 1);
  assert.deepEqual(events.map(event => event.current.status), ['stopped', 'critical']);
  assert.equal(monitor.read(viewer).health.status, 'critical');
  const snapshot = monitor.read(viewer); snapshot.health.reasons.push('tamper');
  assert.deepEqual(monitor.read(viewer).health.reasons, ['SERVER_CRASHED']);
  await monitor.stop(admin);
  assert.equal(monitor.read(viewer).running, false);
});

test('sampling failure is unknown and stop signals an in-flight sampler', async () => {
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const events = [];
  const monitor = createHealthMonitor({ serverId: 'one', sample: signal => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Error('aborted')), { once: true });
    entered();
  }), onEvent: event => events.push(event) });
  monitor.start(admin);
  await ready;
  await monitor.stop(admin);
  assert.equal(events.length, 0);
  assert.equal(monitor.read(viewer).running, false);
  const failing = createHealthMonitor({ serverId: 'one', sample: async () => { throw Error('sensitive'); }, onEvent: event => events.push(event) });
  failing.start(admin);
  await sleep(10);
  assert.deepEqual(failing.read(viewer).health, { status: 'unknown', reasons: ['SAMPLE_FAILED'] });
  await failing.stop(admin);
});
