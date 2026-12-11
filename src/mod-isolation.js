import { requirePermission } from './authorization.js';
import { acquireSandboxSlot } from './sandbox-budget.js';

// The trusted runner must map IDs to trusted files and enforce isolation, limits and cleanup.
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
      const release = acquireSandboxSlot();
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
      } finally { release(); }
    },

    async isolateWithDependencies({ principal, serverId, mods, dependencies = {}, signal, maxRuns = 64, onProgress } = {}) {
      const validMod = m => typeof m === 'string' && m.length > 0 && m.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9._+-]*(?![\s\S])/.test(m) && !m.includes('..');
      if (typeof serverId !== 'string' || !serverId.trim() || serverId.trim() === '*' || serverId.length > 256 || /[\x00-\x1f\x7f]/.test(serverId) ||
          (signal !== undefined && !(signal instanceof AbortSignal)) ||
          !Number.isInteger(maxRuns) || maxRuns < 4 || maxRuns > 512 || (onProgress !== undefined && typeof onProgress !== 'function') ||
          !Array.isArray(mods) || mods.length < 1 || mods.length > 64 ||
          mods.some(m => !validMod(m)) || new Set(mods).size !== mods.length ||
          dependencies === null || typeof dependencies !== 'object' || Array.isArray(dependencies)) {
        fail('INVALID_ARGUMENT', 'Provide a server, 1 to 64 unique mod identifiers, and a valid dependency map');
      }
      const modSet = new Set(mods);
      const depMap = new Map();
      for (const id of mods) {
        const deps = dependencies[id];
        if (deps !== undefined) {
          if (!Array.isArray(deps) || deps.some(d => !validMod(d) || !modSet.has(d))) {
            fail('INVALID_ARGUMENT', `Invalid or missing required dependency in isolation graph for ${id}`);
          }
          depMap.set(id, [...new Set(deps)]);
        } else {
          depMap.set(id, []);
        }
      }
      requirePermission(principal, 'sandbox.run', serverId);
      const release = acquireSandboxSlot();

      const closure = subset => {
        const result = new Set();
        const stack = [...subset];
        while (stack.length > 0) {
          const cur = stack.pop();
          if (result.has(cur)) continue;
          result.add(cur);
          for (const dep of depMap.get(cur) || []) {
            if (!result.has(dep)) stack.push(dep);
          }
        }
        return mods.filter(m => result.has(m));
      };

      const cache = new Map();
      let runs = 0;

      const testSubset = async subset => {
        const expanded = closure(subset);
        const key = JSON.stringify(expanded);
        if (cache.has(key)) return cache.get(key);
        if (runs + 2 > maxRuns) return { status: 'budget_exhausted', expanded };

        let previous;
        for (let repeat = 0; repeat < 2; repeat++) {
          checkAbort(signal);
          let current;
          try { current = await resolvePrincipal(principal.id); }
          catch { checkAbort(signal); fail('AUTHORIZATION_UNAVAILABLE', 'Authorization unavailable'); }
          checkAbort(signal);
          if (!current || current.id !== principal.id) fail('FORBIDDEN', 'Permission denied');
          requirePermission(current, 'sandbox.run', serverId);

          let outcome;
          try { outcome = await runInVerifiedSandbox({ serverId, mods: [...expanded], signal }); }
          catch (err) {
            checkAbort(signal);
            if (err?.code === 'ISOLATED_RUNTIME_UNAVAILABLE' || err?.code === 'EULA_REQUIRED' || err?.code === 'RUNTIME_HASH_MISMATCH') throw err;
            fail('SANDBOX_FAILED', 'Sandbox run failed');
          }
          checkAbort(signal);
          runs++;
          try { Promise.resolve(onProgress?.({ runs, maxRuns, subset: expanded })).catch(() => {}); } catch {}
          checkAbort(signal);
          if (!['pass', 'fail'].includes(outcome)) return { status: 'inconclusive', reason: 'sandbox result unavailable', expanded };
          if (previous !== undefined && previous !== outcome) return { status: 'inconclusive', reason: 'inconsistent sandbox results', expanded };
          previous = outcome;
        }
        const res = { status: previous, expanded };
        cache.set(key, res);
        return res;
      };

      try {
        checkAbort(signal);
        const base = await testSubset([]);
        if (base.status === 'budget_exhausted') return { status: 'inconclusive', reason: 'run budget exhausted', runs };
        if (base.status === 'inconclusive') return { status: 'inconclusive', reason: base.reason, runs };
        if (base.status === 'fail') return { status: 'inconclusive', reason: 'failure without mods', runs };

        const full = await testSubset(mods);
        if (full.status === 'budget_exhausted') return { status: 'inconclusive', reason: 'run budget exhausted', runs };
        if (full.status === 'inconclusive') return { status: 'inconclusive', reason: full.reason, runs };
        if (full.status === 'pass') return { status: 'inconclusive', reason: 'failure not reproduced', runs };

        // Delta debugging (ddmin) preserving dependency closures
        let failing = [...mods];
        let n = 2;
        while (failing.length >= 2) {
          const chunkSize = Math.ceil(failing.length / n);
          let reduced = false;
          for (let start = 0; start < failing.length; start += chunkSize) {
            const part = failing.slice(start, start + chunkSize);
            const res = await testSubset(part);
            if (res.status === 'budget_exhausted') return { status: 'inconclusive', reason: 'run budget exhausted', runs, candidateSet: failing };
            if (res.status === 'inconclusive') return { status: 'inconclusive', reason: res.reason, runs };
            if (res.status === 'fail') {
              failing = part;
              n = 2;
              reduced = true;
              break;
            }
          }
          if (reduced) continue;
          for (let start = 0; start < failing.length; start += chunkSize) {
            const complement = failing.filter((_, idx) => idx < start || idx >= start + chunkSize);
            if (complement.length === 0) continue;
            const res = await testSubset(complement);
            if (res.status === 'budget_exhausted') return { status: 'inconclusive', reason: 'run budget exhausted', runs, candidateSet: failing };
            if (res.status === 'inconclusive') return { status: 'inconclusive', reason: res.reason, runs };
            if (res.status === 'fail') {
              failing = complement;
              n = Math.max(2, n - 1);
              reduced = true;
              break;
            }
          }
          if (!reduced) {
            if (n >= failing.length) break;
            n = Math.min(failing.length, n * 2);
          }
        }

        if (failing.length === 1) {
          const culprit = failing[0];
          const depsOnly = (depMap.get(culprit) || []).length > 0 ? await testSubset(depMap.get(culprit)) : { status: 'pass' };
          if (depsOnly.status === 'budget_exhausted') return { status: 'inconclusive', reason: 'run budget exhausted', runs };
          if (depsOnly.status === 'inconclusive') return { status: 'inconclusive', reason: depsOnly.reason, runs };
          if (depsOnly.status === 'fail') {
            return { status: 'inconclusive', reason: 'dependency failure reproduced without suspect mod', minimalFailingSet: depsOnly.expanded, runs };
          }
          return {
            status: 'isolated',
            mod: culprit,
            closure: closure([culprit]),
            runs,
            limitations: ['Observed dependency-aware sandbox behavior only; intermittent failures may be missed'],
          };
        }

        return {
          status: 'inconclusive',
          reason: 'multiple causes or mod interaction',
          minimalFailingSet: failing,
          runs,
        };
      } finally {
        release();
      }
    },
  };
}
