import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openCredentialStore } from '../src/credential-store.js';
import { authorize } from '../src/authorization.js';
const scope='a'.repeat(64);
async function temp(t) { const root=await fs.mkdtemp(path.join(os.tmpdir(),'vh-access-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return path.join(root,'credentials'); }

test('issues random credentials once, stores only hashes, persists and revokes',async t=>{
  const dir=await temp(t);let now=1_000_000;
  let store=await openCredentialStore(dir,{clock:()=>now});
  const issued=await store.issue({label:'reader',grants:[{role:'viewer',serverId:scope}],ttlSeconds:120});
  assert.match(issued.token,/^vh2_[A-Za-z0-9_-]{43}$/);
  const principal=store.authenticate(issued.token);
  assert.deepEqual(store.resolve(issued.id),principal);
  assert.equal(authorize(principal,'server.read',scope),true);
  assert.equal(authorize(principal,'server.stop',scope),false);
  const serialized=await fs.readFile(path.join(dir,'credentials.json'),'utf8');
  assert.equal(serialized.includes(issued.token),false);
  assert.equal(JSON.stringify(store.list()).includes('tokenHash'),false);
  await assert.rejects(openCredentialStore(dir,{clock:()=>now}),/locked/);
  await store.close();
  store=await openCredentialStore(dir,{clock:()=>now});
  assert.equal(store.authenticate(issued.token).id,issued.id);
  await store.revoke(issued.id);
  assert.equal(store.authenticate(issued.token),null);
  assert.equal(store.resolve(issued.id),null);
  await store.close();
  store=await openCredentialStore(dir,{clock:()=>now});
  assert.equal(store.authenticate(issued.token),null);
  await store.close();
});

test('expires credentials and rejects malformed grants and scopes',async t=>{
  const dir=await temp(t);let now=1_000;
  const store=await openCredentialStore(dir,{clock:()=>now});t.after(()=>store.close());
  await assert.rejects(store.issue(null),{code:'INVALID_ARGUMENT'});
  await assert.rejects(store.issue({label:'bad\nlabel',grants:[{role:'viewer',serverId:scope}],ttlSeconds:60}),{code:'INVALID_ARGUMENT'});
  await assert.rejects(store.issue({label:'bad',grants:[{role:'administrator',serverId:'path/to/server'}],ttlSeconds:60}),{code:'INVALID_ARGUMENT'});
  await assert.rejects(store.issue({label:'bad',grants:[{role:'viewer',permission:'server.stop',serverId:scope}],ttlSeconds:60}),{code:'INVALID_ARGUMENT'});
  await assert.rejects(store.issue({label:'bad',grants:[{permission:'unknown',effect:'allow',serverId:scope}],ttlSeconds:60}),{code:'INVALID_ARGUMENT'});
  const credential=await store.issue({label:'temporary',grants:[{permission:'server.stop',effect:'allow',serverId:scope}],ttlSeconds:60});
  assert.ok(store.authenticate(credential.token)); now+=60_000;
  assert.equal(store.authenticate(credential.token),null);
  assert.equal(store.resolve(credential.id),null);
  now=NaN;assert.equal(store.authenticate(credential.token),null);
});

test('corrupt state fails closed and remains untouched',async t=>{
  const dir=await temp(t);await fs.mkdir(dir,{recursive:true,mode:0o700});
  const file=path.join(dir,'credentials.json');await fs.writeFile(file,'{broken',{mode:0o600});
  await assert.rejects(openCredentialStore(dir),{code:'CORRUPT_STATE'});
  assert.equal(await fs.readFile(file,'utf8'),'{broken');
});
