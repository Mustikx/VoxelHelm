import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup } from '../src/backup.js';
import { createDesktopBackupJobs } from '../src/desktop-backup-jobs.js';

test('desktop job cancellation releases its exclusive mutation guard', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-job-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const server = path.join(root, 'server'), backups = path.join(root, 'backups'), recovered = path.join(root, 'recovered');
  await Promise.all([fs.mkdir(server), fs.mkdir(backups), fs.mkdir(recovered)]);
  await fs.writeFile(path.join(server, 'world.dat'), 'world');
  await backup(server, path.join(backups, 'snapshot'));
  let locked = false;
  const jobs = createDesktopBackupJobs({ selectedServer: () => server, serverRunning: () => false, acquireMutation() {
    if (locked) throw Error('locked'); locked = true; return () => { locked = false; };
  } });
  const job = jobs.start({ confirmed: true, backupRoot: backups, recoveryRoot: recovered, snapshotName: 'snapshot', destinationName: 'copy' });
  assert.equal(locked, true);
  assert.deepEqual(jobs.cancel(job.jobId), { accepted: true });
  await jobs.shutdown();
  assert.equal(jobs.status(job.jobId).status, 'cancelled');
  assert.equal(locked, false);
  assert.deepEqual(await fs.readdir(recovered), []);
});
