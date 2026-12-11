import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createSandboxCloneService } from '../src/sandbox-clone.js';
import { createDependencyRepair } from '../src/dependency-repair.js';
import { createRepairDeployment } from '../src/repair-deployment.js';

function jar(metadata) {
  const name = Buffer.from('fabric.mod.json'), body = Buffer.from(JSON.stringify(metadata));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20,4); local.writeUInt32LE(body.length,18); local.writeUInt32LE(body.length,22); local.writeUInt16LE(name.length,26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20,4); central.writeUInt16LE(20,6); central.writeUInt32LE(body.length,20); central.writeUInt32LE(body.length,24); central.writeUInt16LE(name.length,28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1,8); end.writeUInt16LE(1,10); end.writeUInt32LE(46+name.length,12); end.writeUInt32LE(30+name.length+body.length,16);
  return Buffer.concat([local,name,body,central,name,end]);
}
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-deploy-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const serverRoot=path.join(root,'server'), sandboxRoot=path.join(root,'sandbox'), revisionRoot=path.join(root,'revisions'), candidateRoot=path.join(root,'candidates'), stateRoot=path.join(root,'state'), backupRoot=path.join(root,'backups');
  await Promise.all([serverRoot,sandboxRoot,revisionRoot,candidateRoot,stateRoot,backupRoot].map(dir=>fs.mkdir(dir,{mode:0o700})));
  await fs.mkdir(path.join(serverRoot,'mods'));
  await fs.writeFile(path.join(serverRoot,'server.jar'),'server');
  await fs.writeFile(path.join(serverRoot,'world.dat'),'untouched');
  await fs.writeFile(path.join(serverRoot,'mods','main.jar'),jar({id:'main',version:'1',depends:{lib:'>=2'}}));
  const candidate=jar({id:'lib',version:'2.1'}); await fs.writeFile(path.join(candidateRoot,'lib.jar'),candidate);
  const principal={id:'owner',grants:[{role:'administrator',serverId:'one'}]};
  let current=principal, running=false, trusted=true, checks=0, revokeAt=Infinity;
  const resolvePrincipal=async()=>++checks>=revokeAt?null:current;
  await createSandboxCloneService({resolveRoots:async()=>({serverRoot,sandboxRoot}),resolvePrincipal})({principal,serverId:'one',serverJar:'server.jar',cloneName:'base'});
  await createDependencyRepair({resolveRoots:async()=>({productionRoot:serverRoot,sandboxRoot,revisionRoot,candidateRoot}),resolvePrincipal})({principal,serverId:'one',cloneName:'base',revisionName:'fixed',candidateName:'lib.jar',dependency:'lib'});
  const service=createRepairDeployment({resolveRoots:async()=>({serverRoot,revisionRoot,stateRoot,backupRoot}),resolvePrincipal,serverStopped:async()=>!running,clock:()=>1000,resolveVerification:async query=>trusted?{...query,status:'verified',isolated:true,expiresAt:100_000}:null});
  return {service,principal,serverRoot,revisionRoot,stateRoot,backupRoot,candidate,setTrusted:value=>{trusted=value;},setRunning:value=>{running=value;},revokeAfter:value=>{checks=0;revokeAt=value;}};
}
const request = principal => ({principal,serverId:'one',revisionName:'fixed',verificationId:'fixture-receipt'});
const journalDir = stateRoot => path.join(stateRoot,'deployments',createHash('sha256').update('one').digest('hex'));

test('simulated trusted receipt permits a single additive deployment and verified rollback',async t=>{
  const f=await fixture(t),preview=await f.service.preview(request(f.principal));
  assert.equal(preview.candidateName,'lib.jar');
  await assert.rejects(f.service.apply({principal:f.principal,serverId:'one',ticket:preview.ticket}),{code:'CONFIRMATION_REQUIRED'});
  const result=await f.service.apply({principal:f.principal,serverId:'one',ticket:preview.ticket,confirmed:true});
  assert.equal((await f.service.list({principal:f.principal,serverId:'one'}))[0].status,'committed');
  assert.deepEqual(await fs.readFile(path.join(f.serverRoot,'mods','lib.jar')),f.candidate);
  assert.equal(await fs.readFile(path.join(f.serverRoot,'world.dat'),'utf8'),'untouched');
  await assert.rejects(f.service.rollback({principal:f.principal,serverId:'one',transactionId:result.transactionId}),{code:'CONFIRMATION_REQUIRED'});
  assert.deepEqual(await f.service.rollback({principal:f.principal,serverId:'one',transactionId:result.transactionId,confirmed:true}),{transactionId:result.transactionId,rolledBack:true});
  assert.deepEqual(await fs.readdir(path.join(f.serverRoot,'mods')),['main.jar']);
  await assert.rejects(fs.lstat(path.join(f.serverRoot,'eula.txt')),{code:'ENOENT'});
});

