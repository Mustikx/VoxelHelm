import {test} from 'node:test';import assert from 'node:assert/strict';import {promises as fs} from 'node:fs';import os from 'node:os';import path from 'node:path';import {deflateRawSync} from 'node:zlib';import {readModJar} from '../src/archive.js';import {inspectServer} from '../src/inspect.js';
function zip(files){let local=[],central=[],offset=0;for(const [filename,value] of Object.entries(files)){let n=Buffer.from(filename),data=Buffer.isBuffer(value)?value:Buffer.from(value),compressed=deflateRawSync(data),l=Buffer.alloc(30),c=Buffer.alloc(46);l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(8,8);l.writeUInt32LE(compressed.length,18);l.writeUInt32LE(data.length,22);l.writeUInt16LE(n.length,26);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(8,10);c.writeUInt32LE(compressed.length,20);c.writeUInt32LE(data.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);local.push(l,n,compressed);central.push(c,n);offset+=30+n.length+compressed.length}let cd=Buffer.concat(central),e=Buffer.alloc(22);e.writeUInt32LE(0x06054b50);e.writeUInt16LE(central.length/2,8);e.writeUInt16LE(central.length/2,10);e.writeUInt32LE(cd.length,12);e.writeUInt32LE(offset,16);return Buffer.concat([...local,cd,e])}
async function setup(t){let d=await fs.mkdtemp(path.join(os.tmpdir(),'mst-mods-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));return d}
test('reads Fabric nested JARs and aliases, reports client only',async t=>{let d=await setup(t);await fs.mkdir(path.join(d,'mods'));let inner=zip({'fabric.mod.json':JSON.stringify({id:'lib',version:'2',provides:['alias']})});let outer=zip({'fabric.mod.json':JSON.stringify({id:'outer',version:'1',environment:'client',depends:{alias:'>=2'},jars:[{file:'lib/inner.jar'}]}),'lib/inner.jar':inner});await fs.writeFile(path.join(d,'mods','outer.jar'),outer);let x=await inspectServer(d);assert.equal(x.items.length,2);assert.ok(x.findings.some(f=>f.kind==='client-only'));assert.ok(!x.findings.some(f=>f.kind==='potential-missing'))});
test('reads Forge NeoForge Quilt and plugin metadata',async t=>{let d=await setup(t);for(const [name,entry,text,expected] of [['forge','META-INF/mods.toml','modLoader="javafml"\nloaderVersion="[1,)"\n[[mods]]\nmodId="alpha"\nversion="1.0"','forge'],['neo','META-INF/neoforge.mods.toml','modLoader="javafml"\nloaderVersion="[1,)"\n[[mods]]\nmodId="beta"\nversion="1.0"','neoforge'],['quilt','quilt.mod.json',JSON.stringify({quilt_loader:{id:'quilter',version:'1',depends:[{id:'lib',versions:'*'}]}}),'quilt'],['plugin','plugin.yml','name: Example\nversion: 1.0\ndepend: [Vault]\n','bukkit']]){let f=path.join(d,name+'.jar');await fs.writeFile(f,zip({[entry]:text}));assert.equal((await readModJar(f))[0].loader,expected)}});
test('malformed metadata and declared missing nested jar are rejected',async t=>{let d=await setup(t),f=path.join(d,'bad.jar');await fs.writeFile(f,zip({'fabric.mod.json':'{'}));await assert.rejects(readModJar(f));await fs.writeFile(f,zip({'fabric.mod.json':JSON.stringify({id:'a',version:'1',jars:[{file:'missing.jar'}]})}));await assert.rejects(readModJar(f),/nested JAR missing/)});
test('plugin required dependencies reported without claiming certainty',async t=>{let d=await setup(t);await fs.mkdir(path.join(d,'plugins'));await fs.writeFile(path.join(d,'plugins','p.jar'),zip({'plugin.yml':'name: Demo\nversion: 1\ndepend: [Vault]\n'}));let r=await inspectServer(d);assert.equal(r.findings[0].kind,'potential-missing-plugin')});
test('Modrinth filtered releases require matching declared loader and Minecraft version',async()=>{const {compatibleVersions}=await import('../src/modrinth.js');let output=await compatibleVersions('demo','fabric','1.20.1',async u=>{assert.equal(u.searchParams.get('loaders'),'["fabric"]');return {ok:true,json:async()=>[{id:'a',version_number:'1',loaders:['fabric'],game_versions:['1.20.1']},{id:'b',version_number:'2',loaders:['forge'],game_versions:['1.20.1']}]}});assert.equal(output.length,1);await assert.rejects(compatibleVersions('../x','fabric','1.20.1'))});

test('Forge and NeoForge Jar-in-Jar discovers nested mod metadata',async t=>{
 let d=await setup(t);
 for(const [loader,entry] of [['forge','META-INF/mods.toml'],['neoforge','META-INF/neoforge.mods.toml']]){
  const descriptor=id=>'[[mods]]\nmodId="'+id+'"\nversion="1"';
  const nested='META-INF/jarjar/lib.jar';
  const file=path.join(d,loader+'.jar');
  await fs.writeFile(file,zip({[entry]:descriptor('outer'),'META-INF/jarjar/metadata.json':JSON.stringify({jars:[{path:nested}]}),[nested]:zip({[entry]:descriptor('library')})}));
  const mods=await readModJar(file);
  assert.equal(mods[1].id,'library');
  assert.equal(mods[1].nestedIn,nested);
  assert.match(mods[0].sha512,/^[0-9a-f]{128}$/);
 }
});
test('Modrinth hash matching checks returned file digest',async()=>{
 const {versionByHash}=await import('../src/modrinth.js');
 const hash='a'.repeat(128);
 assert.equal(await versionByHash(hash,async()=>({ok:true,json:async()=>({files:[]})})),null);
 const match=await versionByHash(hash,async url=>{
  assert.ok(url.endsWith(hash+'?algorithm=sha512'));
  return {ok:true,json:async()=>({files:[{hashes:{sha512:hash}}],project_id:'demo'})};
 });
 assert.equal(match.project,'demo');
});

test('archive reader rejects oversized files and oversized inflated metadata',async t=>{
 const d=await setup(t), file=path.join(d,'oversized.jar');
 await fs.writeFile(file,'');
 await fs.truncate(file,64*1024*1024+1);
 await assert.rejects(readModJar(file),/64 MiB/);
 await fs.writeFile(file,zip({'fabric.mod.json':' '.repeat(1024*1024+1)}));
 await assert.rejects(readModJar(file),/size limit/);
});

test('Fabric environment requirements show numeric mismatches with evidence',async t=>{let d=await setup(t);await fs.mkdir(path.join(d,'mods'));await fs.mkdir(path.join(d,'logs'));await fs.writeFile(path.join(d,'logs','latest.log'),'Loading Minecraft 1.16.5 with Fabric Loader 0.20.1\n');await fs.writeFile(path.join(d,'mods','example.jar'),zip({'fabric.mod.json':JSON.stringify({id:'example',version:'1',depends:{minecraft:'>=1.20',fabricloader:'>=0.21',java:'>=99'}})}));let report=await inspectServer(d);let bad=report.findings.filter(x=>x.kind==='environment-version-mismatch');assert.deepEqual(bad.map(x=>x.dependency).sort(),['fabricloader','java','minecraft']);assert.ok(bad.every(x=>x.evidence.length))});
