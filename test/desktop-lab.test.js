import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDesktopLab } from '../src/desktop-lab.js';

function jar(metadata) {
  const name = Buffer.from('fabric.mod.json'), body = Buffer.from(JSON.stringify(metadata));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20,4); local.writeUInt32LE(body.length,18); local.writeUInt32LE(body.length,22); local.writeUInt16LE(name.length,26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20,4); central.writeUInt16LE(20,6); central.writeUInt32LE(body.length,20); central.writeUInt32LE(body.length,24); central.writeUInt16LE(name.length,28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1,8); end.writeUInt16LE(1,10); end.writeUInt32LE(46+name.length,12); end.writeUInt32LE(30+name.length+body.length,16);
  return Buffer.concat([local,name,body,central,name,end]);
}
async function setup(t, fetcher) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vh-lab-desktop-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const server = path.join(root, 'server'), stateRoot = path.join(root, 'state'), source = path.join(root, 'lib.jar');
  await Promise.all([fs.mkdir(server), fs.mkdir(stateRoot, { mode: 0o700 })]);
  await fs.mkdir(path.join(server, 'mods'));
  await fs.writeFile(path.join(server, 'server.jar'), 'server');
  await fs.writeFile(path.join(server, 'world.dat'), 'untouched');
  await fs.writeFile(path.join(server, 'mods', 'main.jar'), jar({ id:'main', version:'1.0', depends:{ lib:'>=2' } }));
  await fs.writeFile(source, jar({ id:'lib', version:'2.1' }));
  const serverId = createHash('sha256').update(server).digest('hex');
  const operator = { id:'operator', grants:[{ role:'operator', serverId }] };
  let current = operator, running = false, busy = false;
  const lab = createDesktopLab({ stateRoot, fetcher, selectedServer:()=>server, serverRunning:()=>running, resolvePrincipal:async id=>current?.id===id?current:null, acquireMutation(){ if(busy) throw Error('busy'); busy=true; return ()=>{busy=false;}; } });
  t.after(()=>lab.shutdown());
  const wait = async (job, actor) => { for(let i=0;i<200;i++){const item=lab.status(job.jobId,actor);if(item.status!=='running')return item;await sleep(10);}throw Error('Lab job timeout'); };
  return { lab, server, stateRoot, source, serverId, operator, wait, setRunning:value=>{running=value;}, revoke:()=>{current=null;}, isBusy:()=>busy };
}

test('desktop lab clones and repairs a missing Fabric dependency without executing files', async t => {
  const f=await setup(t);
  const clone=await f.wait(f.lab.start('clone',{confirmed:true,serverJar:'server.jar',cloneName:'base'},f.operator),f.operator);
  assert.equal(clone.status,'succeeded',JSON.stringify(clone));
  assert.equal(f.isBusy(),false);
  const imported=await f.wait(f.lab.start('import',{confirmed:true,source:f.source,candidateName:'lib.jar'}));
  assert.equal(imported.status,'succeeded',JSON.stringify(imported));
  const repair=await f.wait(f.lab.start('repair',{confirmed:true,cloneName:'base',revisionName:'fixed',candidateName:'lib.jar',dependency:'lib'},f.operator),f.operator);
  assert.equal(repair.status,'succeeded',JSON.stringify(repair));
  assert.match(repair.result.revisionDigest,/^[a-f0-9]{64}$/);
  const verification=await f.wait(f.lab.start('verify',{confirmed:true,revisionName:'fixed'},f.operator),f.operator);
  assert.equal(verification.status,'succeeded',JSON.stringify(verification));
  assert.equal(verification.result.revisionDigest,repair.result.revisionDigest);
  assert.equal(repair.result.findings.some(item=>item.kind==='potential-missing'&&item.dependency==='lib'),false);
  const updateSource=path.join(path.dirname(f.source),'main-update.jar');
  await fs.writeFile(updateSource,jar({id:'main',version:'2.0',depends:{lib:'>=2'}}));
  assert.equal((await f.wait(f.lab.start('import',{confirmed:true,source:updateSource,candidateName:'main-update.jar'}))).status,'succeeded');
  const update=await f.wait(f.lab.start('update',{confirmed:true,cloneName:'base',revisionName:'updated',targetName:'main.jar',candidateName:'main-update.jar'},f.operator),f.operator);
  assert.equal(update.status,'succeeded',JSON.stringify(update));
  assert.match(update.result.revisionDigest,/^[a-f0-9]{64}$/);
  assert.deepEqual(await f.lab.list(f.operator),{clones:['base'],revisions:['fixed','updated'],candidates:['lib.jar','main-update.jar']});
  assert.equal(await fs.readFile(path.join(f.server,'world.dat'),'utf8'),'untouched');
  assert.deepEqual(await fs.readdir(path.join(f.server,'mods')),['main.jar']);
  await assert.rejects(fs.lstat(path.join(f.server,'eula.txt')),{code:'ENOENT'});
  const duplicate=await f.wait(f.lab.start('import',{confirmed:true,source:f.source,candidateName:'lib.jar'}));
  assert.equal(duplicate.errorCode,'EEXIST');
});

