import { requirePermission } from './authorization.js';

// The trusted runner must map IDs to trusted files and enforce isolation, limits and cleanup.
let running = false;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const checkAbort = signal => { if (signal?.aborted) fail('ABORTED', 'Isolation cancelled'); };

/** The application must inject a trusted, verified sandbox backend and principal resolver. */
export function createModIsolation({ runInVerifiedSandbox, resolvePrincipal } = {}) {
  if (typeof runInVerifiedSandbox !== 'function' || typeof resolvePrincipal !== 'function') fail('INVALID_ARGUMENT', 'Trusted sandbox runner and principal resolver required');
  return {
    async isolate({ principal, serverId, mods, signal, maxRuns = 32, onProgress } = {}) {
      if (typeof serverId !== 'string' || !serverId.trim() || serverId.trim() === '*' || serverId.length > 256 || /[\x00-\x1f\x7f]/.test(serverId) ||
          (signal !== undefined && !(signal instanceof AbortSignal)) ||
          !Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > 512 || (onProgress !== undefined && typeof onProgress !== 'function') ||
          !Array.isArray(mods) || mods.length < 1 || mods.length > 8 ||
          mods.some(m => typeof m !== 'string' || m.length > 256 || !/^[A-Za-z0-9][A-Za-z0-9._+-]*(?![\s\S])/.test(m) || m.includes('..')) || new Set(mods).size !== mods.length) {
        fail('INVALID_ARGUMENT', 'Provide a server and one to eight unique mod identifiers');
      }
      requirePermission(principal, 'sandbox.run', serverId);
      if (running) fail('BUSY', 'An isolation run is already active');
      running = true;
      const ids = [...mods], observations = [], total = 2 ** ids.length;
      try {
        checkAbort(signal);
        if (total * 2 > maxRuns) return { status: 'inconclusive', reason: 'run budget exhausted', runs: 0 };
        for (let mask = 0; mask < total; mask++) {
          const subset = ids.filter((_, i) => mask & (1 << i));
          let previous;
          for (let repeat = 0; repeat < 2; repeat++) {
            checkAbort(signal);
            const completed = mask * 2 + repeat;
            let current;
            try { current = await resolvePrincipal(principal.id); }
            catch { checkAbort(signal); fail('AUTHORIZATION_UNAVAILABLE', 'Authorization unavailable'); }
            checkAbort(signal);
            if (!current || current.id !== principal.id) fail('FORBIDDEN', 'Permission denied');
            requirePermission(current, 'sandbox.run', serverId);
            let outcome;
            try { outcome = await runInVerifiedSandbox({ serverId, mods: [...subset], signal }); }
            catch { checkAbort(signal); fail('SANDBOX_FAILED', 'Sandbox run failed'); }
            checkAbort(signal);
            try { Promise.resolve(onProgress?.({ runs: completed + 1, maxRuns, totalRuns: total * 2 })).catch(() => {}); } catch { /* Observers do not control isolation. */ }
            checkAbort(signal);
            if (!['pass', 'fail'].includes(outcome)) return { status: 'inconclusive', reason: 'sandbox result unavailable', runs: mask * 2 + repeat + 1 };
            if (previous !== undefined && previous !== outcome) return { status: 'inconclusive', reason: 'inconsistent sandbox results', runs: mask * 2 + repeat + 1 };
            previous = outcome;
          }
          observations.push(previous);
        }
        const runs = total * 2;
        if (observations[0] === 'fail') return { status: 'inconclusive', reason: 'failure without mods', runs };
        for (let mask = 1; mask < total; mask++) {
          if (observations[mask] !== 'pass') continue;
          for (let i = 0; i < ids.length; i++) {
            if ((mask & (1 << i)) && observations[mask ^ (1 << i)] === 'fail') return { status: 'inconclusive', reason: 'non-monotonic failure', runs };
          }
        }
        if (observations[total - 1] === 'pass') return { status: 'inconclusive', reason: 'failure not reproduced', runs };
        const causes = ids.filter((_, i) => observations[1 << i] === 'fail');
        if (causes.length !== 1) return { status: 'inconclusive', reason: 'multiple causes or mod interaction', runs };
        // A single failing singleton is insufficient if another interaction also fails without it.
        const causeIndex = ids.indexOf(causes[0]);
        if (observations.some((outcome, mask) => outcome === 'fail' && !(mask & (1 << causeIndex)))) return { status: 'inconclusive', reason: 'multiple causes or mod interaction', runs };
        return { status: 'isolated', mod: causes[0], runs, limitations: ['Observed sandbox behavior only; intermittent failures may be missed'] };
      } finally { running = false; }
    },
  };
}
