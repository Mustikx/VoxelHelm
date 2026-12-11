import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createAutomationEngine } from '../src/automation.js';

const admin = { id: 'owner', grants: [{ role: 'administrator', serverId: 'one' }] };
const viewer = { id: 'viewer', grants: [{ role: 'viewer', serverId: 'one' }] };
const rule = { serverId: 'one', action: 'backup', params: { mode: 'safe' }, trigger: { type: 'event', event: 'server.stopped' } };

function setup(run, principal = () => admin) {
  const events = [];
  const engine = createAutomationEngine({
    actions: { backup: { permission: 'backup.create', validate: params => params?.mode === 'safe', run } },
    resolvePrincipal: async () => principal(),
    onEvent: event => events.push(event),
  });
  return { engine, events };
}

test('event rules invoke registered actions with isolated data and scope', async t => {
  const calls = [];
  const { engine, events } = setup(async input => { calls.push({ ...input, params: { ...input.params } }); input.params.mode = 'changed'; });
  t.after(() => engine.shutdown());
  const created = engine.create(admin, rule);
  const listed = engine.list(viewer, 'one');
  assert.equal(listed[0].id, created.id);
  listed[0].params.mode = 'changed';
  assert.throws(() => engine.list(viewer, 'two'), { code: 'FORBIDDEN' });
  assert.equal((await engine.publish({ serverId: 'two', event: 'server.stopped' })).length, 0);
  assert.equal((await engine.publish({ serverId: 'one', event: 'other' })).length, 0);
  await engine.publish({ serverId: 'one', event: 'server.stopped', payload: { source: 'ui' } });
  await engine.publish({ serverId: 'one', event: 'server.stopped' });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].params.mode, 'safe');
  assert.deepEqual(calls[0].event, { source: 'ui' });
  assert.deepEqual(events.map(event => event.type), ['started', 'completed', 'started', 'completed']);
  assert.equal(events[0].ruleId, created.id);
});

test('rule creation and execution enforce permissions and revoked grants', async t => {
  let current = admin;
  let calls = 0;
  const { engine, events } = setup(async () => { calls++; }, () => current);
  t.after(() => engine.shutdown());
  assert.throws(() => engine.create(viewer, rule), { code: 'FORBIDDEN' });
  assert.throws(() => engine.create(admin, { ...rule, action: 'shell' }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => engine.create(admin, { ...rule, trigger: { type: 'interval', milliseconds: 999 } }), { code: 'INVALID_ARGUMENT' });
  engine.create(admin, rule);
  current = viewer;
  await engine.publish({ serverId: 'one', event: 'server.stopped' });
  assert.equal(calls, 0);
  assert.equal(events.at(-1).code, 'FORBIDDEN');
});

test('an action checkpoint rejects revocation during a running task', async t => {
  let current = admin;
  let promoted = false;
  const { engine, events } = setup(async ({ reauthorize }) => {
    current = viewer;
    await reauthorize();
    promoted = true;
  }, () => current);
  t.after(() => engine.shutdown());
  engine.create(admin, rule);
  await engine.publish({ serverId: 'one', event: 'server.stopped' });
  assert.equal(promoted, false);
  assert.equal(events.at(-1).code, 'FORBIDDEN');
});

test('overlap is skipped and authorized cancellation reaches running action', async t => {
  let release;
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  const { engine, events } = setup(({ signal }) => new Promise(resolve => {
    release = resolve;
    signal.addEventListener('abort', resolve, { once: true });
    started();
  }));
  t.after(async () => { release?.(); await engine.shutdown(); });
  engine.create(admin, rule);
  const pending = engine.publish({ serverId: 'one', event: 'server.stopped' });
  await entered;
  assert.deepEqual(await engine.publish({ serverId: 'one', event: 'server.stopped' }), []);
  assert.equal(events.at(-1).code, 'BUSY');
  const runId = events[0].runId;
  assert.throws(() => engine.cancel(viewer, runId), { code: 'FORBIDDEN' });
  engine.cancel(admin, runId);
  await pending;
  assert.equal(events.at(-1).type, 'cancelled');
});

test('interval triggers run and removal stops later runs', async t => {
  let calls = 0;
  let done;
  const ran = new Promise(resolve => { done = resolve; });
  const { engine } = setup(async () => { calls++; done(); });
  t.after(() => engine.shutdown());
  const item = engine.create(admin, { ...rule, trigger: { type: 'interval', milliseconds: 1000 } });
  await Promise.race([ran, sleep(2500).then(() => { throw Error('interval did not run'); })]);
  engine.remove(admin, item.id);
  await sleep(1100);
  assert.equal(calls, 1);
});

test('removal signals the active action and shutdown waits for it to settle', async () => {
  let started;
  let aborted;
  let finish;
  const entered = new Promise(resolve => { started = resolve; });
  const cancelled = new Promise(resolve => { aborted = resolve; });
  const { engine, events } = setup(({ signal }) => new Promise(resolve => {
    finish = resolve;
    signal.addEventListener('abort', () => aborted(signal.aborted), { once: true });
    started();
  }));
  const item = engine.create(admin, rule);
  const pending = engine.publish({ serverId: 'one', event: 'server.stopped' });
  await entered;
  engine.remove(admin, item.id);
  assert.equal(await cancelled, true);
  let finished = false;
  const shuttingDown = engine.shutdown().then(() => { finished = true; });
  await Promise.resolve();
  assert.equal(finished, false);
  finish();
  await Promise.all([pending, shuttingDown]);
  assert.equal(events.at(-1).type, 'cancelled');
  await assert.rejects(engine.publish({ serverId: 'one', event: 'server.stopped' }), { code: 'ENGINE_CLOSED' });
});
