import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { deflateRawSync } from 'node:zlib';
import { BACKUP_MANIFEST_FILE, backup, restore, verifyBackup } from '../src/backup.js';
import { readModJar } from '../src/archive.js';
import { resolveJava, resolveJavaStrict } from '../src/environment.js';
import { jarMetadata } from '../src/inspect.js';

const execFileAsync = promisify(execFile);

async function makeTempDir(t, prefix = 'vh-challenger-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeZip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [filename, value] of Object.entries(files)) {
    const n = Buffer.from(filename, 'utf8');
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    const compressed = deflateRawSync(data);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(20, 4);
    l.writeUInt16LE(8, 8);
    l.writeUInt32LE(compressed.length, 18);
    l.writeUInt32LE(data.length, 22);
    l.writeUInt16LE(n.length, 26);

    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(compressed.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);

    local.push(l, n, compressed);
    central.push(c, n);
    offset += 30 + n.length + compressed.length;
  }
  const cd = Buffer.concat(central);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(Object.keys(files).length, 8);
  e.writeUInt16LE(Object.keys(files).length, 10);
  e.writeUInt32LE(cd.length, 12);
  e.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, e]);
}

async function buildMockJavaHome(rootDir) {
  const javaHome = path.join(rootDir, 'mock-jdk');
  const binDir = path.join(javaHome, 'bin');
  await fs.mkdir(binDir, { recursive: true });

  if (process.platform === 'win32') {
    const csc = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe'
    );
    const csPath = path.join(rootDir, 'MockJava.cs');
    const exePath = path.join(binDir, 'java.exe');
    const source = `using System;
using System.IO;
class MockJava {
  static int Main(string[] args) {
    foreach (string a in args) {
      if (a == "-version") {
        Console.Error.WriteLine("openjdk version \\"21.0.1\\" 2023-10-17");
        return 0;
      }
      if (a == "-XshowSettings:properties") {
        Console.Error.WriteLine("    java.home = " + Path.GetDirectoryName(Path.GetDirectoryName(typeof(MockJava).Assembly.Location)));
      }
    }
    string modeFile = Path.Combine(Directory.GetCurrentDirectory(), "mock-mode.txt");
    string mode = File.Exists(modeFile) ? File.ReadAllText(modeFile).Trim() : "run-stop";
    if (mode == "eula") {
      Console.WriteLine("[00:00:00 INFO]: You need to agree to the EULA in order to run the server. Go to eula.txt for more info.");
      return 0;
    }
    if (mode == "crash") {
      Console.Error.WriteLine("Fatal crash");
      return 2;
    }
    Console.WriteLine("[00:00:00 INFO]: Done (0.100s)! For help, type \\"help\\"");
    Console.Out.Flush();
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      if (mode != "hang-stop" && line.Trim() == "stop") {
        Console.WriteLine("[00:00:01 INFO]: Stopping server");
        Console.Out.Flush();
        return 0;
      }
    }
    return 0;
  }
}`;
    await fs.writeFile(csPath, source, 'utf8');
    await execFileAsync(csc, ['/nologo', `/out:${exePath}`, csPath], { timeout: 60000, windowsHide: true });
    return { javaHome, javaBin: exePath };
  }

  const binPath = path.join(binDir, 'java');
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const args = process.argv.slice(2);
if (args.includes('-version')) {
  if (args.includes('-XshowSettings:properties')) {
    console.error('    java.home = ' + path.dirname(path.dirname(__filename)));
  }
  console.error('openjdk version "21.0.1" 2023-10-17');
  process.exit(0);
}
const modeFile = path.join(process.cwd(), 'mock-mode.txt');
const mode = fs.existsSync(modeFile) ? fs.readFileSync(modeFile, 'utf8').trim() : 'run-stop';
if (mode === 'eula') {
  console.log('[00:00:00 INFO]: You need to agree to the EULA in order to run the server. Go to eula.txt for more info.');
  process.exit(0);
}
if (mode === 'crash') {
  console.error('Fatal crash');
  process.exit(2);
}
console.log('[00:00:00 INFO]: Done (0.100s)! For help, type "help"');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (mode !== 'hang-stop' && line.trim() === 'stop') {
    console.log('[00:00:01 INFO]: Stopping server');
    process.exit(0);
  }
});
`;
  await fs.writeFile(binPath, script, { mode: 0o755 });
  return { javaHome, javaBin: binPath };
}

async function startDesktop(t, env = {}) {
  const proc = spawn(process.execPath, ['src/desktop.js'], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
  });
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  t.after(async () => {
    try { proc.kill('SIGTERM'); } catch {}
    await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
    if (proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill('SIGKILL'); } catch {}
    }
    proc.stdout?.destroy();
    proc.stderr?.destroy();
    proc.stdin?.destroy();
  });
  let out = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('desktop startup timeout: ' + out)), 8000);
    proc.stdout.on('data', (c) => {
      out += c;
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/#\w+/);
      if (m) {
        clearTimeout(timer);
        resolve(new URL(m[0]));
      }
    });
    proc.stderr.on('data', (c) => {
      out += c;
    });
    proc.on('error', reject);
  });
  const call = async (action, data = {}) => {
    const r = await fetch(url.origin + '/api', {
      method: 'POST',
      headers: {
        origin: url.origin,
        'x-vh-token': url.hash.slice(1),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ action, data }),
    });
    return { status: r.status, body: await r.json() };
  };
  return { proc, url, call };
}

async function pollStatus(call, pred, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = (await call('status')).body.result;
    if (pred(last)) return last;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw Error('pollStatus timeout: ' + JSON.stringify(last));
}

async function waitFor(pred, label = 'condition', timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw Error('waitFor timeout: ' + label);
}

function createMockElement(id = '', tagName = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  const children = [];
  const classSet = new Set();
  const styleProps = new Map();
  const el = {
    id,
    tagName: tagName.toUpperCase(),
    value: '',
    valueAsNumber: NaN,
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    scrollTop: 0,
    scrollHeight: 0,
    min: '',
    max: '',
    step: '',
    placeholder: '',
    validity: { badInput: false, valid: true },
    dataset: {},
    style: {
      setProperty(k, v) {
        styleProps.set(k, String(v));
      },
      getPropertyValue(k) {
        return styleProps.get(k) || '';
      },
    },
    classList: {
      toggle(cls, force) {
        if (force === undefined) {
          if (classSet.has(cls)) classSet.delete(cls);
          else classSet.add(cls);
          return classSet.has(cls);
        }
        if (force) classSet.add(cls);
        else classSet.delete(cls);
        return force;
      },
      contains(cls) {
        return classSet.has(cls);
      },
      add(cls) {
        classSet.add(cls);
      },
      remove(cls) {
        classSet.delete(cls);
      },
    },
    get className() {
      return [...classSet].join(' ');
    },
    set className(val) {
      classSet.clear();
      for (const p of String(val || '').split(/\s+/).filter(Boolean)) classSet.add(p);
    },
    get children() {
      return children;
    },
    get textContent() {
      return children.length === 0 ? el._text || '' : children.map((c) => c.textContent).join('');
    },
    set textContent(val) {
      children.length = 0;
      el._text = String(val ?? '');
    },
    _text: '',
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'hidden') el.hidden = true;
      if (k === 'placeholder') el.placeholder = String(v);
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'hidden') el.hidden = false;
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    append(...nodes) {
      children.push(...nodes);
    },
    replaceChildren(...nodes) {
      children.length = 0;
      el._text = '';
      children.push(...nodes);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      if (typeof el[`on${type}`] === 'function') el[`on${type}`](event);
      for (const fn of listeners.get(type) || []) fn(event);
    },
    click() {
      el.dispatch('click', { preventDefault() {} });
    },
    showModal() {
      el.open = true;
    },
    close() {
      el.open = false;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
      function walk(node) {
        for (const child of node.children) {
          if (attrMatch) {
            const [, attrName, attrVal] = attrMatch;
            const dataKey = attrName.startsWith('data-')
              ? attrName.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
              : null;
            const actual =
              dataKey && child.dataset && dataKey in child.dataset ? child.dataset[dataKey] : child.getAttribute(attrName);
            if (actual !== null && actual !== undefined && (attrVal === undefined || actual === attrVal)) out.push(child);
          }
          walk(child);
        }
      }
      walk(el);
      return out;
    },
  };
  return el;
}

test('Live E2E: real ui/app.js wired to live desktop.js HTTP backend for properties, backups, legacy restore gate, and lastFailureCode', async (t) => {
  const dir = await makeTempDir(t, 'vh-e2e-live-');
  const { javaHome } = await buildMockJavaHome(dir);
  const homeDir = path.join(dir, 'home');
  const srvDir = path.join(dir, 'ServerLive');
  const bakRoot = path.join(dir, 'backups');
  await fs.mkdir(homeDir);
  await fs.mkdir(path.join(srvDir, 'world'), { recursive: true });
  await fs.mkdir(bakRoot);
  await fs.writeFile(
    path.join(srvDir, 'server.properties'),
    'server-port=25565\ncustom.mod.flag=true\nlevel-type=minecraft:normal\n',
    'utf8'
  );
  await fs.writeFile(path.join(srvDir, 'world', 'level.dat'), 'live-world-bytes');
  await fs.writeFile(path.join(srvDir, 'server.jar'), 'mock-jar');
  await fs.writeFile(path.join(srvDir, 'eula.txt'), 'eula=false\r\n# untouched\r\n', 'utf8');

  const desk = await startDesktop(t, { USERPROFILE: homeDir, HOME: homeDir, JAVA_HOME: javaHome });
  const origin = desk.url.origin;
  const tok = desk.url.hash.slice(1);

  globalThis.__VH_MANUAL_INIT__ = true;
  const uiApp = await import('../src/ui/app.js');

  const byId = new Map();
  const make = (id, tag = 'div') => {
    const el = createMockElement(id, tag);
    if (id) byId.set(id, el);
    return el;
  };
  const body = make('', 'body');
  const ids = [
    'shell', 'collapse', 'selectedName', 'selectedBadge', 'selected', 'copyPath', 'browse', 'folder', 'select',
    'noticeBar', 'notice', 'noticeClose', 'inspect', 'overviewEmpty', 'overviewContent', 'overviewPlatform',
    'overviewCpu', 'overviewRam', 'overviewStatus', 'serverType', 'overviewTable', 'overviewSummary',
    'overviewBrowse', 'status', 'jar', 'start', 'restart', 'stop', 'forceStop', 'lifecycleFailure',
    'consoleCount', 'consoleFollow', 'consoleCopy', 'consoleClear', 'console', 'command', 'send',
    'railStatus', 'railFailureItem', 'railFailure', 'railJar', 'railCpu', 'railCpuBar', 'railRam',
    'railHostCpu', 'railHostCpuBar', 'railHostRam', 'railHostRamBar', 'logpath', 'analyzefile', 'analyze',
    'diagnostics', 'repairPreview', 'repairResults', 'ollamaRefresh', 'aiForm', 'aiEnabled', 'ollamaStatus',
    'ollamaModels', 'aiFields', 'aiModel', 'aiPrompt', 'aiSend', 'aiWait', 'aiAnswer', 'modsCount',
    'modsFilter', 'inventory', 'query', 'search', 'mcversion', 'loader', 'versions', 'results', 'findings',
    'appmemory', 'processCpu', 'perfCpuBar', 'processRam', 'cpu', 'hostCpuBar', 'ram', 'hostRamBar',
    'cpuChart', 'cpuChartEmpty', 'cpuChartFoot', 'ramChart', 'ramChartEmpty', 'ramChartFoot',
    'serverRamChart', 'serverRamChartEmpty', 'serverRamChartFoot', 'sparkMeasure', 'sparkTps',
    'sparkMedian', 'sparkP95', 'sparkState', 'tuningPreview', 'tuningResults', 'propFilter',
    'propertiesList', 'propTypeBadge', 'propertyKey', 'propHelpText', 'propControlBool', 'propControlEnum',
    'propControlNum', 'propertyValue', 'propertySave', 'historyRefresh', 'propertyHistory', 'destination',
    'backup', 'backupWarnings', 'source', 'backupVerify', 'restore', 'backupVerifyResult', 'scheduleForm',
    'scheduleDestination', 'scheduleMinutes', 'scheduleManaged', 'scheduleSave', 'scheduleDisable',
    'scheduleState', 'backupListRefresh', 'backupList', 'sshHost', 'sshPort', 'sshUser', 'sshKnownHosts',
    'sshIdentity', 'remotePath', 'remoteLocalPath', 'remoteList', 'remoteDownload', 'remoteUpload',
    'service', 'remoteStatus', 'remoteStart', 'remoteStop', 'remoteRestart', 'remoteOutput', 'language',
    'theme', 'statusFooter', 'footerServer', 'footerBackend', 'main', 'confirmDialog', 'confirmTitle',
    'confirmMessage', 'confirmDetail', 'confirmCancel', 'confirmOk',
  ];
  for (const id of ids) make(id);
  const boolTrue = make('', 'button');
  boolTrue.dataset.boolVal = 'true';
  const boolFalse = make('', 'button');
  boolFalse.dataset.boolVal = 'false';
  byId.get('propControlBool').append(boolTrue, boolFalse);
  byId.get('consoleFollow').checked = true;

  const prevGlobals = {
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    fetch: globalThis.fetch,
  };
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.document = prevGlobals.document;
    globalThis.localStorage = prevGlobals.localStorage;
    globalThis.sessionStorage = prevGlobals.sessionStorage;
    globalThis.fetch = prevGlobals.fetch;
    uiApp.setActivePropertySchema(null);
  });

  globalThis.document = {
    documentElement: { lang: 'en' },
    body,
    getElementById(id) {
      return byId.get(id) || null;
    },
    createElement(tag) {
      return createMockElement('', tag);
    },
    createElementNS(_ns, tag) {
      return createMockElement('', tag);
    },
    querySelectorAll(sel) {
      return sel === '[data-bool-val]' ? [boolTrue, boolFalse] : [];
    },
  };
  globalThis.localStorage = { lang: 'en', theme: 'dark' };
  globalThis.sessionStorage = { vhToken: tok };
  globalThis.fetch = (url, init = {}) => {
    const isRel = String(url).startsWith('/');
    const target = isRel ? origin + url : url;
    return realFetch(target, isRel ? { ...init, headers: { ...(init.headers || {}), origin } } : init);
  };

  uiApp.initApp({ poll: false });

  // 1. Select server folder via UI -> live desktop.js properties-read + schema
  byId.get('folder').value = srvDir;
  byId.get('select').click();
  await waitFor(
    () =>
      byId.get('selectedName').textContent === 'ServerLive' &&
      uiApp.getActivePropertySchema()?.booleanKeys?.has('pvp'),
    'select server UI update',
    12000
  );
  assert.equal(byId.get('selectedName').textContent, 'ServerLive');
  assert.equal(uiApp.getActivePropertySchema().booleanKeys.has('pvp'), true);

  // 2. Reject server-port=99999 in UI and preserve custom.mod.flag as string
  byId.get('propertyKey').value = 'server-port';
  byId.get('propertyKey').dispatch('input');
  byId.get('propControlNum').value = '99999';
  byId.get('propControlNum').dispatch('input');
  byId.get('propertySave').click();
  await waitFor(() => /outside supported range/.test(byId.get('notice').textContent), 'invalid port notice');
  assert.match(byId.get('notice').textContent, /outside supported range/);

  byId.get('propertyKey').value = 'custom.mod.flag';
  byId.get('propertyValue').value = 'true';
  byId.get('propertyKey').dispatch('input');
  assert.equal(byId.get('propertyValue').hidden, false);
  assert.equal(byId.get('propControlBool').hidden, true);
  byId.get('propertyValue').value = 'false';
  byId.get('propertySave').click();
  await waitFor(() => byId.get('confirmDialog').open === true, 'confirm property dialog');
  byId.get('confirmOk').click();
  await waitFor(
    async () => /custom\.mod\.flag=false/.test(await fs.readFile(path.join(srvDir, 'server.properties'), 'utf8')),
    'property saved'
  );
  assert.match(await fs.readFile(path.join(srvDir, 'server.properties'), 'utf8'), /custom\.mod\.flag=false/);

  // 3. Backup, verify, list, and legacy restore gating through live desktop.js
  const snapPath = path.join(bakRoot, 'live-snap');
  byId.get('destination').value = snapPath;
  byId.get('backup').click();
  await waitFor(() => /live-snap/.test(byId.get('notice').textContent), 'backup notice');
  assert.match(byId.get('notice').textContent, /live-snap/);

  const legacySnap = path.join(bakRoot, 'legacy-snap');
  await fs.mkdir(path.join(legacySnap, 'world'), { recursive: true });
  await fs.writeFile(path.join(legacySnap, 'world', 'level.dat'), 'old-data');
  byId.get('scheduleDestination').value = bakRoot;
  byId.get('backupListRefresh').click();
  await waitFor(
    () =>
      /legacy-snap/.test(byId.get('backupList').textContent) &&
      /live-snap/.test(byId.get('backupList').textContent),
    'backup list refresh'
  );
  assert.match(byId.get('backupList').textContent, /legacy-snap/);
  assert.match(byId.get('backupList').textContent, /live-snap/);

  const restoreBlocked = path.join(dir, 'restore-blocked');
  byId.get('source').value = legacySnap;
  byId.get('destination').value = restoreBlocked;
  byId.get('restore').click();
  await waitFor(() => byId.get('confirmDialog').open === true, 'restore confirm dialog');
  assert.equal(byId.get('confirmDialog').open, true);
  byId.get('confirmCancel').click();
  await waitFor(() => byId.get('confirmDialog').open === false, 'restore cancel closed');
  await assert.rejects(fs.lstat(restoreBlocked), { code: 'ENOENT' });

  const restoreAllowed = path.join(dir, 'restore-allowed');
  byId.get('destination').value = restoreAllowed;
  byId.get('restore').click();
  await waitFor(() => byId.get('confirmDialog').open === true, 'restore confirm dialog 2');
  byId.get('confirmOk').click();
  await waitFor(() => byId.get('backupWarnings').hidden === false, 'restore warnings visible');
  assert.equal(await fs.readFile(path.join(restoreAllowed, 'world', 'level.dat'), 'utf8'), 'old-data');
  assert.equal(byId.get('backupWarnings').hidden, false);

  // 4. Lifecycle status.lastFailureCode transitions rendered in UI
  await fs.writeFile(path.join(srvDir, 'mock-mode.txt'), 'eula', 'utf8');
  assert.equal((await desk.call('start', { jar: 'server.jar' })).status, 200);
  await pollStatus(desk.call, (s) => !s.running);
  await uiApp.refreshStatus();
  assert.equal(byId.get('status').textContent, 'Stopped');
  assert.match(byId.get('lifecycleFailure').textContent, /EULA/i);
  assert.equal(await fs.readFile(path.join(srvDir, 'eula.txt'), 'utf8'), 'eula=false\r\n# untouched\r\n');

  await fs.writeFile(path.join(srvDir, 'mock-mode.txt'), 'crash', 'utf8');
  assert.equal((await desk.call('start', { jar: 'server.jar' })).status, 200);
  await pollStatus(desk.call, (s) => !s.running);
  await uiApp.refreshStatus();
  assert.equal(byId.get('status').textContent, 'Crashed');
  assert.match(byId.get('lifecycleFailure').textContent, /unexpectedly/i);
});

test('HTTP security: missing Host (HTTP/1.0), localhost/IPv6 Host, Origin bypass, x-mst-token compat, 16 KiB cap, and static traversal', async (t) => {
  const dir = await makeTempDir(t, 'vh-http-sec-');
  const desk = await startDesktop(t, { USERPROFILE: dir, HOME: dir });
  const port = Number(desk.url.port);
  const tok = desk.url.hash.slice(1);

  const missingHostStatus = await new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      sock.write('GET / HTTP/1.0\r\nConnection: close\r\n\r\n');
    });
    let data = '';
    sock.on('data', (d) => {
      data += d.toString('utf8');
    });
    sock.on('end', () => {
      const m = /^HTTP\/1\.\d\s+(\d+)/.exec(data);
      resolve(m ? Number(m[1]) : 0);
    });
    sock.on('error', reject);
  });
  assert.equal(missingHostStatus, 403);

  const http = await import('node:http');
  const rawReq = (opts, body = null) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, agent: false, ...opts }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });

  for (const badHost of [`localhost:${port}`, '127.0.0.1', `[::1]:${port}`, 'evil.local']) {
    const r = await rawReq({ path: '/', method: 'GET', headers: { Host: badHost } });
    assert.equal(r.status, 403);
  }

  for (const badOrigin of ['null', 'http://evil.local', `http://127.0.0.1:${port}/`, `https://127.0.0.1:${port}`]) {
    const r = await rawReq(
      {
        path: '/api',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, Origin: badOrigin, 'x-vh-token': tok, 'content-type': 'application/json' },
      },
      JSON.stringify({ action: 'status' })
    );
    assert.equal(r.status, 403);
  }

  for (const badPath of ['/../../package.json', '/../desktop.js', '/ui/app.js', '/api']) {
    const r = await rawReq({ path: badPath, method: 'GET', headers: { Host: `127.0.0.1:${port}` } });
    assert.equal(r.status, 403);
  }

  // Legacy x-mst-token compatibility header
  const mstRes = await rawReq(
    {
      path: '/api',
      method: 'POST',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        'x-mst-token': tok,
        'content-type': 'application/json',
      },
    },
    JSON.stringify({ action: 'properties-schema' })
  );
  assert.equal(mstRes.status, 200);

  // 16 KiB body cap
  const bigRes = await rawReq(
    {
      path: '/api',
      method: 'POST',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        'x-vh-token': tok,
        'content-type': 'application/json',
      },
    },
    JSON.stringify({ action: 'status', pad: 'a'.repeat(17000) })
  );
  assert.equal(bigRes.status, 400);
  assert.match(bigRes.body, /Request too large/);
});

