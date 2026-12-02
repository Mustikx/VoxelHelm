import { test } from 'node:test'; import assert from 'node:assert/strict'; import { promises as fs } from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { analyzeLog,updateProperty,backup,restore,searchModrinth,runServer } from '../src/core.js';
test('diagnoses distinct patterns without inventing findings',()=>{assert.deepEqual(analyzeLog('normal startup'),[]); assert.deepEqual(analyzeLog('OutOfMemoryError\nCan.t keep up!').map(x=>x.code),['out-of-memory','server-overloaded'])});
test('configuration backup and validation',async t=>{const d=await fs.mkdtemp(path.join(os.tmpdir(),'mst-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));const f=path.join(d,'server.properties'); await fs.writeFile(f,'motd=old\n');const b=await updateProperty(f,'motd','new');assert.equal(await fs.readFile(b,'utf8'),'motd=old\n');assert.equal(await fs.readFile(f,'utf8'),'motd=new\n');await assert.rejects(updateProperty(f,'motd','x\ny'));await assert.rejects(updateProperty(f,'missing','x'));});
test('backup and restore do not overwrite or nest',async t=>{const d=await fs.mkdtemp(path.join(os.tmpdir(),'mst-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));let s=path.join(d,'server'),b=path.join(d,'backup'),r=path.join(d,'restored');await fs.mkdir(s);await fs.writeFile(path.join(s,'world'),'data');await assert.rejects(backup(s,path.join(s,'nested')));await backup(s,b);await assert.rejects(backup(s,b));await restore(b,r);assert.equal(await fs.readFile(path.join(r,'world'),'utf8'),'data')});
test('Modrinth result and errors',async()=>{let out=await searchModrinth('abc',async url=>{assert.equal(url.searchParams.get('query'),'abc');return {ok:true,json:async()=>({hits:[{slug:'a',title:'A',project_type:'mod',description:'ok'}]})}});assert.equal(out[0].slug,'a');await assert.rejects(searchModrinth('a',async()=>({ok:false,status:429})),/429/)});
test('rejects server jar traversal',()=>assert.throws(()=>runServer('.','../bad.jar')));

test('manual property edits preserve line endings and reject hidden definitions and continuations',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mst-properties-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'server.properties');
 const original='  motd : before\r\nserver-port=25565\nonline-mode=true\r';
 await fs.writeFile(file,original);
 await assert.rejects(updateProperty(file,'motd','broken\\'),/Invalid property/);
 assert.equal(await fs.readFile(file,'utf8'),original);
 await updateProperty(file,'motd','safe');
 assert.equal(await fs.readFile(file,'utf8'),original.replace('before','safe'));
 for(const duplicate of ['motd another','m\\u006ftd=another','other=continue\\\nmotd=another']){
  const ambiguous=original+'\n'+duplicate+'\n';
  await fs.writeFile(file,ambiguous);
  await assert.rejects(updateProperty(file,'motd','should not write'),/exactly once/);
  assert.equal(await fs.readFile(file,'utf8'),ambiguous);
 }
});

