import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { acquireServerLock } from '../src/server-lock.js';

const execFileAsync = promisify(execFile);

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-lock-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const server = path.join(root, 'server');
  await fs.mkdir(server);
  return { root, server, state: path.join(root, '.voxelhelm') };
}

test('lock contention rejects a second owner and release preserves an unreadable replacement', async (t) => {
  const { server, state } = await fixture(t);
  const lock = await acquireServerLock(server, state);
  await assert.rejects(acquireServerLock(server, state), /already locked/);
  await fs.writeFile(lock.lockPath, 'not valid JSON');
  await lock.release();
  assert.equal(await fs.readFile(lock.lockPath, 'utf8'), 'not valid JSON');
  await assert.rejects(acquireServerLock(server, state), /already locked/);
});

test('CLI releases the shared lock when Java cannot be spawned', async (t) => {
  const { root, server, state } = await fixture(t);
  await fs.writeFile(path.join(server, 'server.jar'), 'test fixture');
  const env = { ...process.env, HOME: root, USERPROFILE: root };
  await assert.rejects(execFileAsync(process.execPath, [
    'src/cli.js', 'run', server, 'server.jar', path.join(root, 'missing-java'),
  ], { cwd: process.cwd(), env, timeout: 10000 }));
  const lock = await acquireServerLock(server, state);
  await lock.release();
});

test('CLI run holds the shared server lock until the child exits', async (t) => {
  const { root, server, state } = await fixture(t);
  await fs.writeFile(path.join(server, 'server.jar'), 'test fixture');
  let java;
  if (process.platform === 'win32') {
    java = path.join(root, 'java.exe');
    const source = path.join(root, 'mock.cs');
    await fs.writeFile(source, 'using System; class Mock { static void Main() { Console.WriteLine("ready"); Console.ReadLine(); } }');
    const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    await execFileAsync(csc, ['/nologo', `/out:${java}`, source], { timeout: 15000, windowsHide: true });
  } else {
    java = path.join(root, 'java');
    await fs.writeFile(java, '#!/bin/sh\necho ready\nread line\n', { mode: 0o755 });
  }
  const env = { ...process.env, HOME: root, USERPROFILE: root };
  const args = ['src/cli.js', 'run', server, 'server.jar', java];
  const first = spawn(process.execPath, args, { cwd: process.cwd(), env, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { if (!first.stdin.writableEnded) first.stdin.end('\n'); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('mock server did not start')), 10000);
    first.stdout.once('data', () => { clearTimeout(timer); resolve(); });
    first.once('error', (error) => { clearTimeout(timer); reject(error); });
    first.once('exit', () => { clearTimeout(timer); reject(Error('CLI exited before server started')); });
  });
  await assert.rejects(execFileAsync(process.execPath, args, { cwd: process.cwd(), env, timeout: 10000 }), /already locked/);
  await assert.rejects(acquireServerLock(server, state), /already locked/);
  const exited = new Promise((resolve) => first.once('exit', resolve));
  first.stdin.end('\n');
  assert.equal(await exited, 0);
  const lock = await acquireServerLock(server, state);
  await lock.release();
});
