import { execFile } from 'node:child_process';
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
