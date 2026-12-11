import test from 'node:test';
import assert from 'node:assert/strict';
import { readHardwareMemory, recommendJvmMemory } from '../src/jvm-memory.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const MIB = 1024 * 1024;
const sample = { totalBytes: 12_288*MIB, freeBytes: 8_192*MIB, constrainedBytes: 0, availableBytes: 7_168*MIB, measuredAt: 1234 };
const input = { expectedPlayers: 10, modCount: 20 };
const run = promisify(execFile);

test('calculates bounded heap and native overhead from a real-shaped sample', () => {
  const result = recommendJvmMemory(input, sample);
  assert.equal(result.status, 'recommended');
  assert.equal(result.desiredMiB, 2048);
  assert.equal(result.maximumHeapMiB, 2048);
  assert.equal(result.initialHeapMiB, 1024);
  assert.deepEqual(result.suggestedArgs, ['-Xms1024M', '-Xmx2048M']);
  assert.ok(result.maximumHeapMiB <= result.memory.maxHeapBudgetMiB);
});

test('respects process limits, insufficient headroom and workload constraints', () => {
  const limited = recommendJvmMemory({ expectedPlayers: 100, modCount: 100 }, { ...sample, constrainedBytes: 4_096*MIB, availableBytes: 2_560*MIB });
  assert.equal(limited.memory.effectiveTotalMiB, 4096);
  assert.equal(limited.memory.effectiveFreeMiB, 2560);
  assert.equal(limited.status, 'constrained');
  assert.equal(limited.maximumHeapMiB, 1024);
  const low = recommendJvmMemory(input, { ...sample, availableBytes: 0 });
  assert.equal(low.status, 'insufficient-headroom');
  assert.equal(low.maximumHeapMiB, null);
  assert.deepEqual(low.suggestedArgs, []);
});

test('rejects malformed counts and hardware values without fabricating a recommendation', () => {
  assert.throws(() => recommendJvmMemory({ ...input, modCount: -1 }, sample), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => recommendJvmMemory({ ...input, expectedPlayers: 1.5 }, sample), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => recommendJvmMemory(input, { ...sample, freeBytes: NaN }), { code: 'INVALID_ARGUMENT' });
});

test('samples actual host memory without starting a JVM', () => {
  const memory = readHardwareMemory();
  const result = recommendJvmMemory(input, memory);
  assert.ok(result.memory.physicalTotalMiB > 0);
  assert.ok(result.memory.effectiveFreeMiB <= result.memory.effectiveTotalMiB);
  assert.ok(['recommended', 'constrained', 'insufficient-headroom'].includes(result.status));
});

test('recommendations never exceed calculated headroom across representative samples', () => {
  for (const total of [2048, 4096, 8192, 16384]) for (const free of [0, 1024, 2048, 4096, 8192, 16384]) {
    const result = recommendJvmMemory({ expectedPlayers: 30, modCount: 80 }, { totalBytes: total*MIB, freeBytes: free*MIB, constrainedBytes: 0, availableBytes: null, measuredAt: 1 });
    if (result.maximumHeapMiB === null) assert.deepEqual(result.suggestedArgs, []);
    else {
      assert.ok(result.initialHeapMiB <= result.maximumHeapMiB);
      assert.ok(result.maximumHeapMiB <= result.memory.maxHeapBudgetMiB);
      assert.ok(result.memory.maxHeapBudgetMiB <= result.memory.effectiveFreeMiB);
    }
  }
});

test('CLI returns advisory JSON and rejects malformed or out-of-range counts', async () => {
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const { stdout } = await run(process.execPath, [cli, 'jvm-memory', '10', '20']);
  const report = JSON.parse(stdout);
  assert.equal(report.expectedPlayers, 10);
  assert.equal(report.modCount, 20);
  assert.ok(['recommended', 'constrained', 'insufficient-headroom'].includes(report.status));
  for (const value of ['1e2', '-1', '10001']) {
    await assert.rejects(run(process.execPath, [cli, 'jvm-memory', value, '20']));
  }
});
