import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { remoteOperation } from '../src/remote.js';

const target = { host:'game.example', port:2222, user:'operator', remotePath:'/srv/minecraft server' };

test('pins host keys and restricts SSH input to a fixed command and service', async () => {
  const calls = [];
  const execute = async (...args) => { calls.push(args); return 'ActiveState=active'; };
  await assert.rejects(remoteOperation('remote-list',{...target,host:'-oProxyCommand=x'},execute), /hostname/);
  await assert.rejects(remoteOperation('remote-list',{...target,remotePath:'/abc"\n!cmd.exe'},execute), /absolute SFTP path/);
  await assert.rejects(remoteOperation('remote-service',{...target,operation:'start',service:'minecraft.service'},execute), /Confirm/);
  await assert.rejects(remoteOperation('remote-service',{
    ...target,operation:'status',service:'minecraft.service; id',
  },execute), /unit name/);
  assert.equal(calls.length,0);
  assert.deepEqual(await remoteOperation('remote-service',{
    ...target, operation:'status', service:'minecraft.service',
  },execute), {output:'ActiveState=active'});
  assert.equal(calls[0][0],'ssh');
  assert.ok(calls[0][1].includes('-oStrictHostKeyChecking=yes'));
  assert.ok(calls[0][1].includes('-oForwardAgent=no'));
  assert.ok(calls[0][1].includes('-oPort=2222'));
  assert.deepEqual(calls[0][1].slice(-4),['show','--property=LoadState,ActiveState,SubState','--','minecraft.service']);
  await remoteOperation('remote-list',target,execute);
  assert.equal(calls[1][0],'sftp');
  assert.equal(calls[1][2].input,'@ls -la "/srv/minecraft server"\n');
});

test('downloads verified-by-SSH bytes without replacing a destination, even if one appears mid-transfer', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'mst-remote-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const file = path.join(directory,'downloaded.jar');
  const parameters = {...target,localPath:file,remotePath:'/file.jar',confirmed:true};
  const execute = async (_program,_args,{input,cwd})=>{
    assert.equal(input,'@get "/file.jar" payload\n');
    await fs.writeFile(path.join(cwd,'payload'),'file contents');
  };
  await remoteOperation('remote-download',parameters,execute);
  assert.equal(await fs.readFile(file,'utf8'),'file contents');
  await assert.rejects(remoteOperation('remote-download',parameters,execute), /already exists/);
  await fs.unlink(file);
  await assert.rejects(remoteOperation('remote-download',parameters,async (...args)=>{
    await execute(...args);
    await fs.writeFile(file,'external file');
  }), /EEXIST/);
  assert.equal(await fs.readFile(file,'utf8'),'external file');
  assert.deepEqual(await fs.readdir(directory),['downloaded.jar']);
  const result = await remoteOperation('remote-upload', {...target,localPath:file,confirmed:true}, async (program,args,{input,cwd})=>{
    assert.equal(program,'sftp');
    assert.equal(args.at(-1),'operator@game.example');
    assert.match(input, /@mkdir "\/srv\/minecraft server\/mst-upload-[0-9a-f-]+"/);
    assert.match(input, /@rename ".*\/\.incomplete" ".*\/downloaded\.jar"/);
    assert.equal(await fs.readFile(path.join(cwd,'payload'),'utf8'),'external file');
  });
  assert.match(result.path, /^\/srv\/minecraft server\/mst-upload-[0-9a-f-]+\/downloaded\.jar$/);
});
