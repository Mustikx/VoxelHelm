import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDurableAutomation } from '../src/durable-automation.js';

const admin = { id: 'owner', grants: [{ role: 'administrator', serverId: 'one' }] };
const viewer = { id: 'owner', grants: [{ role: 'viewer', serverId: 'one' }] };
const rule = { serverId: 'one', action: 'backup', params: { mode: 'safe' }, trigger: { type: 'event', event: 'server.stopped' } };

async function fixture(t) {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-automation-'));
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));
  let principal = admin;
  const calls = [], events = [];
  const options = { stateDir, resolvePrincipal: async () => principal, onEvent: event => events.push(event), actions: { backup: {
    permission: 'backup.create', validate: params => params?.mode === 'safe', run: async input => calls.push(input),
  } } };
  return { stateDir, options, calls, events, setPrincipal: value => { principal = value; } };
}

test('rules persist across restart, preserve IDs and enforce exclusive access', async t => {
  const f = await fixture(t);
  let engine = await openDurableAutomation(f.options);
  const created = await engine.create(admin, rule);
  await assert.rejects(openDurableAutomation(f.options), /locked/);
  await engine.publish({ serverId: 'one', event: 'server.stopped' });
  assert.equal(f.events[0].ruleId, created.id);
  assert.equal(f.calls.length, 1);
  await engine.shutdown();
  engine = await openDurableAutomation(f.options);
  t.after(() => engine.shutdown());
  assert.equal(engine.list(admin, 'one')[0].id, created.id);
  await engine.publish({ serverId: 'one', event: 'server.stopped' });
  assert.equal(f.calls.length, 2);
  await engine.remove(admin, created.id);
  await engine.shutdown();
  engine = await openDurableAutomation(f.options);
  assert.deepEqual(engine.list(admin, 'one'), []);
  await engine.shutdown();
});

test('revoked owners remain saved but disabled after restart', async t => {
  const f = await fixture(t);
  let engine = await openDurableAutomation(f.options);
  const item = await engine.create(admin, rule);
  await engine.shutdown();
  f.setPrincipal(viewer);
  engine = await openDurableAutomation(f.options);
  t.after(() => engine.shutdown());
  assert.equal(engine.list(viewer, 'one')[0].disabledReason, 'FORBIDDEN');
  assert.deepEqual(await engine.publish({ serverId: 'one', event: 'server.stopped' }), []);
  assert.equal(f.calls.length, 0);
  f.setPrincipal(admin);
  await engine.remove(admin, item.id);
});

test('revoked credentials cannot commit rules using a stale principal', async t => {
  const f = await fixture(t);
  const engine = await openDurableAutomation(f.options);
  t.after(() => engine.shutdown());
  f.setPrincipal(viewer);
  await assert.rejects(engine.create(admin, rule), { code: 'FORBIDDEN' });
  assert.deepEqual(engine.list(admin, 'one'), []);
  assert.deepEqual(await engine.publish({ serverId: 'one', event: 'server.stopped' }), []);
});

test('corrupt state is retained, and failed writes cannot activate a rule', async t => {
  const f = await fixture(t);
  const filename = path.join(f.stateDir, 'automation-rules.json');
  await fs.writeFile(filename, '{bad');
  await assert.rejects(openDurableAutomation(f.options), { code: 'CORRUPT_STATE' });
  assert.equal(await fs.readFile(filename, 'utf8'), '{bad');
  await fs.rm(filename);
  const engine = await openDurableAutomation(f.options);
  t.after(() => engine.shutdown());
  await fs.mkdir(filename);
  await assert.rejects(engine.create(admin, rule), { code: 'CORRUPT_STATE' });
  assert.deepEqual(await engine.publish({ serverId: 'one', event: 'server.stopped' }), []);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(engine.list(admin, 'one'), []);
});

test('an interval rule resumes after reopening the state directory', async t => {
  const f = await fixture(t);
  let notify;
  const ran = new Promise(resolve => { notify = resolve; });
  f.options.actions.backup.run = async input => { f.calls.push(input); notify(); };
  let engine = await openDurableAutomation(f.options);
  await engine.create(admin, { ...rule, trigger: { type: 'interval', milliseconds: 1000 } });
  await engine.shutdown();
  engine = await openDurableAutomation(f.options);
  t.after(() => engine.shutdown());
  await Promise.race([ran, new Promise((_, reject) => setTimeout(() => reject(Error('interval did not resume')), 2500))]);
  assert.equal(f.calls.length, 1);
});

