import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createModSecurityScanner } from '../src/mod-security.js';

const viewer = { id: 'owner', grants: [{ role: 'viewer', serverId: 'one' }] };
const denied = { id: 'owner', grants: [] };
function zip(files) {
  const local=[],central=[]; let offset=0;
  for(const [filename,text] of Object.entries(files)) {
    const n=Buffer.from(filename),data=Buffer.from(text),l=Buffer.alloc(30),c=Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt32LE(data.length,18);l.writeUInt32LE(data.length,22);l.writeUInt16LE(n.length,26);
    c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt32LE(data.length,20);c.writeUInt32LE(data.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);
    local.push(l,n,data);central.push(c,n);offset+=30+n.length+data.length;
  }
  const cd=Buffer.concat(central),e=Buffer.alloc(22);e.writeUInt32LE(0x06054b50);e.writeUInt16LE(Object.keys(files).length,8);e.writeUInt16LE(Object.keys(files).length,10);e.writeUInt32LE(cd.length,12);e.writeUInt32LE(offset,16);
  return Buffer.concat([...local,cd,e]);
}
const descriptor = 'META-INF/maven/org.apache.logging.log4j/log4j-core/pom.properties';
const properties = 'groupId=org.apache.logging.log4j\nartifactId=log4j-core\nversion=2.14.1\n';
async function setup(t, fetcher) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'vh-sec-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'mods'));
  await fs.writeFile(path.join(root,'mods','known.jar'),zip({[descriptor]:properties}));
  await fs.writeFile(path.join(root,'mods','unknown.jar'),zip({'fabric.mod.json':'{}'}));
  await fs.writeFile(path.join(root,'mods','bad.jar'),'not an archive');
  let current=viewer;
  const scanner=createModSecurityScanner({resolveServerRoot:async()=>root,resolvePrincipal:async()=>current,fetcher});
  return {root,scanner,setPrincipal:p=>{current=p;}};
}
const request={principal:viewer,serverId:'one'};

test('local inventory identifies Maven descriptors without contacting a service',async t=>{
  let calls=0;const f=await setup(t,async()=>{calls++;throw Error('unexpected');});
  const report=await f.scanner.inventory(request);
  assert.equal(calls,0);
  assert.equal(report.coverage,'partial');
  assert.equal(report.files.find(x=>x.file==='known.jar').status,'identified');
  assert.equal(report.files.find(x=>x.file==='unknown.jar').status,'unidentified');
  assert.equal(report.files.find(x=>x.file==='bad.jar').status,'unscannable');
  assert.deepEqual(report.coordinates,[{name:'org.apache.logging.log4j:log4j-core',version:'2.14.1'}]);
  await assert.rejects(f.scanner.scan(request),{code:'CONSENT_REQUIRED'});
  assert.equal(calls,0);
});

test('opted-in advisory scan sends only coordinates and follows pagination',async t=>{
  const calls=[];
  const f=await setup(t,async(url,init)=>{
    calls.push({url,init,body:JSON.parse(init.body)});
    const page=JSON.parse(init.body).queries[0].page_token;
    return new Response(JSON.stringify({results:[page?{vulns:[{id:'CVE-2021-44228'}]}:{vulns:[{id:'GHSA-jfh8-c2jp-5v3q'}],next_page_token:'page2'}]}),{status:200});
  });
  const report=await f.scanner.scan({...request,allowNetwork:true});
  assert.equal(report.networkUsed,true);assert.equal(calls.length,2);
  assert.equal(calls[0].url,'https://api.osv.dev/v1/querybatch');
  assert.equal(calls[0].init.redirect,'error');assert.equal(calls[0].init.credentials,'omit');
  assert.deepEqual(calls[0].body,{queries:[{package:{ecosystem:'Maven',name:'org.apache.logging.log4j:log4j-core'},version:'2.14.1'}]});
  assert.equal(calls[1].body.queries[0].page_token,'page2');
  assert.deepEqual(report.advisories[0].vulnerabilities.map(x=>x.id),['GHSA-jfh8-c2jp-5v3q','CVE-2021-44228']);
  assert.equal(report.advisories[0].complete,true);
});

test('reports bounded pagination and rejects malformed advisory identifiers',async t=>{
  let calls=0;const f=await setup(t,async()=>{calls++;return new Response(JSON.stringify({results:[{vulns:[{id:'CVE-2021-44228'}],next_page_token:'again'}]}),{status:200});});
  const report=await f.scanner.scan({...request,allowNetwork:true});
  assert.equal(calls,3);assert.equal(report.advisories[0].complete,false);
  const bad=createModSecurityScanner({resolveServerRoot:async()=>f.root,resolvePrincipal:async()=>viewer,fetcher:async()=>new Response(JSON.stringify({results:[{vulns:[{id:'../../etc'}]}]}),{status:200})});
  await assert.rejects(bad.scan({...request,allowNetwork:true}),{code:'INVALID_RESPONSE'});
});

test('revocation and cancellation prevent network disclosure',async t=>{
  let calls=0;const f=await setup(t,async()=>{calls++;throw Error('unexpected');});
  f.setPrincipal(denied);
  await assert.rejects(f.scanner.scan({...request,allowNetwork:true}),{code:'FORBIDDEN'});
  f.setPrincipal(viewer);
  const controller=new AbortController();controller.abort();
  await assert.rejects(f.scanner.scan({...request,allowNetwork:true},{signal:controller.signal}),{code:'CANCELLED'});
  assert.equal(calls,0);
});

