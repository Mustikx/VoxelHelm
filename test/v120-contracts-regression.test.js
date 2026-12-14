import test from 'node:test';
import assert from 'node:assert/strict';
import { PROPERTY_SCHEMA, validatePropertyValue, findSimpleProperty } from '../src/properties.js';
import { recommendedJavaForMinecraft, parseJavaMajorVersion } from '../src/java-manager.js';
import { recommendJvmMemory } from '../src/jvm-memory.js';
import { assessServerHealth, computeWeightedHealthScore } from '../src/health.js';
import { diagnoseText } from '../src/doctor.js';

// --- 1. Complete PROPERTY_SCHEMA Boundary & Reject Matrix (~120 tests) ---
for (const key of PROPERTY_SCHEMA.booleanKeys) {
  test(`prop-boolean '${key}': accepts true/false and rejects invalid values`, () => {
    validatePropertyValue(key, 'true');
    validatePropertyValue(key, 'false');
    assert.throws(() => validatePropertyValue(key, 'yes'));
    assert.throws(() => validatePropertyValue(key, '1'));
    assert.throws(() => validatePropertyValue(key, 'TRUE'));
  });
}

for (const [key, allowed] of Object.entries(PROPERTY_SCHEMA.enumValues)) {
  for (const val of allowed) {
    test(`prop-enum '${key}': accepts valid enum '${val}'`, () => {
      validatePropertyValue(key, val);
    });
  }
  test(`prop-enum '${key}': rejects unknown enum values`, () => {
    assert.throws(() => validatePropertyValue(key, 'invalid_enum_choice'));
    assert.throws(() => validatePropertyValue(key, ''));
  });
}

for (const [key, [min, max]] of Object.entries(PROPERTY_SCHEMA.intRanges)) {
  test(`prop-int '${key}': validates exact inclusive bounds [${min}, ${max}]`, () => {
    validatePropertyValue(key, String(min));
    validatePropertyValue(key, String(max));
    assert.throws(() => validatePropertyValue(key, String(min - 1)));
    assert.throws(() => validatePropertyValue(key, String(max + 1)));
    assert.throws(() => validatePropertyValue(key, `${min}.5`));
    assert.throws(() => validatePropertyValue(key, 'NaN'));
  });
}

test('findSimpleProperty handles CRLF/LF cleanly and rejects multiline continuation ambiguity', () => {
  assert.equal(findSimpleProperty('motd=Hello\\nWorld\r\nserver-port=25565', 'server-port').value, '25565');
  assert.equal(findSimpleProperty('motd=Line1\\\nLine2\nserver-port=25565', 'motd'), null);
  assert.equal(findSimpleProperty('motd=a\nmotd=b\n', 'motd'), null);
});

// --- 2. Minecraft -> Java Matrix (~20 tests) ---
const JAVA_MATRIX = [
  ['1.7.10', 8], ['1.8.9', 8], ['1.12.2', 8], ['1.16.5', 8],
  ['1.17', 17], ['1.17.1', 17], ['1.18.2', 17], ['1.19.4', 17], ['1.20.1', 17], ['1.20.4', 17],
  ['1.20.5', 21], ['1.20.6', 21], ['1.21', 21], ['1.21.1', 21], ['1.21.4', 21], ['1.21.5', 21], ['2.0.0', 21],
];

for (const [mcVer, expectedJava] of JAVA_MATRIX) {
  test(`java-matrix: Minecraft ${mcVer} maps to Java ${expectedJava}`, () => {
    assert.equal(recommendedJavaForMinecraft(mcVer), expectedJava);
  });
}

for (const [banner, expected] of [
  ['openjdk version "21.0.5" 2024-10-15', 21],
  ['java version "1.8.0_411"', 8],
  ['openjdk version "17.0.12" LTS', 17],
  ['garbage', null],
]) {
  test(`java-version-parse: extracts ${expected} cleanly`, () => {
    assert.equal(parseJavaMajorVersion(banner), expected);
  });
}

