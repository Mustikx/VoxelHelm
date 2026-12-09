import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeDesktopAction, desktopServerId, restrictDesktopResult } from '../src/desktop-access.js';
const selected = process.platform === 'win32' ? 'C:\\server' : '/server';
const id=desktopServerId(selected);
const viewer={id:'v',grants:[{role:'viewer',serverId:id}]};
const operator={id:'o',grants:[{role:'operator',serverId:id}]};
test('scoped permissions deny unknown and unsafe legacy actions',()=>{
  assert.equal(authorizeDesktopAction(viewer,'status',{},selected),id);
  assert.throws(()=>authorizeDesktopAction(viewer,'stop',{},selected),{code:'FORBIDDEN'});
  assert.equal(authorizeDesktopAction(operator,'stop',{},selected),id);
  assert.throws(()=>authorizeDesktopAction(operator,'stop',{force:true},selected),{code:'FORBIDDEN'});
  for(const action of ['start','select','command','backup-list','security-scan-start','remote-list','tuning-preview','repair-preview','spark-measure','unknown']) assert.throws(()=>authorizeDesktopAction(operator,action,{},selected),{code:'FORBIDDEN'});
  assert.throws(()=>authorizeDesktopAction(viewer,'status',{},selected+'-other'),{code:'FORBIDDEN'});
});
test('delegated status omits host paths, logs and backup metadata',()=>{
  const result=restrictDesktopResult('status',{running:true,serverState:'running',selected:'secret path',lines:['secret'],backupSchedule:{destination:'secret'},health:{status:'unknown'}});
  assert.equal(result.running,true);assert.equal('selected' in result,false);assert.equal('lines' in result,false);assert.equal('backupSchedule' in result,false);
});
