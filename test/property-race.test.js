import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { updateProperty } from '../src/core.js';

test('property update refuses a file changed while the backup is created', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mst-race-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'server.properties');
  await fs.writeFile(file, 'motd=old\n');
  const copyFile = fs.copyFile;
  fs.copyFile = async (...args) => {
    await copyFile(...args);
    await fs.writeFile(file, 'motd=external\n');
  };
  try {
    await assert.rejects(updateProperty(file, 'motd', 'new'), /changed during edit/);
    assert.equal(await fs.readFile(file, 'utf8'), 'motd=external\n');
    const backups = (await fs.readdir(dir)).filter(name => name.includes('.vh-backup-') || name.includes('.mst-backup-'));
    assert.equal(backups.length, 1);
    assert.equal(await fs.readFile(path.join(dir, backups[0]), 'utf8'), 'motd=old\n');
  } finally { fs.copyFile = copyFile; }
});
