import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createSandboxCloneService } from '../src/sandbox-clone.js';
import { createSandboxUpdate } from '../src/sandbox-update.js';
import { createRepairDeployment } from '../src/repair-deployment.js';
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
  const principal={id:'owner',grants:[{role:'administrator',serverId:'one'}]}; let current=principal;
  const resolvePrincipal=async()=>current;
  await createSandboxCloneService({resolveRoots:async()=>({serverRoot:productionRoot,sandboxRoot}),resolvePrincipal})({principal,serverId:'one',serverJar:'server.jar',cloneName:'base'});
  const update=createSandboxUpdate({resolveRoots:async()=>({productionRoot,sandboxRoot,revisionRoot,candidateRoot}),resolvePrincipal});
  return {productionRoot,sandboxRoot,revisionRoot,candidateRoot,principal,old,replacement,update,revoke:()=>{current={id:'owner',grants:[]};}};
}
const request = principal => ({principal,serverId:'one',cloneName:'base',revisionName:'updated',targetName:'main.jar',candidateName:'new.jar'});

async function deploymentFixture(t) {
  const f = await fixture(t), result = await f.update(request(f.principal));
  const stateRoot = path.join(path.dirname(f.productionRoot), 'state'); await fs.mkdir(stateRoot, { mode: 0o700 });
  const backupRoot = path.join(path.dirname(f.productionRoot), 'backups'); await fs.mkdir(backupRoot, { mode: 0o700 });
  let valid = true;
  const api = createRepairDeployment({ resolveRoots: async () => ({serverRoot:f.productionRoot,revisionRoot:f.revisionRoot,stateRoot,backupRoot}), resolvePrincipal:async()=>f.principal, serverStopped:async()=>true, resolveVerification:async()=>valid ? ({status:'verified',isolated:true,serverId:'one',revisionName:'updated',revisionDigest:result.revisionDigest,verificationId:'receipt',expiresAt:Date.now()+60000}) : null });
  const preview = () => api.preview({principal:f.principal,serverId:'one',revisionName:'updated',verificationId:'receipt'});
  return {...f,api,preview,invalidate:()=>{valid=false;}};
}
test('simulated boot receipt permits replacement and guarded rollback without touching world',async t=>{
  const f=await deploymentFixture(t), p=await f.preview(); assert.equal(p.operation,'replace');
  const result=await f.api.apply({principal:f.principal,serverId:'one',ticket:p.ticket,confirmed:true});
  assert.deepEqual(await fs.readFile(path.join(f.productionRoot,'mods','main.jar')),f.replacement);
  assert.equal(await fs.readFile(path.join(f.productionRoot,'world.dat'),'utf8'),'world');
  assert.equal((await f.api.recover({principal:f.principal,serverId:'one',transactionId:result.transactionId,confirmed:true})).status,'committed');
  await f.api.rollback({principal:f.principal,serverId:'one',transactionId:result.transactionId,confirmed:true});
  assert.deepEqual(await fs.readFile(path.join(f.productionRoot,'mods','main.jar')),f.old);
});
test('replacement rejects production drift, invalid receipts and modified deployed files',async t=>{
  const f=await deploymentFixture(t); f.invalidate(); await assert.rejects(f.preview());
  const g=await deploymentFixture(t), p=await g.preview(); await fs.writeFile(path.join(g.productionRoot,'mods','main.jar'),'changed');
  await assert.rejects(g.api.apply({principal:g.principal,serverId:'one',ticket:p.ticket,confirmed:true}),{code:'PRODUCTION_CHANGED'});
  const h=await deploymentFixture(t), q=await h.preview(), result=await h.api.apply({principal:h.principal,serverId:'one',ticket:q.ticket,confirmed:true});
  await fs.writeFile(path.join(h.productionRoot,'mods','main.jar'),'changed');
  await assert.rejects(h.api.rollback({principal:h.principal,serverId:'one',transactionId:result.transactionId,confirmed:true}),{code:'PRODUCTION_CHANGED'});
  assert.equal(await fs.readFile(path.join(h.productionRoot,'mods','main.jar'),'utf8'),'changed');
});
test('replacement recovery restores prepared transactions and recognizes interrupted rollback',async t=>{
  const f=await deploymentFixture(t), p=await f.preview(), applied=await f.api.apply({principal:f.principal,serverId:'one',ticket:p.ticket,confirmed:true});
  const journal=path.join(path.dirname(f.productionRoot),'state','deployments',createHash('sha256').update('one').digest('hex'),applied.transactionId+'.json');
  const record=JSON.parse(await fs.readFile(journal,'utf8')); record.status='prepared'; await fs.writeFile(journal,JSON.stringify(record));
  assert.equal((await f.api.recover({principal:f.principal,serverId:'one',transactionId:applied.transactionId,confirmed:true})).status,'rolledback');
  assert.deepEqual(await fs.readFile(path.join(f.productionRoot,'mods','main.jar')),f.old);
  const q=await f.preview(), second=await f.api.apply({principal:f.principal,serverId:'one',ticket:q.ticket,confirmed:true});
  const journal2=path.join(path.dirname(f.productionRoot),'state','deployments',createHash('sha256').update('one').digest('hex'),second.transactionId+'.json');
  const record2=JSON.parse(await fs.readFile(journal2,'utf8'));
  await fs.rename(path.join(f.productionRoot,'mods',record2.oldName),path.join(f.productionRoot,'mods','main.jar'));
  assert.equal((await f.api.recover({principal:f.principal,serverId:'one',transactionId:second.transactionId,confirmed:true})).status,'rolledback');
});