test('missing receipt, production drift and revoked grants prevent deployment',async t=>{
  const f=await fixture(t);f.setTrusted(false);
  await assert.rejects(f.service.preview(request(f.principal)),{code:'VERIFICATION_REQUIRED'});
  f.setTrusted(true);f.setRunning(true);
  await assert.rejects(f.service.preview(request(f.principal)),{code:'SERVER_RUNNING'});
  f.setRunning(false);
  const preview=await f.service.preview(request(f.principal));
  await fs.writeFile(path.join(f.serverRoot,'mods','main.jar'),'changed');
  await assert.rejects(f.service.apply({principal:f.principal,serverId:'one',ticket:preview.ticket,confirmed:true}),{code:'PRODUCTION_CHANGED'});
  assert.equal((await fs.readdir(path.join(f.serverRoot,'mods'))).includes('lib.jar'),false);
});

test('revoked boot evidence and tampered revisions cannot authorize production changes',async t=>{
  const f=await fixture(t),preview=await f.service.preview(request(f.principal));
  f.setTrusted(false);
  await assert.rejects(f.service.apply({principal:f.principal,serverId:'one',ticket:preview.ticket,confirmed:true}),{code:'VERIFICATION_REQUIRED'});
  f.setTrusted(true);
  await fs.writeFile(path.join(f.revisionRoot,'fixed','mods','lib.jar'),'tampered');
  await assert.rejects(f.service.preview(request(f.principal)),{code:'VERIFY_FAILED'});
  assert.deepEqual(await fs.readdir(path.join(f.serverRoot,'mods')),['main.jar']);
});

test('revocation after staging cleans the transaction without changing production',async t=>{
  const f=await fixture(t),preview=await f.service.preview(request(f.principal));
  f.revokeAfter(2);
  await assert.rejects(f.service.apply({principal:f.principal,serverId:'one',ticket:preview.ticket,confirmed:true}),{code:'FORBIDDEN'});
  assert.deepEqual(await fs.readdir(path.join(f.serverRoot,'mods')),['main.jar']);
  assert.deepEqual(await fs.readdir(journalDir(f.stateRoot)),[]);
});

test('recovery removes only a prepared hard-linked candidate and refuses a replaced file',async t=>{
  const f=await fixture(t),id=randomUUID(),name='.vh-deploy-'+id+'.tmp',mods=path.join(f.serverRoot,'mods'),journals=journalDir(f.stateRoot);
  await fs.mkdir(journals,{recursive:true,mode:0o700});
  await fs.writeFile(path.join(mods,name),f.candidate);
  await fs.link(path.join(mods,name),path.join(mods,'lib.jar'));
  const record={version:1,id,serverId:'one',status:'prepared',candidateName:'lib.jar',sha256:createHash('sha256').update(f.candidate).digest('hex'),size:f.candidate.length,tempName:name,revisionDigest:'a'.repeat(64)};
  await fs.writeFile(path.join(journals,id+'.json'),JSON.stringify(record));
  assert.equal((await f.service.recover({principal:f.principal,serverId:'one',transactionId:id,confirmed:true})).status,'rolledback');
  assert.deepEqual(await fs.readdir(mods),['main.jar']);
  const id2=randomUUID(),temp2='.vh-deploy-'+id2+'.tmp';
  await fs.writeFile(path.join(mods,temp2),f.candidate); await fs.writeFile(path.join(mods,'lib.jar'),'different');
  await fs.writeFile(path.join(journals,id2+'.json'),JSON.stringify({...record,id:id2,tempName:temp2}));
  await assert.rejects(f.service.recover({principal:f.principal,serverId:'one',transactionId:id2,confirmed:true}),{code:'RECOVERY_REQUIRED'});
  assert.equal(await fs.readFile(path.join(mods,'lib.jar'),'utf8'),'different');
});

test('rollback refuses a modified deployed file',async t=>{
  const f=await fixture(t),preview=await f.service.preview(request(f.principal));
  const result=await f.service.apply({principal:f.principal,serverId:'one',ticket:preview.ticket,confirmed:true});
  await fs.writeFile(path.join(f.serverRoot,'mods','lib.jar'),'user modification');
  await assert.rejects(f.service.rollback({principal:f.principal,serverId:'one',transactionId:result.transactionId,confirmed:true}),{code:'PRODUCTION_CHANGED'});
  assert.equal(await fs.readFile(path.join(f.serverRoot,'mods','lib.jar'),'utf8'),'user modification');
});