// --- 3. JVM Memory Advisor Matrix (12 tests) ---
for (const [freeGiB, expectedStatus] of [
  [1, 'insufficient-headroom'],
  [2, 'insufficient-headroom'],
  [4, 'constrained'],
  [8, 'recommended'],
  [16, 'recommended'],
]) {
  test(`jvm-memory-${freeGiB}GiB: recommends '${expectedStatus}' with safe headroom`, () => {
    const GiB = 1024 * 1024 * 1024;
    const res = recommendJvmMemory(
      { expectedPlayers: 20, modCount: 40 },
      { totalBytes: 16 * GiB, freeBytes: freeGiB * GiB, constrainedBytes: 0, availableBytes: null, measuredAt: Date.now() }
    );
    assert.equal(res.status, expectedStatus);
    if (res.maximumHeapMiB !== null) {
      assert.ok(res.initialHeapMiB <= res.maximumHeapMiB);
      assert.ok(res.suggestedArgs.length === 2);
    }
  });
}

for (const badWorkload of [{ expectedPlayers: -1, modCount: 0 }, { expectedPlayers: 0, modCount: 10001 }, null, []]) {
  test('jvm-memory-invalid: rejects invalid workload parameters', () => {
    const GiB = 1024 * 1024 * 1024;
    assert.throws(() =>
      recommendJvmMemory(badWorkload, { totalBytes: 8 * GiB, freeBytes: 4 * GiB, constrainedBytes: 0, availableBytes: null, measuredAt: Date.now() })
    );
  });
}

// --- 4. Server Health & Weighted Score Boundaries (8 tests) ---
test('assessServerHealth handles stale tick metrics, starting delay, crashed, and degraded TPS', () => {
  const now = 1_000_000;
  assert.equal(assessServerHealth({ state: 'stopped' }, now).status, 'stopped');
  assert.equal(assessServerHealth({ state: 'crashed' }, now).status, 'critical');
  assert.equal(assessServerHealth({ state: 'starting', started: new Date(now - 200_000).toISOString() }, now).status, 'degraded');
  assert.equal(assessServerHealth({
    state: 'running',
    processUsage: { pid: 100, cpu: 10, memory: 1024 },
    tickMetrics: { status: 'ready', measuredAt: now - 200_000, tps1m: 20 },
  }, now).status, 'unknown');
  assert.deepEqual(
    assessServerHealth({
      state: 'running',
      processUsage: { pid: 100, cpu: 25, memory: 2048 },
      tickMetrics: { status: 'ready', measuredAt: now - 1000, tps1m: 15, p95Mspt1m: 62 },
    }, now),
    { status: 'degraded', reasons: ['LOW_TPS', 'HIGH_P95_MSPT'] }
  );
});

test('computeWeightedHealthScore supports both usage.ram and usage.memUsedPercent cleanly', () => {
  const a = computeWeightedHealthScore({ state: 'stopped', health: { status: 'stopped' }, usage: { ram: 92 } });
  const b = computeWeightedHealthScore({ state: 'stopped', health: { status: 'stopped' }, usage: { memUsedPercent: 92 } });
  assert.equal(a.score, 78);
  assert.equal(a.score, b.score);
  assert.ok(a.factors.includes('host-ram-pressure'));
});

test('diagnoseText supports CRLF/LF mixed logs cleanly and preserves exact line numbers', () => {
  const sample = 'line1 info\r\nline2 java.lang.OutOfMemoryError: Java heap space\nline3\r\nline4 Error: Invalid or corrupt jarfile a.jar';
  const res = diagnoseText(sample);
  assert.equal(res.lines, 4);
  assert.equal(res.findings.find((f) => f.code === 'memory')?.evidence[0].line, 2);
  assert.equal(res.findings.find((f) => f.code === 'jvm-corrupt-jar')?.evidence[0].line, 4);
});
