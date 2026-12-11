import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDurableBenchmark } from '../src/durable-benchmark.js';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-benchmark-persist-'));
  const stateDir = path.join(root, 'samples'), principal = { id: 'reader', grants: [{ role: 'viewer', serverId: 'one' }] };
  let now = 100_000, current = principal, checks = 0, revokeAt = Infinity;
  const options = { stateDir, clock: () => now, resolvePrincipal: async () => ++checks >= revokeAt ? null : current, readSample: () => ({ status:'ready', measuredAt:now, tps1m:19, medianMspt1m:20, p95Mspt1m:40 }) };
  let store = await openDurableBenchmark(options);
  t.after(async () => { await store.close().catch(() => {}); await fs.rm(root, { recursive:true, force:true }); });
  return { options, principal, get store(){return store;}, reopen:async()=>{await store.close();store=await openDurableBenchmark(options);}, advance:ms=>{now+=ms;}, revokeAt:value=>{checks=0;revokeAt=value;}, setCurrent:value=>{current=value;} };
}

test('benchmark captures survive restart and remain scoped to the authorized server', async t => {
  const f = await fixture(t), baseline = await f.store.capture({ principal:f.principal, serverId:'one', label:'baseline' });
  f.advance(60_000);
  const after = await f.store.capture({ principal:f.principal, serverId:'one', label:'after' });
  await f.reopen();
  const list = await f.store.list({ principal:f.principal, serverId:'one' });
  assert.equal(list.length,2);
  list[0].tps1m = -1;
  assert.equal((await f.store.compare({ principal:f.principal, serverId:'one', baselineId:baseline.id, afterId:after.id })).metrics.tps1m.after,19);
  await assert.rejects(f.store.list({ principal:f.principal, serverId:'other' }),{code:'FORBIDDEN'});
});

test('revocation during persistence leaves the previous state intact', async t => {
  const f = await fixture(t), before = await f.store.capture({ principal:f.principal, serverId:'one', label:'baseline' });
  f.advance(60_000); f.revokeAt(3);
  await assert.rejects(f.store.capture({ principal:f.principal, serverId:'one', label:'after' }),{code:'FORBIDDEN'});
  f.revokeAt(Infinity);
  await f.reopen();
  assert.deepEqual((await f.store.list({ principal:f.principal, serverId:'one' })).map(item=>item.id),[before.id]);
});

test('corrupt state fails closed without replacing the evidence', async t => {
  const f = await fixture(t);
  await f.store.close();
  const file = path.join(f.options.stateDir,'benchmark-samples.json');
  await fs.writeFile(file,'{bad',{mode:0o600});
  const reopened = await openDurableBenchmark(f.options);
  await assert.rejects(reopened.list({ principal:f.principal, serverId:'one' }),{code:'CORRUPT_STATE'});
  await reopened.close();
  assert.equal(await fs.readFile(file,'utf8'),'{bad');
});

test('multiple desktop instances can read the same persisted captures', async t => {
  const f = await fixture(t), second = await openDurableBenchmark(f.options);
  t.after(() => second.close());
  const captured = await f.store.capture({ principal:f.principal, serverId:'one', label:'baseline' });
  assert.equal((await second.list({ principal:f.principal, serverId:'one' }))[0].id,captured.id);
});

test('a state file removed after inspection is not silently replaced', async t => {
  const f = await fixture(t);
  await f.store.capture({ principal:f.principal, serverId:'one', label:'baseline' });
  const file = path.join(f.options.stateDir,'benchmark-samples.json'), moved = path.join(f.options.stateDir,'saved.json');
  const originalOpen = fs.open;
  fs.open = async (name, ...args) => { if (path.basename(name) === 'benchmark-samples.json' && typeof args[0] === 'number') await fs.rename(file, moved); return originalOpen.call(fs, name, ...args); };
  try { await assert.rejects(f.store.capture({ principal:f.principal, serverId:'one', label:'after' }),{code:'CORRUPT_STATE'}); }
  finally { fs.open = originalOpen; }
  assert.ok((await fs.readFile(moved,'utf8')).includes('baseline'));
  await assert.rejects(fs.lstat(file),{code:'ENOENT'});
});

test('trusted process observations persist and compare after restart', async t => {
  const f=await fixture(t); let time=100_000, cpu=10;
  f.options.readSample=()=>({status:'ready',measuredAt:time,tps1m:19,medianMspt1m:20,p95Mspt1m:40,process:{processCpuPercent:cpu,processRssBytes:2048,processMeasuredAt:time}});
  await f.reopen(); const baseline=await f.store.capture({principal:f.principal,serverId:'one',label:'baseline'});
  time+=60_000;cpu=15;f.advance(60_000); const after=await f.store.capture({principal:f.principal,serverId:'one',label:'after'});
  await f.reopen(); const result=await f.store.compare({principal:f.principal,serverId:'one',baselineId:baseline.id,afterId:after.id});
  assert.equal(result.metrics.processCpuPercent.before,10); assert.equal(result.metrics.processCpuPercent.after,15);
});
