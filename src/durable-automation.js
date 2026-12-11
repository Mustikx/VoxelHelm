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
export async function openDurableAutomation({ stateDir, actions, resolvePrincipal, onEvent = () => {}, clock = Date.now, onLocked = async () => {}, beforeUnlock = async () => {} }) {
  if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir) || typeof onEvent !== 'function' || typeof clock !== 'function' || typeof onLocked !== 'function' || typeof beforeUnlock !== 'function') throw failure('INVALID_ARGUMENT', 'Invalid automation state directory');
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
  const now = () => { const value = clock(); if (!Number.isSafeInteger(value) || value < 0) throw failure('INVALID_ARGUMENT', 'Invalid automation clock'); return value; };
  const nextTime = (time, interval) => { const next = time + interval; if (!Number.isSafeInteger(next)) throw failure('INVALID_ARGUMENT', 'Invalid automation clock'); return next; };
  let engine;
  try {
    await onLocked();
    try {
      const fileStat = await fs.lstat(file);
      if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size > MAX_FILE_BYTES) throw failure('CORRUPT_STATE', 'Invalid automation state file');
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      if (!saved || saved.version !== 1 || !Array.isArray(saved.rules) || saved.rules.length > 256) throw failure('CORRUPT_STATE', 'Invalid automation state');
      const seen = new Set();
      for (const item of saved.rules) {
        if (!item || typeof item !== 'object' || !ID.test(item.id) || seen.has(item.id) || typeof item.ownerId !== 'string' || !item.ownerId.trim() || !item.request || typeof item.request !== 'object' || Array.isArray(item.request) || typeof item.request.serverId !== 'string' || !item.request.serverId.trim() || item.request.serverId === '*' || item.request.serverId.length > 256 || typeof item.request.action !== 'string' || !item.request.trigger || typeof item.request.trigger !== 'object' || Array.isArray(item.request.trigger) || !Object.hasOwn(item.request, 'params') || Object.keys(item.request).some(key => !['serverId', 'action', 'params', 'trigger'].includes(key))) throw failure('CORRUPT_STATE', 'Invalid saved automation rule');
        seen.add(item.id);
        if (item.nextDueAt !== undefined && (!Number.isSafeInteger(item.nextDueAt) || item.nextDueAt < 0 || item.request.trigger.type !== 'interval')) throw failure('CORRUPT_STATE', 'Invalid saved schedule');
      }
      records = saved.rules;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        if (error instanceof SyntaxError) throw failure('CORRUPT_STATE', 'Invalid automation state JSON');
        throw error;
      }
    }
    let migrated = false;
    for (const record of records) {
      const trigger = record.request.trigger;
      if (trigger.type === 'interval' && Number.isSafeInteger(trigger.milliseconds) && trigger.milliseconds >= 1000 && trigger.milliseconds <= 2_147_483_647 && record.nextDueAt === undefined) {
        record.nextDueAt = nextTime(now(), trigger.milliseconds); migrated = true;
      }
    }
    if (migrated) await persist(records, async () => {});
    engine = createAutomationEngine({ actions, resolvePrincipal, onIntervalClaim: event => updateDue(event.ruleId, true), onIntervalSettled: event => updateDue(event.ruleId, false), onEvent: event => {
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
        ready.push({ owner, runtimeId: runtime.id, record });
      } catch (error) {
        // Retain unavailable or invalid rules without activating them.
        record.disabledReason = error?.code === 'FORBIDDEN' ? 'FORBIDDEN' : 'UNAVAILABLE';
      }
    }
    for (const item of ready) {
      const trigger = item.record.request.trigger;
      const firstDelayMs = trigger.type === 'interval' ? Math.max(0, Math.min(trigger.milliseconds, item.record.nextDueAt - now())) : undefined;
      engine.activate(item.owner, item.runtimeId, { firstDelayMs });
    }
  } catch (error) {
    try { if (engine) { try { await engine.shutdown(); } finally { await beforeUnlock(); } } } finally { await lock.release(); }
    throw error;
  }
  async function persist(next, authorizeCommit) {
    const data = JSON.stringify({ version: 1, rules: next.map(({ id, ownerId, request, nextDueAt }) => ({ id, ownerId, request, ...(nextDueAt === undefined ? {} : { nextDueAt }) })) });
    if (Buffer.byteLength(data) > MAX_FILE_BYTES) throw failure('LIMIT_EXCEEDED', 'Automation state is too large');
    const temp = path.join(root, '.automation-' + randomUUID() + '.tmp');
    let handle, owned = false;
    try {
      handle = await fs.open(temp, 'wx', 0o600); owned = true;
      try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); handle = null; }
      try {
        const current = await fs.lstat(file);
        if (!current.isFile() || current.isSymbolicLink()) throw failure('CORRUPT_STATE', 'Invalid automation state file');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await authorizeCommit();
      await fs.rename(temp, file);
    } catch (error) {
      await handle?.close().catch(() => {});
      if (owned) await fs.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }
  let tail = Promise.resolve();
  let closed = false, shutdownPromise;
  async function currentActor(id, serverId, permission) {
    const actor = await resolvePrincipal(id);
    if (!actor || actor.id !== id) throw failure('FORBIDDEN', 'Principal unavailable');
    requirePermission(actor, 'automation.manage', serverId);
    if (permission) requirePermission(actor, permission, serverId);
  }
  function ordered(fn) {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  }
  function updateDue(runtimeId, claim) {
    if (closed) return Promise.reject(failure('ENGINE_CLOSED', 'Automation engine is closed'));
    return ordered(async () => {
      if (closed) throw failure('ENGINE_CLOSED', 'Automation engine is closed');
      const id = ids.get(runtimeId), record = records.find(item => item.id === id);
      if (!record || record.request.trigger.type !== 'interval') throw failure('NOT_FOUND', 'Rule not found');
      const time = now();
      if (claim && time < record.nextDueAt) throw Object.assign(failure('SCHEDULE_NOT_DUE', 'Schedule is not due'), { retryAfter: record.nextDueAt - time });
      await currentActor(record.ownerId, record.request.serverId, actions[record.request.action].permission);
      const due = Math.max(record.nextDueAt, nextTime(time, record.request.trigger.milliseconds));
      const next = records.map(item => item.id === id ? { ...item, nextDueAt: due } : item);
      await persist(next, () => currentActor(record.ownerId, record.request.serverId, actions[record.request.action].permission));
      records = next;
    });
  }
  return {
    create(principal, request) {
      return ordered(async () => {
        if (closed) throw failure('ENGINE_CLOSED', 'Automation engine is closed');
        if (records.length >= 256) throw failure('LIMIT_EXCEEDED', 'Too many rules');
        const actor = structuredClone(principal);
        const input = structuredClone(request);
        const runtime = engine.create(actor, input, { paused: true });
        let id, normalized, record;
        try {
          id = randomUUID();
          normalized = { serverId: runtime.serverId, action: runtime.action, trigger: runtime.trigger, params: JSON.parse(JSON.stringify(input.params ?? null)) };
          record = { id, ownerId: actor.id, request: normalized, ...(normalized.trigger.type === 'interval' ? { nextDueAt: nextTime(now(), normalized.trigger.milliseconds) } : {}) };
          await persist([...records, record], () => currentActor(actor.id, input.serverId, actions[input.action].permission));
        }
        catch (error) { engine.remove(actor, runtime.id); throw error; }
        records.push(record);
        runtimes.set(id, runtime.id);
        ids.set(runtime.id, id);
        let firstDelayMs;
        if (normalized.trigger.type === 'interval') {
          try { firstDelayMs = Math.max(0, Math.min(normalized.trigger.milliseconds, record.nextDueAt - now())); }
          catch { firstDelayMs = normalized.trigger.milliseconds; }
        }
        engine.activate(actor, runtime.id, { firstDelayMs });
        return { ...runtime, id };
      });
    },
    list(principal, serverId) {
      requirePermission(principal, 'automation.read', serverId);
      const running = new Map(engine.list(principal, serverId).map(rule => [rule.id, rule.running]));
      return records.filter(item => item.request.serverId === serverId).map(item => ({ id: item.id, ownerId: item.ownerId, ...structuredClone(item.request), ...(item.nextDueAt === undefined ? {} : { nextDueAt: item.nextDueAt }), running: running.get(runtimes.get(item.id)) || false, disabledReason: item.disabledReason || null }));
    },
    resume(principal, id) {
      return ordered(async () => {
        if (closed) throw failure('ENGINE_CLOSED', 'Automation engine is closed');
        const record = records.find(item => item.id === id);
        if (!record) throw failure('NOT_FOUND', 'Rule not found');
        requirePermission(principal, 'automation.manage', record.request.serverId);
        await currentActor(principal.id, record.request.serverId);
        if (runtimes.has(id)) return { id, resumed: false };
        const owner = await resolvePrincipal(record.ownerId);
        if (!owner || owner.id !== record.ownerId) throw failure('FORBIDDEN', 'Owner unavailable');
        const runtime = engine.create(owner, record.request, { paused: true });
        try {
          await currentActor(principal.id, record.request.serverId);
          await currentActor(owner.id, record.request.serverId, actions[record.request.action].permission);
          if (closed) throw failure('ENGINE_CLOSED', 'Automation engine is closed');
          const trigger = record.request.trigger;
          const firstDelayMs = trigger.type === 'interval' ? Math.max(0, Math.min(trigger.milliseconds, record.nextDueAt - now())) : undefined;
          runtimes.set(id, runtime.id);
          ids.set(runtime.id, id);
          engine.activate(owner, runtime.id, { firstDelayMs });
          delete record.disabledReason;
          return { id, resumed: true };
        } catch (error) {
          runtimes.delete(id); ids.delete(runtime.id);
          engine.remove(owner, runtime.id);
          throw error;
        }
      });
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
        await persist(next, () => currentActor(actor.id, record.request.serverId));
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
      if (shutdownPromise) return shutdownPromise;
      closed = true;
      shutdownPromise = ordered(async () => {
        try { await engine.shutdown(); } finally { try { await beforeUnlock(); } finally { await lock.release(); } }
      });
      return shutdownPromise;
    },
  };
}
