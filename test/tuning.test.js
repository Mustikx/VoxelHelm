import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { recommendTuning, repairDistances, tuningChange } from '../src/tuning.js';
import { propertyTransactions } from '../src/transactions.js';

const normal = 'view-distance=12\r\nsimulation-distance=10\n';
const metrics = {status:'ready', measuredAt:Date.now(), tps1m:17, medianMspt1m:49, p95Mspt1m:62};
const hardware = { logicalCpus: 8, memoryMiB: 8192 };

test('offers a bounded, evidence-based change and handles insufficient evidence', () => {
  assert.equal(recommendTuning(normal, metrics).proposed, 8);
  const spikes = recommendTuning(normal, { ...metrics, medianMspt1m:20 });
  assert.equal(spikes.key, 'view-distance');
  assert.equal(spikes.proposed, 10);
  assert.equal(recommendTuning(normal, { ...metrics, tps1m:20 }).reason, 'tuningNoPressure');
  assert.equal(recommendTuning(normal, { ...metrics, p95Mspt1m:undefined }).reason, 'tuningNeedsSample');
  assert.equal(recommendTuning(normal, metrics, metrics.measuredAt + 300_001).reason, 'tuningNeedsSample');
  assert.equal(recommendTuning(normal+'simulation-distance 14\n', metrics).reason, 'tuningNoSafeChange');
  assert.equal(recommendTuning(normal+'unknown=value\\\n', metrics).reason, 'tuningNoSafeChange');
});

test('uses hardware limits when choosing a conservative adjustment', () => {
  const mid = { ...metrics, medianMspt1m: 40 };
  assert.equal(recommendTuning(normal, mid, Date.now(), hardware).key, 'view-distance');
  const constrainedCpu = recommendTuning(normal, mid, Date.now(), { logicalCpus: 2, memoryMiB: 8192 });
  assert.equal(constrainedCpu.key, 'simulation-distance');
  assert.deepEqual(constrainedCpu.hardwareSignals, ['LOW_PARALLELISM']);
  assert.equal(recommendTuning(normal, metrics, Date.now(), { logicalCpus: 8, memoryMiB: 4096 }).key, 'view-distance');
  assert.equal(recommendTuning(normal, metrics, Date.now(), { logicalCpus: 0, memoryMiB: 4096 }).reason, 'tuningNeedsHardware');
});

test('rejects a stale preview, preserves mixed line endings and makes tuning reversible', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mst-tuning-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const file = path.join(root, 'server.properties');
  const changes = propertyTransactions(path.join(root, 'history'), root);
  await fs.writeFile(file, normal);
  const preview = await tuningChange(root, metrics, { hardware });
  assert.equal(await fs.readFile(file,'utf8'), normal);
  await fs.appendFile(file, '# updated\r\n');
  await assert.rejects(tuningChange(root,metrics,{approval:preview.ticket,record:changes.record,hardware}), /stale/);
  const current = normal+'# updated\r\n';
  assert.equal(await fs.readFile(file,'utf8'),current);
  const fresh = await tuningChange(root, metrics, { hardware });
  await assert.rejects(tuningChange(root,metrics,{approval:fresh.ticket,record:changes.record,hardware:{logicalCpus:2,memoryMiB:8192}}), /stale/);
  await assert.rejects(tuningChange(root,{ ...metrics, tps1m: 16 },{approval:fresh.ticket,record:changes.record,hardware}), /stale/);
  await tuningChange(root,metrics,{approval:fresh.ticket,record:changes.record,hardware});
  assert.equal(await fs.readFile(file,'utf8'),current.replace('simulation-distance=10','simulation-distance=8'));
  const [entry] = await changes.history();
  await changes.undo(entry.id);
  assert.equal(await fs.readFile(file,'utf8'),current);
});

test('detects broken distances, rejects a stale repair and restores previous bytes on undo', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mst-repair-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const file = path.join(root, 'server.properties');
  const changes = propertyTransactions(path.join(root, 'history'), root);
  const invalid = 'view-distance=far\r\nsimulation-distance=75\nserver-port=25565\n';
  await fs.writeFile(file, invalid);
  const proposals = await repairDistances(root);
  assert.deepEqual(proposals.map(({key,proposed})=>[key,proposed]), [['simulation-distance',32],['view-distance',10]]);
  const [simulation, view] = proposals;
  await repairDistances(root,{key:view.key,approval:view.ticket,record:changes.record});
  const fixed = invalid.replace('view-distance=far','view-distance=10');
  assert.equal(await fs.readFile(file,'utf8'),fixed);
  await assert.rejects(repairDistances(root,{key:simulation.key,approval:simulation.ticket,record:changes.record}), /stale/);
  const [entry] = await changes.history();
  await changes.undo(entry.id);
  assert.equal(await fs.readFile(file,'utf8'),invalid);
  await fs.writeFile(file, invalid+'view-distance 9\n');
  assert.deepEqual((await repairDistances(root)).map(({key})=>key), ['simulation-distance']);
});

test('rejects impossible tick observations before recommending a change', () => {
  for (const sample of [
    { ...metrics, tps1m: -1 },
    { ...metrics, tps1m: 26 },
    { ...metrics, medianMspt1m: -1 },
    { ...metrics, medianMspt1m: 80, p95Mspt1m: 60 },
    { ...metrics, p95Mspt1m: 3_600_001 },
  ]) assert.equal(recommendTuning(normal, sample).reason, 'tuningNeedsSample');
});
