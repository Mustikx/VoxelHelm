import test from 'node:test';
import assert from 'node:assert/strict';
import { assessServerHealth } from '../src/health.js';

const now = 2_000_000;
const processUsage = { pid: 123, cpu: 25, memory: 500_000 };
const tickMetrics = { status: 'ready', measuredAt: now - 1000, tps1m: 20, p95Mspt1m: 30 };
const running = { state: 'running', processUsage, tickMetrics };

test('reports lifecycle states and delayed startup without changing the server', () => {
  assert.deepEqual(assessServerHealth({ state: 'crashed' }, now), { status: 'critical', reasons: ['SERVER_CRASHED'] });
  assert.equal(assessServerHealth({ state: 'stopped' }, now).status, 'stopped');
  assert.equal(assessServerHealth({ state: 'starting', started: new Date(now - 120_001).toISOString() }, now).reasons[0], 'STARTUP_DELAYED');
  assert.equal(assessServerHealth({ state: 'starting', started: 'invalid' }, now).status, 'starting');
});

test('fresh process and tick observations drive healthy and degraded status', () => {
  assert.deepEqual(assessServerHealth(running, now), { status: 'healthy', reasons: [] });
  const result = assessServerHealth({ ...running, tickMetrics: { ...tickMetrics, tps1m: 17, p95Mspt1m: 60 } }, now);
  assert.deepEqual(result, { status: 'degraded', reasons: ['LOW_TPS', 'HIGH_P95_MSPT'] });
});

test('missing, future, malformed or stale observations never imply health', () => {
  assert.equal(assessServerHealth({ ...running, processUsage: null }, now).reasons[0], 'PROCESS_METRICS_UNAVAILABLE');
  assert.equal(assessServerHealth({ ...running, tickMetrics: null }, now).reasons[0], 'TICK_METRICS_UNAVAILABLE');
  assert.equal(assessServerHealth({ ...running, tickMetrics: { ...tickMetrics, measuredAt: now - 120_001 } }, now).reasons[0], 'TICK_METRICS_STALE');
  assert.equal(assessServerHealth({ ...running, tickMetrics: { ...tickMetrics, measuredAt: now + 1 } }, now).status, 'unknown');
  assert.equal(assessServerHealth({ ...running, tickMetrics: { ...tickMetrics, tps1m: NaN } }, now).status, 'unknown');
  assert.equal(assessServerHealth({ ...running, tickMetrics: { ...tickMetrics, p95Mspt1m: -1 } }, now).status, 'unknown');
});