test('caps oversized advisory result sets without claiming completeness',async t=>{
  const vulnerabilities=Array.from({length:501},(_,i)=>({id:'OSV-TEST-'+i}));
  const f=await setup(t,async()=>new Response(JSON.stringify({results:[{vulns:vulnerabilities}]}),{status:200}));
  const result=await f.scanner.scan({...request,allowNetwork:true});
  assert.equal(result.advisories[0].vulnerabilities.length,500);
  assert.equal(result.advisories[0].complete,false);
});

test('revocation after local inventory prevents disclosure to OSV',async t=>{
  let checks=0,calls=0;
  const f=await setup(t,async()=>{calls++;throw Error('unexpected');});
  const scanner=createModSecurityScanner({resolveServerRoot:async()=>f.root,resolvePrincipal:async()=>++checks===1?viewer:denied,fetcher:async()=>{calls++;throw Error('unexpected');}});
  await assert.rejects(scanner.scan({...request,allowNetwork:true}),{code:'FORBIDDEN'});
  assert.equal(calls,0);
});

test('rejects a linked mods directory',async t=>{
  const f=await setup(t,async()=>{throw Error('unexpected');});
  await fs.rm(path.join(f.root,'mods'),{recursive:true});
  const outside=await fs.mkdtemp(path.join(os.tmpdir(),'vh-sec-target-'));
  t.after(()=>fs.rm(outside,{recursive:true,force:true}));
  try { await fs.symlink(outside,path.join(f.root,'mods'),process.platform==='win32'?'junction':'dir'); }
  catch(error) { if(['EPERM','EACCES'].includes(error.code))return t.skip('Symlink privilege unavailable');throw error; }
  await assert.rejects(f.scanner.inventory(request),{code:'INVALID_ARGUMENT'});
});

test('inspects bounded nested JAR metadata and reports incomplete nested coverage',async t=>{
  const f=await setup(t,async()=>{throw Error('unexpected network');});
  const nested=zip({[descriptor]:properties});
  await fs.writeFile(path.join(f.root,'mods','nested.jar'),zip({'META-INF/jars/library.jar':nested}));
  await fs.writeFile(path.join(f.root,'mods','partial.jar'),zip({'bad.jar':'corrupt','deep.jar':zip({'inner.jar':nested})}));
  await fs.writeFile(path.join(f.root,'mods','many.jar'),zip(Object.fromEntries(Array.from({length:17},(_,i)=>['lib'+i+'.jar',zip({})]))));
  const report=await f.scanner.inventory(request);
  const complete=report.files.find(file=>file.file==='nested.jar');
  assert.equal(complete.nestedCoverage,'complete');
  assert.deepEqual(complete.coordinates,[{name:'org.apache.logging.log4j:log4j-core',version:'2.14.1'}]);
  const partial=report.files.find(file=>file.file==='partial.jar');
  assert.equal(partial.nestedCoverage,'partial');
  assert.equal(partial.status,'unidentified');
  assert.equal(report.files.find(file=>file.file==='many.jar').nestedCoverage,'partial');
  assert.ok(report.limitations.includes('NESTED_JAR_SCAN_BOUNDED'));
});

test('approved scans include identified nested Maven coordinates without sharing file names',async t=>{
  const bodies=[]; const f=await setup(t,async (_url,init)=>{const body=JSON.parse(init.body); bodies.push(body); return new Response(JSON.stringify({results:body.queries.map(()=>({vulns:[]}))}),{status:200});});
  const name='META-INF/maven/example.group/nested-lib/pom.properties';
  await fs.writeFile(path.join(f.root,'mods','container.jar'),zip({'META-INF/jars/dependency.jar':zip({[name]:'groupId=example.group\nartifactId=nested-lib\nversion=1.2.3\n'})}));
  const report=await f.scanner.scan({...request,allowNetwork:true});
  assert.ok(report.advisories.some(item=>item.name==='example.group:nested-lib' && item.version==='1.2.3'));
  assert.ok(bodies.flatMap(body=>body.queries).some(query=>query.package.name==='example.group:nested-lib'));
  assert.equal(JSON.stringify(bodies).includes('container.jar'),false);
});

test('revocation during an advisory query stops further pages and suppresses results', async t => {
  let calls = 0, revoke;
  const f = await setup(t, async () => {
    calls++;
    revoke();
    return new Response(JSON.stringify({ results: [{ vulns: [{ id: 'CVE-2021-44228' }], next_page_token: 'page2' }] }), { status: 200 });
  });
  revoke = () => f.setPrincipal(denied);
  await assert.rejects(f.scanner.scan({ ...request, allowNetwork: true }), { code: 'FORBIDDEN' });
  assert.equal(calls, 1);
});

test('inventory stops and withholds results when access is revoked mid-scan', async t => {
  const f = await setup(t, async () => { throw Error('unexpected'); });
  await assert.rejects(f.scanner.inventory(request, { onProgress(event) {
    if (event.completed === 1) f.setPrincipal(denied);
  } }), { code: 'FORBIDDEN' });
});
