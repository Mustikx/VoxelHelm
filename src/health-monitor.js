import { requirePermission } from './authorization.js';
import { assessServerHealth } from './health.js';

function fail(code, message) { const error = new Error(message); error.code = code; throw error; }
function copy(value) { return value && { ...value, reasons: [...value.reasons] }; }

/** Poll a trusted sampler sequentially; actions and event delivery remain integration responsibilities. */
export function createHealthMonitor({ serverId, sample, intervalMs = 30_000, onEvent = () => {} }) {
  if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' ||
      typeof sample !== 'function' || typeof onEvent !== 'function' ||
      !Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 3_600_000) {
    fail('INVALID_ARGUMENT', 'Invalid health monitor configuration');
  }
  let running = false, stopping = false, timer = null, pending = null, controller = null;
  let last = null, observedAt = null;
  async function poll() {
    controller = new AbortController();
    try {
      let next;
      try { next = assessServerHealth(await sample(controller.signal)); }
      catch { next = { status: 'unknown', reasons: ['SAMPLE_FAILED'] }; }
      if (!running) return;
      const previous = last;
      last = next;
      observedAt = Date.now();
      if (!previous || previous.status !== next.status || previous.reasons.join('\0') !== next.reasons.join('\0')) {
        try { Promise.resolve(onEvent({ type: 'health.changed', serverId, previous: copy(previous), current: copy(next), observedAt })).catch(() => {}); } catch {}
      }
    } finally {
      controller = null;
      if (running) {
        timer = setTimeout(() => { timer = null; pending = poll(); }, intervalMs);
        timer.unref();
      }
    }
  }
  return {
    start(principal) {
      requirePermission(principal, 'server.configure', serverId);
      if (stopping) fail('BUSY', 'Health monitor is stopping');
      if (running) return;
      running = true;
      last = null;
      observedAt = null;
      pending = poll();
    },
    read(principal) {
      requirePermission(principal, 'server.read', serverId);
      return { running, observedAt, health: copy(last) };
    },
    async stop(principal) {
      requirePermission(principal, 'server.configure', serverId);
      if (!running && !stopping) return;
      running = false;
      stopping = true;
      clearTimeout(timer);
      timer = null;
      controller?.abort();
      try { await pending; } finally { stopping = false; pending = null; }
    },
  };
}
