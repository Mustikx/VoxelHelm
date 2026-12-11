import { randomUUID } from 'node:crypto';
import { requirePermission } from './authorization.js';

const NAME = /^[a-z][a-z0-9_.-]{0,63}$/;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_RULES = 256;
const MAX_ACTIVE = 8;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function jsonValue(value) {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) throw Error();
    return JSON.parse(text);
  } catch {
    return fail('INVALID_ARGUMENT', 'Payload must be JSON and at most 64 KiB');
  }
}

function checkServer(serverId) {
  if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' || serverId.length > 256) {
    fail('INVALID_ARGUMENT', 'Invalid server ID');
  }
}

/** Registered actions and principal resolution are trusted integration dependencies. */
export function createAutomationEngine({ actions, resolvePrincipal, onEvent = () => {}, onIntervalClaim = async () => {}, onIntervalSettled = async () => {} }) {
  if (!actions || typeof actions !== 'object' || typeof resolvePrincipal !== 'function' || typeof onEvent !== 'function' || typeof onIntervalClaim !== 'function' || typeof onIntervalSettled !== 'function') {
    fail('INVALID_ARGUMENT', 'Invalid automation dependencies');
  }
  const registry = new Map();
  for (const [name, action] of Object.entries(actions)) {
    if (!NAME.test(name) || !action || typeof action.permission !== 'string' || typeof action.run !== 'function' || typeof action.validate !== 'function') {
      fail('INVALID_ARGUMENT', 'Invalid automation action');
    }
    registry.set(name, { permission: action.permission, run: action.run, validate: action.validate });
  }
  const rules = new Map();
  const active = new Map();
  const intervalTasks = new Set();
  let closed = false;
  function emit(event) {
    try { onEvent(Object.freeze(event)); } catch { /* Observers cannot control task execution. */ }
  }
  function schedule(rule, delay = rule.trigger.milliseconds) {
    if (closed || !rules.has(rule.id) || rule.paused || rule.trigger.type !== 'interval') return;
    rule.timer = setTimeout(() => {
      rule.timer = null;
      const task = (async () => {
        let claimed = false, retryDelay;
        try {
          await onIntervalClaim({ ruleId: rule.id, serverId: rule.serverId });
          claimed = true;
          if (!closed && rules.has(rule.id)) await execute(rule, null);
        } catch (error) {
          if (error?.code === 'SCHEDULE_NOT_DUE' && Number.isSafeInteger(error.retryAfter)) retryDelay = Math.max(1, Math.min(rule.trigger.milliseconds, error.retryAfter));
          if (!closed && rules.has(rule.id)) emit({ type: 'failed', serverId: rule.serverId, ruleId: rule.id, code: typeof error?.code === 'string' && /^[A-Z_]{1,40}$/.test(error.code) ? error.code : 'SCHEDULE_FAILED' });
        } finally {
          if (claimed && !closed && rules.has(rule.id)) {
            try { await onIntervalSettled({ ruleId: rule.id, serverId: rule.serverId }); }
            catch (error) { if (!closed && rules.has(rule.id)) emit({ type: 'failed', serverId: rule.serverId, ruleId: rule.id, code: typeof error?.code === 'string' && /^[A-Z_]{1,40}$/.test(error.code) ? error.code : 'SCHEDULE_FAILED' }); }
          }
          schedule(rule, retryDelay ?? rule.trigger.milliseconds);
        }
      })();
      intervalTasks.add(task);
      void task.finally(() => intervalTasks.delete(task));
    }, delay);
    rule.timer.unref();
  }
  async function execute(rule, eventPayload) {
    if (closed || !rules.has(rule.id) || rule.paused) return null;
    if (rule.running || active.size >= MAX_ACTIVE) {
      emit({ type: 'skipped', serverId: rule.serverId, ruleId: rule.id, code: 'BUSY' });
      return null;
    }
    const runId = randomUUID();
    const controller = new AbortController();
    rule.running = true;
    let finish;
    const done = new Promise(resolve => { finish = resolve; });
    active.set(runId, { controller, rule, done });
    emit({ type: 'started', serverId: rule.serverId, ruleId: rule.id, runId });
    try {
      const action = registry.get(rule.action);
      const reauthorize = async () => {
        if (controller.signal.aborted || closed || !rules.has(rule.id)) fail('CANCELLED', 'Cancelled');
        const principal = await resolvePrincipal(rule.ownerId);
        if (controller.signal.aborted || closed || !rules.has(rule.id)) fail('CANCELLED', 'Cancelled');
        if (!principal || principal.id !== rule.ownerId) fail('FORBIDDEN', 'Principal unavailable');
        requirePermission(principal, 'automation.manage', rule.serverId);
        requirePermission(principal, action.permission, rule.serverId);
      };
      await reauthorize();
      await action.run({ serverId: rule.serverId, ownerId: rule.ownerId, params: jsonValue(rule.params), event: eventPayload === null ? null : jsonValue(eventPayload), signal: controller.signal, reauthorize });
      emit({ type: controller.signal.aborted ? 'cancelled' : 'completed', serverId: rule.serverId, ruleId: rule.id, runId });
    } catch (error) {
      const code = controller.signal.aborted ? 'CANCELLED' : (typeof error?.code === 'string' && /^[A-Z_]{1,40}$/.test(error.code) ? error.code : 'ACTION_FAILED');
      emit({ type: code === 'CANCELLED' ? 'cancelled' : 'failed', serverId: rule.serverId, ruleId: rule.id, runId, code });
    } finally {
      rule.running = false;
      active.delete(runId);
      finish();
    }
    return runId;
  }
  return {
    create(principal, request, { paused = false } = {}) {
      if (closed) fail('ENGINE_CLOSED', 'Automation engine is closed');
      if (typeof paused !== 'boolean') fail('INVALID_ARGUMENT', 'Invalid pause state');
      if (!request || typeof request !== 'object' || Array.isArray(request)) fail('INVALID_ARGUMENT', 'Invalid rule');
      const { serverId, action: actionName, trigger } = request;
      checkServer(serverId);
      requirePermission(principal, 'automation.manage', serverId);
      const action = registry.get(actionName);
      if (!action) fail('INVALID_ARGUMENT', 'Unknown action');
      requirePermission(principal, action.permission, serverId);
      if (!trigger || typeof trigger !== 'object' || Array.isArray(trigger) ||
        !(trigger.type === 'event' && typeof trigger.event === 'string' && NAME.test(trigger.event) ||
          trigger.type === 'interval' && Number.isSafeInteger(trigger.milliseconds) && trigger.milliseconds >= 1000 && trigger.milliseconds <= 2_147_483_647)) {
        fail('INVALID_ARGUMENT', 'Invalid trigger');
      }
      if (rules.size >= MAX_RULES) fail('LIMIT_EXCEEDED', 'Too many rules');
      const params = jsonValue(request.params ?? null);
      if (action.validate(jsonValue(params)) !== true) fail('INVALID_ARGUMENT', 'Invalid action parameters');
      const rule = { id: randomUUID(), ownerId: principal.id, serverId, action: actionName, params, trigger: trigger.type === 'event' ? { type: 'event', event: trigger.event } : { type: 'interval', milliseconds: trigger.milliseconds }, running: false, timer: null, paused };
      rules.set(rule.id, rule);
      schedule(rule);
      return { id: rule.id, serverId, action: actionName, trigger: { ...rule.trigger } };
    },
    list(principal, serverId) {
      checkServer(serverId);
      requirePermission(principal, 'automation.read', serverId);
      return [...rules.values()].filter(rule => rule.serverId === serverId).map(rule => ({
        id: rule.id, serverId: rule.serverId, action: rule.action,
        trigger: { ...rule.trigger }, params: jsonValue(rule.params), running: rule.running, paused: rule.paused,
      }));
    },
    activate(principal, id, { firstDelayMs } = {}) {
      if (closed) fail('ENGINE_CLOSED', 'Automation engine is closed');
      const rule = rules.get(id);
      if (!rule) fail('NOT_FOUND', 'Rule not found');
      requirePermission(principal, 'automation.manage', rule.serverId);
      if (firstDelayMs !== undefined && (rule.trigger.type !== 'interval' || !Number.isSafeInteger(firstDelayMs) || firstDelayMs < 0 || firstDelayMs > rule.trigger.milliseconds)) fail('INVALID_ARGUMENT', 'Invalid initial delay');
      if (rule.paused) {
        rule.paused = false;
        schedule(rule, firstDelayMs ?? rule.trigger.milliseconds);
      }
    },
    remove(principal, id) {
      const rule = rules.get(id);
      if (!rule) fail('NOT_FOUND', 'Rule not found');
      requirePermission(principal, 'automation.manage', rule.serverId);
      rules.delete(id);
      clearTimeout(rule.timer);
      for (const item of active.values()) if (item.rule === rule) item.controller.abort();
    },
    cancel(principal, runId) {
      const item = active.get(runId);
      if (!item) fail('NOT_FOUND', 'Run not found');
      requirePermission(principal, 'automation.manage', item.rule.serverId);
      item.controller.abort();
    },
    async publish({ serverId, event, payload = null }) {
      if (closed) fail('ENGINE_CLOSED', 'Automation engine is closed');
      checkServer(serverId);
      if (typeof event !== 'string' || !NAME.test(event)) fail('INVALID_ARGUMENT', 'Invalid event');
      const safePayload = jsonValue(payload);
      const matches = [...rules.values()].filter(rule => rule.serverId === serverId && rule.trigger.type === 'event' && rule.trigger.event === event);
      return (await Promise.all(matches.map(rule => execute(rule, safePayload)))).filter(Boolean);
    },
    async shutdown() {
      closed = true;
      for (const rule of rules.values()) clearTimeout(rule.timer);
      rules.clear();
      const running = [...active.values()];
      for (const item of running) item.controller.abort();
      await Promise.all([...running.map(item => item.done), ...intervalTasks]);
    },
  };
}