test('an overdue interval is claimed durably and runs once after restart', async t => {
  const f = await fixture(t); let now = 100_000, calls = 0, notify;
  const ran = new Promise(resolve => { notify = resolve; });
  f.options.clock = () => now;
  f.options.actions.backup.run = async () => { calls++; notify(); };
  let engine = await openDurableAutomation(f.options);
  const item = await engine.create(admin, { ...rule, trigger: { type: 'interval', milliseconds: 1000 } });
  assert.equal(engine.list(admin, 'one')[0].nextDueAt, 101_000);
  await engine.shutdown();
  now = 105_000;
  engine = await openDurableAutomation(f.options);
  t.after(() => engine.shutdown());
  let timer;
  try { await Promise.race([ran, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('overdue rule did not run')), 2000); })]); }
  finally { clearTimeout(timer); }
  assert.equal(calls, 1);
  const state = JSON.parse(await fs.readFile(path.join(f.stateDir, 'automation-rules.json'), 'utf8'));
  assert.equal(state.rules.find(rule => rule.id === item.id).nextDueAt, 106_000);
});

test('a claimed interval is not replayed immediately after interruption', async t => {
  const f = await fixture(t); let now = 100_000, calls = 0, entered;
  const running = new Promise(resolve => { entered = resolve; });
  f.options.clock = () => now;
  f.options.actions.backup.run = ({ signal }) => new Promise(resolve => { calls++; signal.addEventListener('abort', resolve, { once: true }); entered(); });
  let engine = await openDurableAutomation(f.options);
  await engine.create(admin, { ...rule, trigger: { type: 'interval', milliseconds: 1000 } });
  await engine.shutdown(); now = 101_000;
  engine = await openDurableAutomation(f.options);
  let timer;
  try { await Promise.race([running, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('rule did not start')), 2000); })]); }
  finally { clearTimeout(timer); }
  await engine.shutdown();
  const state = JSON.parse(await fs.readFile(path.join(f.stateDir, 'automation-rules.json'), 'utf8'));
  assert.equal(state.rules[0].nextDueAt, 102_000);
  engine = await openDurableAutomation(f.options);
  t.after(() => engine.shutdown());
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(calls, 1);
});

test('invalid clock failures do not leave staged rules consuming capacity', async t => {
  const f = await fixture(t); let time = NaN;
  f.options.clock = () => time;
  const engine = await openDurableAutomation(f.options);
  t.after(() => engine.shutdown());
  for (let i = 0; i < 257; i++) await assert.rejects(engine.create(admin, { ...rule, trigger: { type: 'interval', milliseconds: 1000 } }), { code: 'INVALID_ARGUMENT' });
  time = 100_000;
  await engine.create(admin, { ...rule, trigger: { type: 'interval', milliseconds: 1000 } });
  assert.equal(engine.list(admin, 'one').length, 1);
});

test('a symlinked lock directory is rejected', async t => {
  const f = await fixture(t);
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-lock-target-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  try { await fs.symlink(outside, path.join(f.stateDir, 'locks'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Symlink privilege unavailable'); throw error; }
  await assert.rejects(openDurableAutomation(f.options), { code: 'INVALID_ARGUMENT' });
  assert.deepEqual(await fs.readdir(outside), []);
});

test('shutdown cannot deadlock behind an interval claim queued during a pending write', async t => {
  const f = await fixture(t);
  let release, entered, block = false;
  const pending = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { entered = resolve; });
  f.options.resolvePrincipal = async () => { if (block) { block = false; entered(); await pending; } return admin; };
  const engine = await openDurableAutomation(f.options);
  await engine.create(admin, { ...rule, trigger: { type: 'interval', milliseconds: 1000 } });
  block = true;
  const creating = engine.create(admin, rule);
  await waiting;
  const closing = engine.shutdown();
  assert.equal(engine.shutdown(), closing);
  await new Promise(resolve => setTimeout(resolve, 1100));
  release();
  await creating;
  let timeout;
  try { await Promise.race([closing, new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('shutdown deadlocked')), 2000); })]); }
  finally { clearTimeout(timeout); }
  const reopened = await openDurableAutomation(f.options);
  await reopened.shutdown();
});

test('disabled rules can be reactivated after the owner regains permission', async t => {
  const f = await fixture(t);
  let engine = await openDurableAutomation(f.options);
  const saved = await engine.create(admin, rule);
  await engine.shutdown();
  f.setPrincipal(viewer);
  engine = await openDurableAutomation(f.options);
  t.after(() => engine.shutdown());
  assert.equal(engine.list(viewer, 'one')[0].disabledReason, 'FORBIDDEN');
  await assert.rejects(engine.resume(viewer, saved.id), { code: 'FORBIDDEN' });
  f.setPrincipal(admin);
  assert.deepEqual(await engine.resume(admin, saved.id), { id: saved.id, resumed: true });
  assert.equal(engine.list(admin, 'one')[0].disabledReason, null);
  assert.deepEqual(await engine.resume(admin, saved.id), { id: saved.id, resumed: false });
  await engine.publish({ serverId: 'one', event: 'server.stopped' });
  assert.equal(f.calls.length, 1);
});
