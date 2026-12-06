import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { checkAdvisorySessionLock } from '../src/world-lock.js';

test('Windows detects an external Java FileChannel lock before CLI start', {skip:process.platform !== 'win32'}, async (t) => {
  const javaHome = process.env.VOXELHELM_TEST_JAVA8_HOME || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Java', 'jre1.8.0_511');
  const jjs = path.join(javaHome, 'bin', 'jjs.exe');
  try { await fs.access(jjs); } catch { t.skip('Java 8 Nashorn runtime unavailable'); return; }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-java-lock-'));
  let holder;
  t.after(async () => {
    if (holder && holder.exitCode === null && holder.signalCode === null) {
      const exited = new Promise(resolve => holder.once('exit', resolve));
      holder.kill();
      await exited;
    }
    await fs.rm(root, {recursive:true, force:true});
  });
  const server = path.join(root, 'server');
  await fs.mkdir(path.join(server, 'world'), {recursive:true});
  const session = path.join(server, 'world', 'session.lock');
  await fs.writeFile(session, 'fixture');
  await fs.writeFile(path.join(server, 'server.jar'), 'fixture');
  const source = path.join(root, 'holder.js');
  await fs.writeFile(source, `var f = new (Java.type('java.io.RandomAccessFile'))(arguments[0], 'rw');
var held = f.getChannel().lock(); print('ready'); java.lang.System.in.read(); held.release(); f.close();`);
  holder = spawn(jjs, ['-J-Xmx64m', source, '--', session], {stdio:['pipe','pipe','pipe'], windowsHide:true});
  await new Promise((resolve, reject) => {
    holder.stdout.once('data', resolve);
    holder.once('error', reject);
    holder.once('exit', () => reject(Error('Java lock holder exited early')));
  });
  try {
    assert.equal((await checkAdvisorySessionLock(server, 'world')).activeLock, true);
    await assert.rejects(promisify(execFile)(process.execPath, ['src/cli.js', 'run', server, 'server.jar', jjs], {
      cwd:process.cwd(), env:{...process.env, HOME:root, USERPROFILE:root}, timeout:10000,
    }), /actively locked/);
  } finally {
    const exited = holder.exitCode !== null || holder.signalCode !== null ? Promise.resolve() : new Promise(resolve => holder.once('exit', resolve));
    if (!holder.stdin.writableEnded) holder.stdin.end('\n');
    await exited;
  }
  assert.equal((await checkAdvisorySessionLock(server, 'world')).activeLock, false);
});
