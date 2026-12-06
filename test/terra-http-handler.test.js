import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { promisify } from 'node:util';

test('HTTP handler enforces host, origin, token, body limit, and CSP without a network client', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-http-handler-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const moduleUrl = pathToFileURL(path.resolve('src/desktop.js')).href;
  const script = `
    import assert from 'node:assert/strict';
    import { Readable } from 'node:stream';
    import { server, token } from ${JSON.stringify(moduleUrl)};
    if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
    const host = '127.0.0.1:' + server.address().port;
    const origin = 'http://' + host;
    async function request({ method = 'POST', url = '/api', headers = {}, body = JSON.stringify({action:'status'}) } = {}) {
      const req = Readable.from([Buffer.from(body)]);
      Object.assign(req, { method, url, headers: { host, origin, 'x-vh-token': token, ...headers } });
      return new Promise(resolve => {
        const response = { status: 200, headers: {}, setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
          writeHead(status, values = {}) { this.status = status; for (const [k,v] of Object.entries(values)) this.setHeader(k,v); },
          end(body) { resolve({ status:this.status, headers:this.headers, body:String(body || '') }); } };
        server.emit('request', req, response);
      });
    }
    try {
      assert.equal((await request({headers:{host:'evil.example'}})).status, 403);
      assert.equal((await request({headers:{origin:'https://evil.example'}})).status, 403);
      assert.equal((await request({headers:{'x-vh-token':'wrong'}})).status, 403);
      assert.equal((await request({body:'x'.repeat(16385)})).status, 400);
      const valid = await request();
      assert.equal(valid.status, 200);
      assert.equal(JSON.parse(valid.body).result.serverState, 'stopped');
      assert.match(valid.headers['content-security-policy'], /object-src 'none'/);
      assert.match(valid.headers['content-security-policy'], /frame-ancestors 'none'/);
      assert.equal((await request({method:'GET',url:'/../package.json'})).status, 403);
    } finally { await new Promise(resolve => server.close(resolve)); }
  `;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(), env: { ...process.env, HOME: home, USERPROFILE: home }, timeout: 10000,
  });
});

