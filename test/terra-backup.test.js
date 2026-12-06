import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { backup, listBackups } from '../src/backup.js';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-terra-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'level.dat'), 'world');
  return { root, source };
}

test('oversized manifest fails before promotion and cleans the staging directory', async (t) => {
  const { root, source } = await fixture(t);
  const destination = path.join(root, 'snapshot');
  await assert.rejects(backup(source, destination, {
    hooks: { beforeWriteManifest: ({ manifest }) => { manifest.padding = 'x'.repeat(16 * 1024 * 1024); } },
  }), /manifest exceeds the supported size limit/);
  assert.deepEqual(await fs.readdir(root), ['source']);
  assert.equal(await fs.readFile(path.join(source, 'level.dat'), 'utf8'), 'world');
});

test('interrupted backup leaves no visible completed snapshot', async (t) => {
  const { root, source } = await fixture(t);
  const backups = path.join(root, 'backups');
  await fs.mkdir(backups);
  const backupModule = pathToFileURL(path.resolve('src/backup.js')).href;
  const script = `import { backup } from ${JSON.stringify(backupModule)};
    await backup(process.argv[1], process.argv[2], { hooks: { onStageCreated() {
      console.log('stage-created'); return new Promise(() => { setInterval(() => {}, 1000); });
    } } });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, source, path.join(backups, 'snapshot')], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('backup did not reach staging')), 10000);
    child.stdout.once('data', () => { clearTimeout(timer); resolve(); });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', () => { clearTimeout(timer); reject(Error('backup exited before interruption')); });
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGKILL');
  await exited;
  assert.deepEqual(await listBackups(backups), []);
  assert.deepEqual(await fs.readdir(backups).then((names) => names.map((name) => name.startsWith('.vh-staging-'))), [true]);
  assert.equal(await fs.readFile(path.join(source, 'level.dat'), 'utf8'), 'world');
});