test('an owner-approved Modrinth candidate can be reviewed, downloaded and used for offline repair', async t => {
  const content=jar({id:'lib',version:'2.1'}), sha512=createHash('sha512').update(content).digest('hex');
  const projectId='Abc12345',versionId='Vid12345',minecraft='1.20.1';
  const version={id:versionId,project_id:projectId,version_number:'2.1',status:'listed',loaders:['fabric'],game_versions:[minecraft],files:[{filename:'lib.jar',hashes:{sha512},size:content.length,file_type:null,url:`https://cdn.modrinth.com/data/${projectId}/versions/${versionId}/lib.jar`}]};
  const fetcher=async url=>String(url).includes('/project/')?new Response(JSON.stringify([version])):String(url).includes('/v2/version/')?new Response(JSON.stringify(version)):new Response(content);
  const f=await setup(t,fetcher);
  assert.equal((await f.lab.candidateOptions({projectId,minecraft,allowNetwork:true}))[0].files[0].sha512,sha512);
  await assert.rejects(f.lab.candidateOptions({projectId,minecraft,allowNetwork:true},f.operator),{code:'FORBIDDEN'});
  const download=await f.wait(f.lab.start('download',{confirmed:true,allowNetwork:true,projectId,versionId,minecraft,expectedSha512:sha512,candidateName:'lib.jar'}));
  assert.equal(download.status,'succeeded',JSON.stringify(download));
  const clone=await f.wait(f.lab.start('clone',{confirmed:true,serverJar:'server.jar',cloneName:'base'},f.operator),f.operator);
  assert.equal(clone.status,'succeeded');
  const repair=await f.wait(f.lab.start('repair',{confirmed:true,cloneName:'base',revisionName:'fixed',candidateName:'lib.jar',dependency:'lib'},f.operator),f.operator);
  assert.equal(repair.status,'succeeded',JSON.stringify(repair));
  assert.equal(repair.result.findings.some(item=>item.kind==='potential-missing'&&item.dependency==='lib'),false);
});

test('lab checks permissions, refuses running servers and supports cancellation', async t => {
  const f=await setup(t), viewer={id:'viewer',grants:[{role:'viewer',serverId:f.serverId}]};
  assert.throws(()=>f.lab.start('clone',{confirmed:true,serverJar:'server.jar',cloneName:'base'},viewer),{code:'FORBIDDEN'});
  assert.throws(()=>f.lab.start('import',{confirmed:true,source:f.source,candidateName:'lib.jar'},f.operator),{code:'FORBIDDEN'});
  f.setRunning(true);
  assert.throws(()=>f.lab.start('clone',{confirmed:true,serverJar:'server.jar',cloneName:'base'},f.operator),{code:'SERVER_RUNNING'});
  f.setRunning(false);
  const job=f.lab.start('clone',{confirmed:true,serverJar:'server.jar',cloneName:'base'},f.operator);
  assert.deepEqual(f.lab.cancel(job.jobId,f.operator),{accepted:true});
  assert.equal((await f.wait(job,f.operator)).status,'cancelled');
  assert.equal(f.isBusy(),false);
  f.revoke();
  const rejected=await f.wait(f.lab.start('clone',{confirmed:true,serverJar:'server.jar',cloneName:'retry'},f.operator));
  assert.equal(rejected.errorCode,'FORBIDDEN');
});