test('Adversarial backup/archive: nested junctions, case rename on Windows, 5-way race, and Zip Slip entries', async (t) => {
  const dir = await makeTempDir(t, 'vh-adv-bak-');
  const outside = path.join(dir, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');

  const src = path.join(dir, 'server');
  await fs.mkdir(path.join(src, 'world', 'sub'), { recursive: true });
  await fs.writeFile(path.join(src, 'world', 'sub', 'Level.dat'), 'world-bytes');

  const snap = path.join(dir, 'snap-ok');
  await backup(src, snap);

  if (process.platform === 'win32') {
    // Nested junction in source
    const juncSrc = path.join(dir, 'junc-src');
    await fs.cp(src, juncSrc, { recursive: true });
    await fs.symlink(outside, path.join(juncSrc, 'world', 'sub', 'junc'), 'junction');
    await assert.rejects(backup(juncSrc, path.join(dir, 'junc-out')), /Symlinks/);

    // Nested junction injected into existing snapshot
    const juncSnap = path.join(dir, 'junc-snap');
    await fs.cp(snap, juncSnap, { recursive: true });
    await fs.symlink(outside, path.join(juncSnap, 'world', 'sub', 'junc'), 'junction');
    await assert.rejects(verifyBackup(juncSnap), /Symlinks/);
    await assert.rejects(restore(juncSnap, path.join(dir, 'junc-restore')), /Symlinks/);

    // Disk filename case change on Windows detected
    const caseSnap = path.join(dir, 'case-snap');
    await fs.cp(snap, caseSnap, { recursive: true });
    await fs.rename(path.join(caseSnap, 'world', 'sub', 'Level.dat'), path.join(caseSnap, 'world', 'sub', 'level.dat'));
    await assert.rejects(verifyBackup(caseSnap), /missing file/);
  }

  // 5-way concurrent same-target backup race: exactly 1 winner
  const raced = path.join(dir, 'raced-5');
  const outcomes = await Promise.allSettled(Array.from({ length: 5 }, () => backup(src, raced)));
  assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter((r) => r.status === 'rejected').length, 4);
  assert.equal((await verifyBackup(raced)).verified, true);

  // Zip Slip & absolute paths in archive.js and inspect.js jarMetadata
  const slipJar = path.join(dir, 'slip.jar');
  await fs.writeFile(
    slipJar,
    makeZip({
      'fabric.mod.json': JSON.stringify({ id: 'outer', version: '1', jars: [{ file: '../../../evil.jar' }] }),
      '../../../evil.jar': makeZip({ 'fabric.mod.json': JSON.stringify({ id: 'evil', version: '1' }) }),
    })
  );
  await assert.rejects(readModJar(slipJar), /invalid relative path/i);

  const absJar = path.join(dir, 'abs.jar');
  await fs.writeFile(
    absJar,
    makeZip({ '/etc/evil.jar': makeZip({ 'fabric.mod.json': JSON.stringify({ id: 'evil', version: '1' }) }) })
  );
  await assert.rejects(readModJar(absJar), /absolute path|invalid/i);

  const jmJar = path.join(dir, 'jm.jar');
  await fs.writeFile(
    jmJar,
    makeZip({ '../evil.txt': 'nope', 'fabric.mod.json': JSON.stringify({ id: 'jm', version: '1' }) })
  );
  const meta = await jarMetadata(jmJar);
  assert.equal(meta.id, 'jm');
  await assert.rejects(fs.lstat(path.resolve(dir, '../evil.txt')), { code: 'ENOENT' });
});

