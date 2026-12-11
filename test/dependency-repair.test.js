import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createSandboxCloneService } from '../src/sandbox-clone.js';
import { createDependencyRepair } from '../src/dependency-repair.js';
import { inspectServer } from '../src/inspect.js';

const operator = { id: 'owner', grants: [{ role: 'operator', serverId: 'one' }] };
const viewer = { id: 'owner', grants: [{ role: 'viewer', serverId: 'one' }] };
function jar(metadata) {
  const name = Buffer.from('fabric.mod.json'), body = Buffer.from(JSON.stringify(metadata));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20,4); local.writeUInt32LE(body.length,18); local.writeUInt32LE(body.length,22); local.writeUInt16LE(name.length,26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20,4); central.writeUInt16LE(20,6); central.writeUInt32LE(body.length,20); central.writeUInt32LE(body.length,24); central.writeUInt16LE(name.length,28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1,8); end.writeUInt16LE(1,10); end.writeUInt32LE(46+name.length,12); end.writeUInt32LE(30+name.length+body.length,16);
  return Buffer.concat([local,name,body,central,name,end]);
}
async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-repair-lab-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const serverRoot=path.join(root,'server'), sandboxRoot=path.join(root,'labs'), revisionRoot=path.join(root,'revisions'), candidateRoot=path.join(root,'candidates');
  await Promise.all([fs.mkdir(serverRoot),fs.mkdir(sandboxRoot),fs.mkdir(revisionRoot),fs.mkdir(candidateRoot)]);
  await fs.mkdir(path.join(serverRoot,'mods'));
  await fs.writeFile(path.join(serverRoot,'server.jar'),'server');
  await fs.writeFile(path.join(serverRoot,'mods','main.jar'),jar({id:'main',version:'1.0',depends:{lib:'>=2'}}));
  const candidate=jar({id:'lib',version:'2.1'});
  await fs.writeFile(path.join(candidateRoot,'lib.jar'),candidate);
  let current = operator;
  const resolvePrincipal = async () => current;
  const clone=createSandboxCloneService({resolveRoots:async()=>({serverRoot,sandboxRoot}),resolvePrincipal});
  await clone({principal:operator,serverId:'one',serverJar:'server.jar',cloneName:'base'});
  const repair=createDependencyRepair({resolveRoots:async()=>({productionRoot:serverRoot,sandboxRoot,revisionRoot,candidateRoot}),resolvePrincipal});
  return {serverRoot,sandboxRoot,revisionRoot,candidateRoot,candidate,repair,setPrincipal:p=>{current=p;}};
}
const request={principal:operator,serverId:'one',cloneName:'base',revisionName:'fixed',candidateName:'lib.jar',dependency:'lib'};

test('creates a separate metadata-checked clone revision from a compatible local candidate',async t=>{
  const f=await setup(t), phases=[];
  const result=await f.repair(request,{onProgress:e=>phases.push(e.phase)});
  assert.deepEqual(phases,['cloning','analyzing','adding','verifying','promoting','completed']);
  assert.deepEqual((await fs.readdir(path.join(f.sandboxRoot,'base','mods'))),['main.jar']);
  assert.deepEqual((await fs.readdir(path.join(result.path,'mods'))).sort(),['lib.jar','main.jar']);
  const manifest=JSON.parse(await fs.readFile(path.join(result.path,'sandbox-manifest.json'),'utf8'));
  assert.equal(manifest.files.find(x=>x.path==='mods/lib.jar').sha256,createHash('sha256').update(f.candidate).digest('hex'));
  assert.equal(manifest.repair.serverId,'one');
  assert.equal(manifest.repair.candidateName,'lib.jar');
  assert.equal(manifest.repair.baseFiles.some(x=>x.path==='mods/lib.jar'),false);
  const report=await inspectServer(result.path,{offline:true});
  assert.equal(report.findings.some(x=>x.kind==='potential-missing'&&x.dependency==='lib'),false);
  assert.deepEqual(report.environment.evidence,[]);
  await assert.rejects(f.repair(request),{code:'EEXIST'});
});

test('rejects incompatible candidates and regressions without altering the original clone',async t=>{
  const f=await setup(t);
  await fs.writeFile(path.join(f.candidateRoot,'lib.jar'),jar({id:'lib',version:'1.0'}));
  await assert.rejects(f.repair(request),{code:'INCOMPATIBLE_CANDIDATE'});
  await fs.writeFile(path.join(f.candidateRoot,'lib.jar'),jar({id:'lib',version:'2.1',depends:{other:'*'}}));
  await assert.rejects(f.repair(request),{code:'REPAIR_REGRESSION'});
  assert.deepEqual(await fs.readdir(f.revisionRoot),[]);
  assert.deepEqual(await fs.readdir(path.join(f.sandboxRoot,'base','mods')),['main.jar']);
});

test('cancellation and revoked privileges prevent revision promotion',async t=>{
  const f=await setup(t),controller=new AbortController();
  await assert.rejects(f.repair(request,{signal:controller.signal,onProgress:e=>{if(e.phase==='adding')controller.abort();}}),{code:'CANCELLED'});
  assert.deepEqual(await fs.readdir(f.revisionRoot),[]);
  await assert.rejects(f.repair(request,{onProgress:e=>{if(e.phase==='verifying')f.setPrincipal(viewer);}}),{code:'FORBIDDEN'});
  assert.deepEqual(await fs.readdir(f.revisionRoot),[]);
});


test('candidate mutation and production-overlapping revision roots fail closed',async t=>{
  const f=await setup(t);
  await assert.rejects(f.repair(request,{onProgress:e=>{
    if(e.phase==='adding')writeFileSync(path.join(f.candidateRoot,'lib.jar'),jar({id:'lib',version:'9.0'}));
  }}),{code:'SOURCE_CHANGED'});
  const unsafe=createDependencyRepair({resolveRoots:async()=>({productionRoot:f.serverRoot,sandboxRoot:f.sandboxRoot,revisionRoot:f.serverRoot,candidateRoot:f.candidateRoot}),resolvePrincipal:async()=>operator});
  await assert.rejects(unsafe(request),{code:'INVALID_ARGUMENT'});
  assert.deepEqual(await fs.readdir(f.revisionRoot),[]);
  assert.deepEqual(await fs.readdir(path.join(f.sandboxRoot,'base','mods')),['main.jar']);
});
