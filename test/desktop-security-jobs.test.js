import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createDesktopSecurityJobs } from '../src/desktop-security-jobs.js';

test('desktop security jobs require opt-in, prevent overlap and cancel cleanly', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'vh-security-job-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'mods'));
  let calls=0;
  const jobs=createDesktopSecurityJobs({selectedServer:()=>root,fetcher:async()=>{calls++;throw Error('unexpected');}});
  assert.throws(()=>jobs.start({mode:'osv'}),{code:'CONSENT_REQUIRED'});
  const job=jobs.start({mode:'inventory'});
  assert.throws(()=>jobs.start({mode:'inventory'}),{code:'SCAN_BUSY'});
  assert.deepEqual(jobs.cancel(job.jobId),{accepted:true});
  await jobs.shutdown();
  assert.equal(jobs.status(job.jobId).status,'cancelled');
  assert.equal(calls,0);
});

test('delegated scans enforce current identity, mode permission and server scope', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-scan-scoped-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'mods'));
  const serverId = createHash('sha256').update(root).digest('hex');
  const viewer = { id: 'reader', grants: [{ role: 'viewer', serverId }] };
  let current = viewer;
  const jobs = createDesktopSecurityJobs({ selectedServer: () => root, resolvePrincipal: async id => current?.id === id ? current : null });
  assert.throws(() => jobs.start({ mode: 'osv', allowNetwork: true }, viewer), { code: 'FORBIDDEN' });
  const job = jobs.start({ mode: 'inventory' }, viewer);
  assert.throws(() => jobs.status(job.jobId, viewer, 'different'), { code: 'NOT_FOUND' });
  assert.throws(() => jobs.cancel(job.jobId, viewer, serverId), { code: 'FORBIDDEN' });
  current = null;
  await jobs.shutdown();
  assert.notEqual(jobs.status(job.jobId, viewer, serverId).status, 'succeeded');
});
