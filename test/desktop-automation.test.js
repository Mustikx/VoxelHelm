import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDesktopAutomation } from '../src/desktop-automation.js';
import { verifyBackup } from '../src/backup.js';

async function setup(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'vh-auto-desktop-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const server=path.join(root,'server'), copies=path.join(root,'copies'), stateDir=path.join(root,'automation');
  await Promise.all([fs.mkdir(server),fs.mkdir(copies)]);
  await fs.writeFile(path.join(server,'world.dat'),'world data');
  let selected=server, running=false, busy=false;
  const deps={stateDir,stateRoot:root,selectedServer:()=>selected,serverRunning:()=>running,acquireMutation(){if(busy)throw Object.assign(Error('busy'),{code:'BUSY'});busy=true;return()=>{busy=false;};}};
  return {root,server,copies,deps,setRunning:value=>{running=value;},setSelected:value=>{selected=value;},isBusy:()=>busy};
}
const rule = copies => ({confirmed:true,action:'backup.create',params:{destination:copies,managedOnly:true},trigger:{type:'event',event:'server.stopped'}});

test('clean stop event creates a verified snapshot and persists the rule',async t=>{
  const f=await setup(t);let service=await openDesktopAutomation(f.deps);
  const item=await service.create(rule(f.copies));
  f.setRunning(true);await service.stopped(f.server);assert.deepEqual(await fs.readdir(f.copies),[]);
  f.setRunning(false);await service.stopped(f.server);
  const created=service.list().events.find(event=>event.type==='backup.created');
  assert.ok(JSON.parse(await fs.readFile(path.join(f.deps.stateDir,'automation-history.json'),'utf8')).events.some(event=>event.type==='backup.created'));
  assert.ok(created);assert.equal((await verifyBackup(created.path)).verified,true);
  assert.equal(await fs.readFile(path.join(created.path,'world.dat'),'utf8'),'world data');
  assert.equal(f.isBusy(),false);
  await service.shutdown();
  service=await openDesktopAutomation(f.deps);t.after(()=>service.shutdown());
  assert.equal(service.list().rules[0].id,item.id);
  assert.equal(service.list().events.some(event => event.type === 'backup.created'), true);
  assert.equal(service.list().historyError, null);
  await service.remove({ruleId:item.id,confirmed:true});
  assert.deepEqual(service.list().rules,[]);
});

test('rules reject unsafe destinations, missing confirmation and rapid intervals',async t=>{
  const f=await setup(t),service=await openDesktopAutomation(f.deps);t.after(()=>service.shutdown());
  await assert.rejects(service.create({...rule(f.copies),confirmed:false}),{code:'INVALID_ARGUMENT'});
  await assert.rejects(service.create(rule(f.server)),{code:'INVALID_ARGUMENT'});
  await assert.rejects(service.create({...rule(f.copies),trigger:{type:'interval',milliseconds:1000}}),{code:'INVALID_ARGUMENT'});
  assert.deepEqual(service.list().rules,[]);
});

test('delegated rules use current scoped grants and stop on revocation', async t => {
  const f = await setup(t);
  const serverId = createHash('sha256').update(f.server).digest('hex');
  const admin = { id: 'delegate', grants: [{ role: 'administrator', serverId }] };
  const viewer = { id: 'reader', grants: [{ role: 'viewer', serverId }] };
  let current = admin;
  f.deps.resolvePrincipal = async id => current?.id === id ? current : null;
  let service = await openDesktopAutomation(f.deps);
  await assert.rejects(service.create(rule(f.copies), admin), { code: 'FORBIDDEN' });
  const approval = await service.create(rule(f.copies));
  const item = await service.create(rule(f.copies), admin);
  assert.ok(service.list(viewer).rules.some(rule => rule.id === item.id));
  await assert.rejects(service.create(rule(f.copies), viewer), { code: 'FORBIDDEN' });
  await service.remove({ ruleId: approval.id, confirmed: true });
  await service.stopped(f.server);
  assert.deepEqual(await fs.readdir(f.copies), []);
  assert.equal(service.list(viewer).events.at(-1).code, 'FORBIDDEN');
  await service.create(rule(f.copies));
  current = null;
  await service.stopped(f.server);
  assert.equal(service.list(viewer).events.some(event => event.type === 'failed' && event.code === 'FORBIDDEN'), true);
  await service.shutdown();
  service = await openDesktopAutomation(f.deps);
  t.after(() => service.shutdown());
  assert.equal(service.list(viewer).rules.find(rule => rule.id === item.id).disabledReason, 'FORBIDDEN');
});

