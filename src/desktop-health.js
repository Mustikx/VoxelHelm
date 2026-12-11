import { createHealthMonitor } from './health-monitor.js';

/** Monitor only the currently selected server and retain bounded transition history. */
export function createDesktopHealth({ sample, intervalMs = 30_000, onTransition = () => {} }) {
  if (typeof sample !== 'function' || typeof onTransition !== 'function') throw Object.assign(Error('Invalid health sampler'), { code: 'INVALID_ARGUMENT' });
  const owner = { id: 'local-owner', grants: [{ role: 'administrator', serverId: '*' }] };
  let monitor = null, serverId = null, events = [], closed = false, tail = Promise.resolve(), shutdownPromise;
  function ordered(fn) { const next = tail.then(fn); tail = next.catch(() => {}); return next; }
  return {
    select(id) { return ordered(async () => {
      if (closed) throw Object.assign(Error('Health monitor closed'), { code: 'MONITOR_CLOSED' });
      if (id === serverId) return;
      if (monitor) await monitor.stop(owner);
      if (closed) throw Object.assign(Error('Health monitor closed'), { code: 'MONITOR_CLOSED' });
      monitor = null; serverId = id; events = [];
      if (!id) return;
      monitor = createHealthMonitor({ serverId: id, intervalMs, sample: signal => sample(id, signal), onEvent: event => {
        events.push(event);
        if (events.length > 100) events.shift();
        try { Promise.resolve(onTransition(structuredClone(event))).catch(() => {}); } catch {}
      } });
      monitor.start(owner);
    }); },
    read(principal = owner) {
      if (!monitor) throw Object.assign(Error('Select a server first'), { code: 'SERVER_UNAVAILABLE' });
      return { ...monitor.read(principal), events: structuredClone(events) };
    },
    shutdown() { if (shutdownPromise) return shutdownPromise; closed = true; shutdownPromise = ordered(async () => { if (monitor) await monitor.stop(owner); monitor = null; serverId = null; events = []; }); return shutdownPromise; },
  };
}
