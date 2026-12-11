import test from 'node:test';
import assert from 'node:assert/strict';
import { createModIsolation } from '../src/mod-isolation.js';

const operator = { id: 'op', grants: [{ role: 'operator', serverId: 'srv-iso' }] };

test('isolateWithDependencies isolates failing mod in >8-mod set while preserving dependency closures', async () => {
  const mods = ['core-lib', 'mod-1', 'mod-2', 'mod-3', 'mod-4', 'mod-5', 'mod-6', 'mod-7', 'mod-8', 'culprit', 'mod-10'];
  const dependencies = {
    culprit: ['core-lib'],
    'mod-1': ['core-lib'],
    'mod-5': ['mod-4'],
  };

  let missingDepCrash = false;
  const iso = createModIsolation({
    resolvePrincipal: async () => operator,
    runInVerifiedSandbox: async ({ mods: active }) => {
      // If a mod is ever run without its declared dependency, flag a test violation
      if (active.includes('culprit') && !active.includes('core-lib')) {
        missingDepCrash = true;
        return 'fail';
      }
      if (active.includes('mod-5') && !active.includes('mod-4')) {
        missingDepCrash = true;
        return 'fail';
      }
      return active.includes('culprit') ? 'fail' : 'pass';
    },
  });

  const res = await iso.isolateWithDependencies({
    principal: operator,
    serverId: 'srv-iso',
    mods,
    dependencies,
    maxRuns: 64,
  });

  assert.equal(missingDepCrash, false, 'Every isolated trial must include required dependencies');
  assert.equal(res.status, 'isolated');
  assert.equal(res.mod, 'culprit');
  assert.deepEqual(res.closure, ['core-lib', 'culprit']);
  assert.ok(res.runs <= 64);
});

test('isolateWithDependencies reports multi-mod interaction and budget exhaustion honestly as inconclusive', async () => {
  const mods = ['a', 'b', 'c', 'd', 'e', 'f'];
  const iso = createModIsolation({
    resolvePrincipal: async () => operator,
    runInVerifiedSandbox: async ({ mods: active }) => {
      // Only fails when both b AND e are present
      return active.includes('b') && active.includes('e') ? 'fail' : 'pass';
    },
  });

  const interaction = await iso.isolateWithDependencies({
    principal: operator,
    serverId: 'srv-iso',
    mods,
    maxRuns: 64,
  });
  assert.equal(interaction.status, 'inconclusive');
  assert.equal(interaction.reason, 'multiple causes or mod interaction');
  assert.deepEqual(interaction.minimalFailingSet, ['b', 'e']);

  const budgeted = await iso.isolateWithDependencies({
    principal: operator,
    serverId: 'srv-iso',
    mods,
    maxRuns: 6,
  });
  assert.equal(budgeted.status, 'inconclusive');
  assert.equal(budgeted.reason, 'run budget exhausted');
});
