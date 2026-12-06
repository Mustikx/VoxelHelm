import assert from 'node:assert/strict';
import test from 'node:test';
import { createSparkSampler } from '../src/spark.js';

const header = '[20:00:00 INFO]: [spark] TPS from last 5s, 10s, 1m, 5m, 15m:';
const numbers = '[20:00:00 INFO]: [spark] §a*20.0, 19.90, 18.61, 19.5, 19.99';

test('reads genuine one-minute tick fields, independently of host CPU', () => {
  const sampler = createSparkSampler(() => 1234);
  sampler.request();
  sampler.consume(header);
  sampler.consume(numbers);
  sampler.consume('[20:00:00 INFO]: [spark] ');
  sampler.consume('[20:00:00 INFO]: [spark] Tick durations (min/med/95%ile/max ms) from last 10s, 1m:');
  sampler.consume('[20:00:00 INFO]: [spark] 2/5/20/30; 4/10,5/54,80/180');
  assert.deepEqual(sampler.read(), {
    status: 'ready', tps1m: 18.61, measuredAt: 1234, medianMspt1m: 10.5, p95Mspt1m: 54.8,
  });
  sampler.reset();
  assert.deepEqual(sampler.read(), { status: 'idle' });
});

test('rejects unrelated output and expires unsupported or missing measurements', () => {
  let time = 10;
  const sampler = createSparkSampler(() => time);
  sampler.consume(header);
  sampler.consume(numbers);
  assert.deepEqual(sampler.read(), { status: 'idle' });
  sampler.request();
  assert.throws(() => sampler.request(), /already in progress/);
  sampler.consume('[Server thread/INFO]: <player> TPS from last 5s, 10s, 1m, 5m, 15m:');
  sampler.consume(numbers);
  time += 5000;
  assert.deepEqual(sampler.read(), { status: 'unavailable' });
  sampler.request();
  sampler.consume(header);
  sampler.consume(numbers);
  sampler.consume('[Server thread/INFO]: [spark] CPU usage from last 10s, 1m, 15m:');
  assert.deepEqual(sampler.read(), { status: 'ready', tps1m: 18.61, measuredAt: time });
});

test('recognizes the legacy Fabric console prefix and comma decimal separator', () => {
  const sampler = createSparkSampler(() => 1234);
  sampler.request();
  for (const line of [
    'TPS from last 5s, 10s, 1m, 5m, 15m:',
    '*20.0, *20.0, *20.0, *20.0, *20.0',
    'Tick durations (min/med/95%ile/max ms) from last 10s, 1m:',
    '3,0/4,7/29,3/91,8;  3,0/4,7/29,3/91,8',
  ]) sampler.consume('[20:15:21] [Server thread/INFO]: [?] ' + line);
  assert.deepEqual(sampler.read(), { status:'ready', measuredAt:1234, tps1m:20, medianMspt1m:4.7, p95Mspt1m:29.3 });
});

test('reads colored Paper reports after carriage-return console redraws', () => {
  const sampler = createSparkSampler(() => 1234);
  sampler.request();
  for (const line of [
    'TPS from last 5s, 10s, 1m, 5m, 15m:',
    '17.41, 18.61, 19.75, 19.95, 19.98',
    'Tick durations (min/med/95%ile/max ms) from last 10s, 1m:',
    '0.4/0.8/5.9/1000.6; 0.4/0.8/5.9/1000.6',
  ]) sampler.consume('> \r  \r[20:56:32 INFO]: \x1b[93m[?] '+line+'\x1b[0m');
  assert.deepEqual(sampler.read(),{status:'ready',measuredAt:1234,tps1m:19.75,medianMspt1m:0.8,p95Mspt1m:5.9});
});

test('sanitizes leading * and comma decimals and rejects invalid multiple * or malformed numbers', () => {
  let now = 100;
  const sampler = createSparkSampler(() => now);

  // Valid leading * and comma decimal on TPS and MSPT
  sampler.request();
  sampler.consume(header);
  sampler.consume('[20:00:00 INFO]: [spark] *20.0, 19,9, *19,8, 19.5, 20,0');
  sampler.consume('[20:00:00 INFO]: [spark] Tick durations (min/med/95%ile/max ms) from last 10s, 1m:');
  sampler.consume('[20:00:00 INFO]: [spark] 1,0/2,5/4,0/8,0; 1,2/*3,4/5,6/7,8');
  assert.deepEqual(sampler.read(), {
    status: 'ready',
    tps1m: 19.8,
    measuredAt: 100,
    medianMspt1m: 3.4,
    p95Mspt1m: 5.6,
  });

  // Multiple leading * (e.g., **19,8) or embedded * (*2*0.0) or trailing * (20.0*) must be rejected
  for (const badTpsLine of [
    '[20:00:00 INFO]: [spark] *20.0, 19.9, **19,8, 19.5, 20.0',
    '[20:00:00 INFO]: [spark] *2*0.0, 19.9, 19.8, 19.5, 20.0',
    '[20:00:00 INFO]: [spark] 20.0*, 19.9, 19.8, 19.5, 20.0',
    '[20:00:00 INFO]: [spark] 20.0, 19.9, 19,8,1, 19.5, 20.0',
  ]) {
    sampler.reset();
    sampler.request();
    sampler.consume(header);
    sampler.consume(badTpsLine);
    now += 5000;
    assert.deepEqual(sampler.read(), { status: 'unavailable' });
  }

  // Invalid multiple * in MSPT must also be rejected without populating median/p95
  sampler.reset();
  sampler.request();
  sampler.consume(header);
  sampler.consume('[20:00:00 INFO]: [spark] *20.0, 19.9, *19,8, 19.5, 20.0');
  sampler.consume('[20:00:00 INFO]: [spark] Tick durations (min/med/95%ile/max ms) from last 10s, 1m:');
  sampler.consume('[20:00:00 INFO]: [spark] 1/2/3/4; 1/**2/3/4');
  now += 5000;
  assert.deepEqual(sampler.read(), {
    status: 'ready',
    tps1m: 19.8,
    measuredAt: now - 5000,
  });
});
