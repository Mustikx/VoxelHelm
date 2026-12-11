import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeDesktopAction, desktopServerId, restrictDesktopResult } from '../src/desktop-access.js';
const selected = process.platform === 'win32' ? 'C:\\server' : '/server';
const id=desktopServerId(selected);
const viewer={id:'v',grants:[{role:'viewer',serverId:id}]};
const operator={id:'o',grants:[{role:'operator',serverId:id}]};
test('scoped permissions deny unknown and unsafe legacy actions',()=>{
  assert.equal(authorizeDesktopAction(viewer,'status',{},selected),id);
  assert.equal(authorizeDesktopAction(viewer,'health-history',{},selected),id);
  assert.equal(authorizeDesktopAction(viewer,'automation-list',{},selected),id);
  assert.throws(()=>authorizeDesktopAction(viewer,'automation-rule-create',{},selected),{code:'FORBIDDEN'});
  assert.throws(()=>authorizeDesktopAction(viewer,'automation-rule-resume',{},selected),{code:'FORBIDDEN'});
  assert.equal(authorizeDesktopAction({id:'a',grants:[{role:'administrator',serverId:id}]},'automation-rule-resume',{},selected),id);
  const scheduler = { id: 'scheduler', grants: [{ permission: 'automation.manage', effect: 'allow', serverId: id }, { permission: 'server.stop', effect: 'allow', serverId: id }] };
  assert.equal(authorizeDesktopAction(scheduler,'automation-rule-create',{action:'server.stop'},selected),id);
  assert.throws(()=>authorizeDesktopAction(scheduler,'automation-rule-create',{action:'backup.create'},selected),{code:'FORBIDDEN'});
  assert.throws(()=>authorizeDesktopAction(viewer,'stop',{},selected),{code:'FORBIDDEN'});
  assert.equal(authorizeDesktopAction(operator,'stop',{},selected),id);
  assert.throws(()=>authorizeDesktopAction(operator,'stop',{force:true},selected),{code:'FORBIDDEN'});
  assert.equal(authorizeDesktopAction(viewer,'security-scan-start',{mode:'inventory'},selected),id);
  assert.throws(()=>authorizeDesktopAction(viewer,'security-scan-start',{mode:'osv'},selected),{code:'FORBIDDEN'});
  for(const action of ['start','select','command','backup-list','remote-list','tuning-preview','repair-preview','spark-measure','unknown']) assert.throws(()=>authorizeDesktopAction(operator,action,{},selected),{code:'FORBIDDEN'});
  assert.throws(()=>authorizeDesktopAction(viewer,'status',{},selected+'-other'),{code:'FORBIDDEN'});
});
test('delegated status omits host paths, logs and backup metadata',()=>{
  const result=restrictDesktopResult('status',{running:true,serverState:'running',selected:'secret path',lines:['secret'],backupSchedule:{destination:'secret'},health:{status:'unknown'}});
  assert.equal(result.running,true);assert.equal('selected' in result,false);assert.equal('lines' in result,false);assert.equal('backupSchedule' in result,false);
});