test('Lifecycle & concurrency: active PID / corrupt lock non-eviction, case-variant lock contention, and invalid JAVA_HOME variants', async (t) => {
  const dir = await makeTempDir(t, 'vh-life-adv-');
  const { javaHome } = await buildMockJavaHome(dir);
  const homeDir = path.join(dir, 'home');
  const srvDir = path.join(dir, 'MixedCaseServer');
  await fs.mkdir(homeDir);
  await fs.mkdir(srvDir);
  await fs.writeFile(path.join(srvDir, 'server.jar'), 'mock-jar');
  await fs.writeFile(path.join(srvDir, 'mock-mode.txt'), 'hang-stop', 'utf8');

  const deskA = await startDesktop(t, { USERPROFILE: homeDir, HOME: homeDir, JAVA_HOME: javaHome });
  const deskB = await startDesktop(t, { USERPROFILE: homeDir, HOME: homeDir, JAVA_HOME: javaHome });

  const lockPath = path.join(
    homeDir,
    '.voxelhelm',
    'locks',
    createHash('sha256').update(await fs.realpath(srvDir)).digest('hex') + '.lock'
  );

  // Active non-dead PID lock is NOT evicted
  const idleChild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { cwd: process.cwd() });
  const idleExited = new Promise((resolve) => idleChild.once('exit', resolve));
  t.after(async () => {
    try { idleChild.kill('SIGKILL'); } catch {}
    await Promise.race([idleExited, new Promise((r) => setTimeout(r, 1000))]);
    idleChild.stdout?.destroy();
    idleChild.stderr?.destroy();
    idleChild.stdin?.destroy();
  });
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  await fs.writeFile(lockPath, JSON.stringify({ pid: idleChild.pid, startedAt: new Date().toISOString() }), 'utf8');
  assert.equal((await deskA.call('select', { path: srvDir })).status, 200);
  const blockedLive = await deskA.call('start', { jar: 'server.jar' });
  assert.equal(blockedLive.status, 400);
  assert.match(blockedLive.body.error, /already locked/);

  // Corrupt lock file is NOT evicted
  await fs.writeFile(lockPath, '{bad-json', 'utf8');
  const blockedCorrupt = await deskA.call('start', { jar: 'server.jar' });
  assert.equal(blockedCorrupt.status, 400);
  assert.match(blockedCorrupt.body.error, /already locked/);
  await fs.unlink(lockPath);

  // Case-variant path lock contention on Windows across two processes
  if (process.platform === 'win32') {
    assert.equal((await deskA.call('start', { jar: 'server.jar' })).status, 200);
    await pollStatus(deskA.call, (s) => s.serverState === 'running');
    assert.equal((await deskB.call('select', { path: srvDir.toLowerCase() })).status, 200);
    const lockedCase = await deskB.call('start', { jar: 'server.jar' });
    assert.equal(lockedCase.status, 400);
    assert.equal((await deskB.call('status')).body.result.lastFailureCode, 'folder-locked');

    assert.equal((await deskA.call('stop', { force: true })).status, 200);
    await pollStatus(deskA.call, (s) => !s.running);
  }

  // Invalid JAVA_HOME variants: .cmd shim, file path, relative path, missing path
  const badCmdHome = path.join(dir, 'bad-cmd-jdk');
  await fs.mkdir(path.join(badCmdHome, 'bin'), { recursive: true });
  await fs.writeFile(path.join(badCmdHome, 'bin', 'java.cmd'), '@echo off\r\n', 'utf8');
  const badFileHome = path.join(dir, 'bad-file-jdk');
  await fs.writeFile(badFileHome, 'not-a-dir');

  for (const badHome of [badCmdHome, badFileHome, 'relative/jdk', path.join(dir, 'missing-jdk')]) {
    await assert.rejects(resolveJavaStrict({ ...process.env, JAVA_HOME: badHome }), /Configured JAVA_HOME/);
    await resolveJava({ ...process.env, JAVA_HOME: badHome });
  }
});
