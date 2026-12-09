import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { acquireServerLock } from './server-lock.js';
import { createAutomationEngine } from './automation.js';
import { requirePermission } from './authorization.js';

const MAX_FILE_BYTES = 18 * 1024 * 1024;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function failure(code, message) { const error = new Error(message); error.code = code; return error; }

/** Open one durable automation engine per private, trusted state directory. */
export async function openDurableAutomation({ stateDir, actions, resolvePrincipal, onEvent = () => {} }) {
  if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir) || typeof onEvent !== 'function') throw failure('INVALID_ARGUMENT', 'Invalid automation state directory');
  const stat = await fs.lstat(stateDir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw failure('INVALID_ARGUMENT', 'State directory must be a real directory');
  const root = await fs.realpath(stateDir);
  const file = path.join(root, 'automation-rules.json');
  const lockDir = path.join(root, 'locks');
  await fs.mkdir(lockDir, { recursive: true, mode: 0o700 });
  const lockStat = await fs.lstat(lockDir);
  if (!lockStat.isDirectory() || lockStat.isSymbolicLink()) throw failure('INVALID_ARGUMENT', 'Lock directory must be a real directory');
  const lock = await acquireServerLock(root, root);
  let records = [];
  const runtimes = new Map();
  const ids = new Map();
  const activeRuntimes = new Set();
  let engine;
  try {
    try {
      const fileStat = await fs.lstat(file);
      if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size > MAX_FILE_BYTES) throw failure('CORRUPT_STATE', 'Invalid automation state file');
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      if (!saved || saved.version !== 1 || !Array.isArray(saved.rules) || saved.rules.length > 256) throw failure('CORRUPT_STATE', 'Invalid automation state');
      const seen = new Set();
      for (const item of saved.rules) {
        if (!item || typeof item !== 'object' || !ID.test(item.id) || seen.has(item.id) || typeof item.ownerId !== 'string' || !item.ownerId.trim() || !item.request || typeof item.request !== 'object' || Array.isArray(item.request) || typeof item.request.serverId !== 'string' || !item.request.serverId.trim() || item.request.serverId === '*' || item.request.serverId.length > 256 || typeof item.request.action !== 'string' || !item.request.trigger || typeof item.request.trigger !== 'object' || Array.isArray(item.request.trigger) || !Object.hasOwn(item.request, 'params') || Object.keys(item.request).some(key => !['serverId', 'action', 'params', 'trigger'].includes(key))) throw failure('CORRUPT_STATE', 'Invalid saved automation rule');
        seen.add(item.id);
      }
      records = saved.rules;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        if (error instanceof SyntaxError) throw failure('CORRUPT_STATE', 'Invalid automation state JSON');
        throw error;
      }
    }
    engine = createAutomationEngine({ actions, resolvePrincipal, onEvent: event => {
      const id = ids.get(event.ruleId);
      if (!id) return;
      if (event.type === 'started') activeRuntimes.add(event.ruleId);
      if (['completed', 'failed', 'cancelled'].includes(event.type)) activeRuntimes.delete(event.ruleId);
      try { onEvent({ ...event, ruleId: id }); } catch {}
      if (['completed', 'failed', 'cancelled'].includes(event.type) && !records.some(item => item.id === id)) ids.delete(event.ruleId);
    } });
    const ready = [];
    for (const record of records) {
      try {
        const owner = await resolvePrincipal(record.ownerId);
        if (!owner || owner.id !== record.ownerId) throw failure('FORBIDDEN', 'Owner unavailable');
        const runtime = engine.create(owner, record.request, { paused: true });
        runtimes.set(record.id, runtime.id);
        ids.set(runtime.id, record.id);
        ready.push({ owner, runtimeId: runtime.id });
      } catch (error) {
        // Retain unavailable or invalid rules without activating them.
        record.disabledReason = error?.code === 'FORBIDDEN' ? 'FORBIDDEN' : 'UNAVAILABLE';
      }
    }
    for (const item of ready) engine.activate(item.owner, item.runtimeId);
  } catch (error) {
    if (engine) await engine.shutdown();
    await lock.release();
    throw error;
  }
  async function persist(next) {
    const data = JSON.stringify({ version: 1, rules: next.map(({ id, ownerId, request }) => ({ id, ownerId, request })) });
    if (Buffer.byteLength(data) > MAX_FILE_BYTES) throw failure('LIMIT_EXCEEDED', 'Automation state is too large');
    const temp = path.join(root, '.automation-' + randomUUID() + '.tmp');
    try {
      await fs.writeFile(temp, data, { flag: 'wx', mode: 0o600, flush: true });
      try {
        const current = await fs.lstat(file);
        if (!current.isFile() || current.isSymbolicLink()) throw failure('CORRUPT_STATE', 'Invalid automation state file');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await fs.rename(temp, file);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }
  let tail = Promise.resolve();
  let closed = false;
  function ordered(fn) {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  }
  return {
    create(principal, request) {
      return ordered(async () => {
        if (closed) throw failure('ENGINE_CLOSED', 'Automation engine is closed');
        if (records.length >= 256) throw failure('LIMIT_EXCEEDED', 'Too many rules');
        const actor = structuredClone(principal);
        const input = structuredClone(request);
        const runtime = engine.create(actor, input, { paused: true });
        const id = randomUUID();
        const normalized = { serverId: runtime.serverId, action: runtime.action, trigger: runtime.trigger, params: JSON.parse(JSON.stringify(input.params ?? null)) };
        const record = { id, ownerId: actor.id, request: normalized };
        try { await persist([...records, record]); }
        catch (error) { engine.remove(actor, runtime.id); throw error; }
        records.push(record);
        runtimes.set(id, runtime.id);
        ids.set(runtime.id, id);
        engine.activate(actor, runtime.id);
        return { ...runtime, id };
      });
    },
    list(principal, serverId) {
      requirePermission(principal, 'automation.read', serverId);
      const running = new Map(engine.list(principal, serverId).map(rule => [rule.id, rule.running]));
      return records.filter(item => item.request.serverId === serverId).map(item => ({ id: item.id, ...structuredClone(item.request), running: running.get(runtimes.get(item.id)) || false, disabledReason: item.disabledReason || null }));
    },
    remove(principal, id) {
      return ordered(async () => {
        if (closed) throw failure('ENGINE_CLOSED', 'Automation engine is closed');
        const record = records.find(item => item.id === id);
        if (!record) throw failure('NOT_FOUND', 'Rule not found');
        const actor = structuredClone(principal);
        requirePermission(actor, 'automation.manage', record.request.serverId);
        const runtimeId = runtimes.get(id);
        const running = runtimeId && activeRuntimes.has(runtimeId);
        const next = records.filter(item => item.id !== id);
        await persist(next);
        records = next;
        if (runtimeId) {
          engine.remove(actor, runtimeId);
          runtimes.delete(id);
          if (!running) ids.delete(runtimeId);
        }
      });
    },
    publish(event) { return engine.publish(event); },
    cancel(principal, runId) { return engine.cancel(principal, runId); },
    shutdown() {
      return ordered(async () => {
        if (closed) return;
        closed = true;
        try { await engine.shutdown(); } finally { await lock.release(); }
      });
    },
  };
}