test('confirmed lifecycle rules stop only the selected running server on trusted events', async t => {
  const f = await setup(t);
  let stops = 0;
  f.deps.stopManaged = async ({ signal, reauthorize }) => { assert.equal(signal.aborted, false); await reauthorize(); stops++; f.setRunning(false); };
  const service = await openDesktopAutomation(f.deps);
  t.after(() => service.shutdown());
  const input = { action: 'server.stop', params: {}, trigger: { type: 'event', event: 'server.started' } };
  await assert.rejects(service.create(input), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(service.create({ ...input, confirmed: true, params: { force: true } }), { code: 'INVALID_ARGUMENT' });
  await service.create({ ...input, confirmed: true });
  f.setRunning(true);
  await service.started(f.server + '-other');
  assert.equal(stops, 0);
  await service.started(f.server);
  assert.equal(stops, 1);
  assert.equal(f.isBusy(), false);
  const healthRule = await service.create({ confirmed: true, action: 'server.stop', params: {}, trigger: { type: 'event', event: 'health.degraded' } });
  f.setRunning(true);
  await service.healthChanged('wrong', 'degraded');
  await service.healthChanged(createHash('sha256').update(f.server).digest('hex'), 'degraded');
  assert.equal(stops, 2);
  assert.equal(service.list().events.some(event => event.ruleId === healthRule.id && event.type === 'completed'), true);
});

test('revocation during a lifecycle action prevents the stop command', async t => {
  const f = await setup(t), serverId = createHash('sha256').update(f.server).digest('hex');
  const admin = { id: 'delegate', grants: [{ role: 'administrator', serverId }] };
  let current = admin, stops = 0;
  f.deps.resolvePrincipal = async id => current?.id === id ? current : null;
  f.deps.stopManaged = async ({ reauthorize }) => { current = null; await reauthorize(); stops++; };
  const service = await openDesktopAutomation(f.deps);
  t.after(() => service.shutdown());
  await service.create({ confirmed: true, action: 'server.stop', params: {}, trigger: { type: 'event', event: 'server.started' } }, admin);
  f.setRunning(true);
  await service.started(f.server);
  assert.equal(stops, 0);
  assert.equal(service.list().events.at(-1).code, 'FORBIDDEN');
});

test('automation fails closed on corrupted persisted history', async t => {
  const f=await setup(t); await fs.mkdir(f.deps.stateDir,{mode:0o700});
  await fs.writeFile(path.join(f.deps.stateDir,'automation-history.json'),'{broken');
  await assert.rejects(openDesktopAutomation(f.deps),{code:'CORRUPT_STATE'});
});

test('history write failures are reported and do not stop the guarded action', async t => {
  const f=await setup(t), service=await openDesktopAutomation(f.deps);
  await service.create(rule(f.copies));
  await fs.mkdir(path.join(f.deps.stateDir,'automation-history.json'));
  await service.stopped(f.server); await service.shutdown();
  assert.equal(service.list().historyError,'HISTORY_WRITE_FAILED');
  assert.equal((await fs.readdir(f.copies)).length,1);
});

test('rule reactivation requires confirmation and stays within the selected server', async t => {
  const f = await setup(t), service = await openDesktopAutomation(f.deps);
  t.after(() => service.shutdown());
  const item = await service.create(rule(f.copies));
  await assert.rejects(service.resume({ ruleId: item.id }), { code: 'INVALID_ARGUMENT' });
  assert.deepEqual(await service.resume({ ruleId: item.id, confirmed: true }), { id: item.id, resumed: false });
  f.setSelected(path.join(f.root, 'another'));
  await assert.rejects(service.resume({ ruleId: item.id, confirmed: true }), { code: 'NOT_FOUND' });
});
