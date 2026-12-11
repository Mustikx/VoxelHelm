import test from 'node:test';
import assert from 'node:assert/strict';
import { createBenchmarkStore } from '../src/benchmark.js';
import { createSparkSampler } from '../src/spark.js';

const principal = { id: 'viewer', grants: [{ role: 'viewer', serverId: 'one' }] };
function feed(sampler, tps, median, p95) {
  sampler.request();
  for (const line of [
    'TPS from last 5s, 10s, 1m, 5m, 15m:', `20, 20, ${tps}, 20, 20`,
    'Tick durations (min/med/95%ile/max ms) from last 10s, 1m:', `1/${median}/${p95}/100; 1/${median}/${p95}/100`,
  ]) sampler.consume('[20:00:00 INFO]: [spark] ' + line);
}

test('compares two parsed spark measurements without accepting caller-provided metrics', () => {
  let now = 100_000;
  const sampler = createSparkSampler(() => now);
  const store = createBenchmarkStore({ readSample: () => sampler.read(), clock: () => now });
  feed(sampler, 18, 30, 60);
  const before = store.capture({ principal, serverId: 'one', label: 'baseline', tps1m: 99 });
  now += 60_000;
  feed(sampler, 19.8, 20, 40);
  const after = store.capture({ principal, serverId: 'one', label: 'after' });
  const result = store.compare({ principal, serverId: 'one', baselineId: before.id, afterId: after.id });
  assert.deepEqual(result.metrics.tps1m, { before: 18, after: 19.8, absolute: 1.8, percent: 10, lowerIsBetter: false });
  assert.deepEqual(result.metrics.p95Mspt1m, { before: 60, after: 40, absolute: -20, percent: -33.33, lowerIsBetter: true });
  assert.ok(result.limitations.includes('WORKLOAD_NOT_CONTROLLED'));
});

test('rejects stale, incomplete, unauthorized or unordered comparisons', () => {
  let now = 500_000;
  let value = { status: 'ready', measuredAt: now - 300_001, tps1m: 20, medianMspt1m: 10, p95Mspt1m: 20 };
  const store = createBenchmarkStore({ readSample: () => value, clock: () => now });
  const input = { principal, serverId: 'one', label: 'baseline' };
  assert.throws(() => store.capture(input), { code: 'METRICS_STALE' });
  value = { ...value, measuredAt: now, p95Mspt1m: undefined };
  assert.throws(() => store.capture(input), { code: 'METRICS_UNAVAILABLE' });
  value.p95Mspt1m = 20;
  const before = store.capture(input);
  now += 59_999; value.measuredAt = now;
  const after = store.capture({ ...input, label: 'after' });
  assert.throws(() => store.compare({ principal, serverId: 'one', baselineId: before.id, afterId: after.id }), { code: 'SAMPLE_ORDER' });
  assert.throws(() => store.capture({ ...input, serverId: 'two' }), { code: 'FORBIDDEN' });
  assert.throws(() => store.compare({ principal, serverId: 'two', baselineId: before.id, afterId: after.id }), { code: 'FORBIDDEN' });
});

test('server-scoped samples cannot be mixed and zero baselines have no percentage', () => {
  const admin = { id: 'admin', grants: [{ role: 'administrator', serverId: '*' }] };
  let now = 100_000;
  let sample = { status: 'ready', measuredAt: now, tps1m: 0, medianMspt1m: 0, p95Mspt1m: 0 };
  const store = createBenchmarkStore({ readSample: () => sample, clock: () => now });
  const baseline = store.capture({ principal: admin, serverId: 'one', label: 'baseline' });
  now += 60_000;
  sample = { ...sample, measuredAt: now, tps1m: 20, medianMspt1m: 10, p95Mspt1m: 20 };
  const other = store.capture({ principal: admin, serverId: 'two', label: 'after' });
  assert.throws(() => store.compare({ principal: admin, serverId: 'one', baselineId: baseline.id, afterId: other.id }), { code: 'NOT_FOUND' });
  const after = store.capture({ principal: admin, serverId: 'one', label: 'after' });
  assert.equal(store.compare({ principal: admin, serverId: 'one', baselineId: baseline.id, afterId: after.id }).metrics.tps1m.percent, null);
});

test('compares fresh trusted process snapshots without treating them as controlled workload averages', () => {
  let now=100_000, cpu=25, memory=1024;
  const store=createBenchmarkStore({clock:()=>now,readSample:()=>({status:'ready',measuredAt:now,tps1m:20,medianMspt1m:10,p95Mspt1m:20,process:{processCpuPercent:cpu,processRssBytes:memory,processMeasuredAt:now}})});
  const before=store.capture({principal,serverId:'one',label:'baseline',processCpuPercent:999});
  now+=60_000;cpu=50;memory=2048;
  const after=store.capture({principal,serverId:'one',label:'after'});
  const result=store.compare({principal,serverId:'one',baselineId:before.id,afterId:after.id});
  assert.deepEqual(result.metrics.processCpuPercent,{before:25,after:50,absolute:25,percent:100,lowerIsBetter:null});
  assert.equal(result.metrics.processRssBytes.after,2048); assert.ok(result.limitations.includes('PROCESS_SNAPSHOT_ONLY'));
  const reopened=createBenchmarkStore({readSample:()=>null,clock:()=>now,initialSamples:store.exportTrustedSnapshot()});
  assert.equal(reopened.list({principal,serverId:'one'}).length,2);
});

test('stale or malformed process observations are omitted while valid tick data remains usable', () => {
  const now=200_000;
  for (const process of [{processCpuPercent:2,processRssBytes:100,processMeasuredAt:now-60_001},{processCpuPercent:NaN,processRssBytes:100,processMeasuredAt:now}]) {
    const store=createBenchmarkStore({clock:()=>now,readSample:()=>({status:'ready',measuredAt:now,tps1m:20,medianMspt1m:10,p95Mspt1m:20,process})});
    assert.equal(store.capture({principal,serverId:'one',label:'baseline'}).processMeasuredAt,undefined);
  }
});

test('does not compare a reused process snapshot as a new observation', () => {
  let now = 100_000;
  const store = createBenchmarkStore({ clock: () => now, readSample: () => ({ status: 'ready', measuredAt: now, tps1m: 20, medianMspt1m: 10, p95Mspt1m: 20, process: { processCpuPercent: 10, processRssBytes: 100, processMeasuredAt: 100_000 } }) });
  const before = store.capture({ principal, serverId: 'one', label: 'baseline' });
  now += 60_000;
  const after = store.capture({ principal, serverId: 'one', label: 'after' });
  const result = store.compare({ principal, serverId: 'one', baselineId: before.id, afterId: after.id });
  assert.equal(result.metrics.processCpuPercent, undefined);
  assert.ok(result.limitations.includes('TICK_METRICS_ONLY'));
});
