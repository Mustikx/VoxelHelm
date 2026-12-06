import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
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

test('Windows case variants share the same server lock', { skip: process.platform !== 'win32' }, async (t) => {
  const { server, state } = await fixture(t);
  const lock = await acquireServerLock(server, state);
  try {
    await assert.rejects(acquireServerLock(server.toUpperCase(), state), /already locked/);
  } finally {
    await lock.release();
  }
});

test('concurrent stale-lock recovery cannot delete a new owner lock', async (t) => {
  const { server, state } = await fixture(t);
  const locks = path.join(state, 'locks');
  await fs.mkdir(locks, { recursive: true });
  const lockPath = path.join(locks, createHash('sha256').update(await fs.realpath(server)).digest('hex') + '.lock');
  await fs.writeFile(lockPath, JSON.stringify({ pid: 99999999, startedAt: '2020-01-01T00:00:00.000Z' }));

  const readFile = fs.readFile;
  let reads = 0, signalRead, releaseRead;
  const readReached = new Promise((resolve) => { signalRead = resolve; });
  const gate = new Promise((resolve) => { releaseRead = resolve; });
  fs.readFile = async (...args) => {
    const result = await readFile(...args);
    if (args[0] === lockPath && ++reads === 2) {
      signalRead();
      await gate;
    }
    return result;
  };
  try {
    const first = acquireServerLock(server, state);
    await readReached;
    await assert.rejects(acquireServerLock(server, state), /already locked/);
    releaseRead();
    const lock = await first;
    await assert.rejects(acquireServerLock(server, state), /already locked/);
    await lock.release();
    assert.deepEqual(await fs.readdir(locks), []);
  } finally {
    releaseRead();
    fs.readFile = readFile;
  }
});

test('interrupted recovery fails closed without deleting either lock', async (t) => {
  const { server, state } = await fixture(t);
  const locks = path.join(state, 'locks');
  await fs.mkdir(locks, { recursive: true });
  const lockPath = path.join(locks, createHash('sha256').update(await fs.realpath(server)).digest('hex') + '.lock');
  const stale = JSON.stringify({ pid: 99999999, startedAt: '2020-01-01T00:00:00.000Z' });
  await fs.writeFile(lockPath, stale);
  await fs.writeFile(lockPath + '.recovery', '');
  await assert.rejects(acquireServerLock(server, state), /already locked/);
  assert.equal(await fs.readFile(lockPath, 'utf8'), stale);
  assert.equal((await fs.stat(lockPath + '.recovery')).isFile(), true);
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