test('desktop handler starts and stops a managed process while holding the shared lock', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-desktop-handler-'));
  let holder;
  t.after(async () => {
    if (holder && holder.exitCode === null && holder.signalCode === null) {
      const exited = new Promise(resolve => holder.once('exit', resolve));
      holder.kill();
      await exited;
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  const serverDir = path.join(root, 'server');
  const javaHome = path.join(root, 'jdk');
  await fs.mkdir(serverDir);
  await fs.mkdir(path.join(javaHome, 'bin'), { recursive: true });
  await fs.writeFile(path.join(serverDir, 'server.jar'), 'test fixture');
  await fs.writeFile(path.join(serverDir, 'eula.txt'), 'eula=false\n');
  await fs.mkdir(path.join(serverDir, 'world'));
  await fs.writeFile(path.join(serverDir, 'world', 'session.lock'), 'fixture');
  const source = path.join(root, 'mock.cs');
  await fs.writeFile(source, `using System; using System.IO; class Mock { static void Main(string[] args) {
    foreach (var a in args) if (a == "-version") { Console.Error.WriteLine("openjdk version 21"); return; }
    Console.WriteLine("[INFO]: Done (0.1s)! For help, type help");
    string line; while ((line = Console.ReadLine()) != null) if (line.Trim() == "stop" && !File.Exists("hang")) return;
  } }`);
  const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  await promisify(execFile)(csc, ['/nologo', `/out:${path.join(javaHome, 'bin', 'java.exe')}`, source], { timeout: 15000 });
  const holderSource = path.join(root, 'holder.cs');
  const holderExe = path.join(root, 'holder.exe');
  await fs.writeFile(holderSource, `using System; using System.IO; class Holder { static void Main(string[] a) {
    using (var file = new FileStream(a[0], FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite)) {
      file.Lock(0, 1); Console.WriteLine("ready"); Console.ReadLine(); file.Unlock(0, 1);
    } } }`);
  await promisify(execFile)(csc, ['/nologo', `/out:${holderExe}`, holderSource], { timeout: 15000 });
  holder = spawn(holderExe, [path.join(serverDir, 'world', 'session.lock')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  await new Promise((resolve, reject) => {
    holder.stdout.once('data', resolve);
    holder.once('error', reject);
    holder.once('exit', () => reject(Error('External lock holder exited early')));
  });
  const desktopUrl = pathToFileURL(path.resolve('src/desktop.js')).href;
  const lockUrl = pathToFileURL(path.resolve('src/server-lock.js')).href;
  const script = `
    import assert from 'node:assert/strict';
    import { promises as fs } from 'node:fs';
    import net from 'node:net';
    import path from 'node:path';
    import { Readable } from 'node:stream';
    import { setTimeout as delay } from 'node:timers/promises';
    import { ChildProcess, execFile } from 'node:child_process';
    import { promisify } from 'node:util';
    import { server, token, shutdownManagedServer } from ${JSON.stringify(desktopUrl)};
    import { acquireServerLock } from ${JSON.stringify(lockUrl)};
    if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const dir = process.env.TEST_SERVER;
    await fs.writeFile(path.join(dir, 'server.properties'), 'server-ip=127.0.0.1\\nserver-port=' + port + '\\n');
    const host = '127.0.0.1:' + server.address().port;
    async function call(action, data = {}) {
      const req = Readable.from([Buffer.from(JSON.stringify({action,data}))]);
      Object.assign(req, { method:'POST', url:'/api', headers:{host, origin:'http://' + host, 'x-vh-token':token} });
      return new Promise(resolve => {
        const res = { status:200, setHeader() {}, writeHead(status) { this.status=status; },
          end(body) { resolve({status:this.status, body:JSON.parse(String(body))}); } };
        server.emit('request', req, res);
      });
    }
    try {
      assert.equal((await call('select', {path:dir})).status, 200);
      if (process.env.TEST_EXPECT_LOCKED === '1') {
        await assert.rejects(promisify(execFile)(process.execPath, ['src/cli.js', 'run', dir, 'server.jar',
          path.join(process.env.JAVA_HOME, 'bin', 'java.exe')], {cwd:process.cwd(), timeout:10000}), /actively locked/);
        const blocked = await call('start', {jar:'server.jar'});
        assert.equal(blocked.status, 400);
        assert.match(blocked.body.error, /actively locked/);
        assert.equal((await call('status')).body.result.lastFailureCode, 'folder-locked');
        const released = await acquireServerLock(dir, path.join(process.env.USERPROFILE, '.voxelhelm'));
        await released.release();
      } else {
      const started = await call('start', {jar:'server.jar'});
      assert.equal(started.status, 200);
      assert.equal(started.body.result.warnings[0].code, 'live-server-warning');
      assert.equal(started.body.result.warnings[0].activeLock, false);
      await assert.rejects(acquireServerLock(dir, path.join(process.env.USERPROFILE, '.voxelhelm')), /already locked/);
      await assert.rejects(promisify(execFile)(process.execPath, ['src/cli.js', 'run', dir, 'server.jar',
        path.join(process.env.JAVA_HOME, 'bin', 'java.exe')], {cwd:process.cwd(), timeout:10000}), /already locked/);
      assert.equal((await call('start', {jar:'server.jar'})).status, 400);
      assert.equal((await call('stop')).status, 200);
      let status;
      for (let i=0; i<100; i++) {
        status = (await call('status')).body.result;
        if (!status.running) break;
        await delay(50);
      }
      assert.equal(status.running, false);
      assert.equal(status.serverState, 'stopped');
      assert.equal(await fs.readFile(path.join(dir, 'eula.txt'), 'utf8'), 'eula=false\\n');
      const lock = await acquireServerLock(dir, path.join(process.env.USERPROFILE, '.voxelhelm'));
      await lock.release();
      await fs.writeFile(path.join(dir, 'hang'), 'fixture');
      assert.equal((await call('start', {jar:'server.jar'})).status, 200);
      for (let i=0; i<100; i++) {
        status = (await call('status')).body.result;
        if (status.serverState === 'running') break;
        await delay(50);
      }
      assert.equal(status.serverState, 'running');
      const restart = await call('restart', {jar:'server.jar'});
      assert.equal(restart.status, 400);
      assert.match(restart.body.error, /restart cancelled/);
      assert.equal((await call('status')).body.result.serverState, 'running');
      assert.equal((await call('stop')).status, 200);
      for (let i=0; i<100; i++) {
        status = (await call('status')).body.result;
        if (status.serverState === 'running' && status.lines.some(line => line.includes('stop timed out'))) break;
        await delay(50);
      }
      assert.equal(status.serverState, 'running');
      assert.ok(status.lines.some(line => line.includes('stop timed out')));
      const originalKill = ChildProcess.prototype.kill;
      ChildProcess.prototype.kill = function() {
        process.nextTick(() => this.emit('error', Object.assign(Error('termination denied'), {code:'EPERM'})));
        return false;
      };
      try {
        await assert.rejects(shutdownManagedServer({timeoutMs:50}), /did not exit/);
        await assert.rejects(acquireServerLock(dir, path.join(process.env.USERPROFILE, '.voxelhelm')), /already locked/);
        assert.equal((await call('status')).body.result.running, true);
        const failedForce = await call('stop', {force:true});
        assert.equal(failedForce.status, 400);
        assert.match(failedForce.body.error, /did not exit/);
        await assert.rejects(acquireServerLock(dir, path.join(process.env.USERPROFILE, '.voxelhelm')), /already locked/);
        assert.equal((await call('status')).body.result.running, true);
      } finally { ChildProcess.prototype.kill = originalKill; }
      assert.equal((await call('stop', {force:true})).status, 200);
      assert.equal((await call('status')).body.result.running, false);
      const busy = net.createServer();
      await new Promise((resolve, reject) => { busy.once('error', reject); busy.listen(port, '127.0.0.1', resolve); });
      try {
        assert.equal((await call('start', {jar:'server.jar'})).status, 400);
        assert.equal((await call('status')).body.result.lastFailureCode, 'port-in-use');
      } finally { await new Promise(resolve => busy.close(resolve)); }
      }
    } finally {
      await shutdownManagedServer({timeoutMs:1000});
      await new Promise(resolve => server.close(resolve));
    }
  `;
  const env = { ...process.env, HOME: root, USERPROFILE: root, JAVA_HOME: javaHome, TEST_SERVER: serverDir, VOXELHELM_STOP_TIMEOUT_MS: '300' };
  try {
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(), env: { ...env, TEST_EXPECT_LOCKED: '1' }, timeout: 20000,
    });
  } finally {
    const exited = holder.exitCode !== null || holder.signalCode !== null ? Promise.resolve() : new Promise(resolve => holder.once('exit', resolve));
    if (!holder.stdin.writableEnded) holder.stdin.end('\n');
    await exited;
  }
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(), env: { ...env, TEST_EXPECT_LOCKED: '0' }, timeout: 20000,
  });
});
