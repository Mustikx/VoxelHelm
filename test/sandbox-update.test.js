import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSandboxCloneService } from '../src/sandbox-clone.js';
import { createSandboxUpdate } from '../src/sandbox-update.js';
import { verifyRevision } from '../src/revision-integrity.js';

function jar(metadata) {
  const name = Buffer.from('fabric.mod.json'), body = Buffer.from(JSON.stringify(metadata));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20,4); local.writeUInt32LE(body.length,18); local.writeUInt32LE(body.length,22); local.writeUInt16LE(name.length,26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20,4); central.writeUInt16LE(20,6); central.writeUInt32LE(body.length,20); central.writeUInt32LE(body.length,24); central.writeUInt16LE(name.length,28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1,8); end.writeUInt16LE(1,10); end.writeUInt32LE(46+name.length,12); end.writeUInt32LE(30+name.length+body.length,16);
  return Buffer.concat([local,name,body,central,name,end]);
}
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-update-lab-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const productionRoot=path.join(root,'server'),sandboxRoot=path.join(root,'clones'),revisionRoot=path.join(root,'revisions'),candidateRoot=path.join(root,'candidates');
  await Promise.all([productionRoot,sandboxRoot,revisionRoot,candidateRoot].map(dir=>fs.mkdir(dir,{mode:0o700})));
  await fs.mkdir(path.join(productionRoot,'mods'));
  await fs.writeFile(path.join(productionRoot,'server.jar'),'server');
  await fs.writeFile(path.join(productionRoot,'world.dat'),'world');
  const old=jar({id:'main',version:'1.0'}), replacement=jar({id:'main',version:'2.0'});
  await fs.writeFile(path.join(productionRoot,'mods','main.jar'),old);
  await fs.writeFile(path.join(candidateRoot,'new.jar'),replacement);
  const principal={id:'owner',grants:[{role:'operator',serverId:'one'}]}; let current=principal;
  const resolvePrincipal=async()=>current;
  await createSandboxCloneService({resolveRoots:async()=>({serverRoot:productionRoot,sandboxRoot}),resolvePrincipal})({principal,serverId:'one',serverJar:'server.jar',cloneName:'base'});
  const update=createSandboxUpdate({resolveRoots:async()=>({productionRoot,sandboxRoot,revisionRoot,candidateRoot}),resolvePrincipal});
  return {productionRoot,sandboxRoot,revisionRoot,candidateRoot,principal,old,replacement,update,revoke:()=>{current={id:'owner',grants:[]};}};
}
const request = principal => ({principal,serverId:'one',cloneName:'base',revisionName:'updated',targetName:'main.jar',candidateName:'new.jar'});

test('prepares a separately verified Fabric update without touching production or the base clone',async t=>{
  const f=await fixture(t), phases=[];
  const result=await f.update(request(f.principal),{onProgress:event=>phases.push(event.phase)});
  assert.equal(result.beforeVersion,'1.0'); assert.equal(result.afterVersion,'2.0');
  assert.equal((await verifyRevision(path.join(f.revisionRoot,'updated'))).revisionDigest,result.revisionDigest);
  assert.deepEqual(await fs.readFile(path.join(f.revisionRoot,'updated','mods','main.jar')),f.replacement);
  assert.deepEqual(await fs.readFile(path.join(f.sandboxRoot,'base','mods','main.jar')),f.old);
  assert.deepEqual(await fs.readFile(path.join(f.productionRoot,'mods','main.jar')),f.old);
  assert.equal(await fs.readFile(path.join(f.productionRoot,'world.dat'),'utf8'),'world');
  await assert.rejects(fs.lstat(path.join(f.revisionRoot,'updated','eula.txt')),{code:'ENOENT'});
  assert.deepEqual(phases,['cloning','analyzing','copying','verifying','promoting','completed']);
});

test('rejects different mods and new dependency failures without creating a revision',async t=>{
  const f=await fixture(t),candidate=path.join(f.candidateRoot,'new.jar');
  await fs.writeFile(candidate,jar({id:'other',version:'2.0'}));
  await assert.rejects(f.update(request(f.principal)),{code:'INCOMPATIBLE_CANDIDATE'});
  await fs.writeFile(candidate,jar({id:'main',version:'2.0',depends:{missing:'*'}}));
  await assert.rejects(f.update(request(f.principal)),{code:'UPDATE_REGRESSION'});
  assert.deepEqual(await fs.readdir(f.revisionRoot),[]);
  assert.deepEqual(await fs.readFile(path.join(f.productionRoot,'mods','main.jar')),f.old);
});

test('cancellation and revoked permission prevent revision promotion',async t=>{
  const f=await fixture(t), controller=new AbortController();
  await assert.rejects(f.update(request(f.principal),{signal:controller.signal,onProgress:event=>{if(event.phase==='copying')controller.abort();}}),{code:'CANCELLED'});
  await assert.rejects(f.update(request(f.principal),{onProgress:event=>{if(event.phase==='verifying')f.revoke();}}),{code:'FORBIDDEN'});
  assert.deepEqual(await fs.readdir(f.revisionRoot),[]);
});
