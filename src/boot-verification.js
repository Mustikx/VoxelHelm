import { requirePermission } from './authorization.js';
import { acquireSandboxSlot } from './sandbox-budget.js';

// The trusted backend must bind the digest to immutable revision contents and enforce isolation and cleanup.
const failure = (code, message) => Object.assign(new Error(message), { code });

export function createBootVerification({ runInVerifiedSandbox, resolvePrincipal } = {}) {
  if (typeof runInVerifiedSandbox !== 'function' || typeof resolvePrincipal !== 'function') throw failure('INVALID_ARGUMENT', 'Trusted sandbox runner and principal resolver required');
  return {
    async verify({ principal, serverId, revisionId, revisionDigest, timeoutMs = 60_000, eulaAccepted, eulaAcceptedBy, eulaAcceptedAt, signal, onProgress } = {}) {
      if (typeof serverId !== 'string' || !serverId.trim() || serverId.trim() === '*' || serverId.length > 256 || /[\x00-\x1f\x7f]/.test(serverId) ||
          typeof revisionId !== 'string' || revisionId.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._-]*(?![\s\S])/.test(revisionId) || revisionId.includes('..') ||
          typeof revisionDigest !== 'string' || !/^[a-f0-9]{64}(?![\s\S])/.test(revisionDigest) ||
          !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000 || (signal !== undefined && !(signal instanceof AbortSignal)) || (onProgress !== undefined && typeof onProgress !== 'function')) {
        throw failure('INVALID_ARGUMENT', 'Invalid verification request');
      }
      requirePermission(principal, 'sandbox.run', serverId);
      if (signal?.aborted) throw failure('ABORTED', 'Verification cancelled');
      const release = acquireSandboxSlot();
      const controller = new AbortController();
      let timer, abortListener;
      const stopped = new Promise((resolve, reject) => {
        abortListener = () => { controller.abort(); reject(failure('ABORTED', 'Verification cancelled')); };
        signal?.addEventListener('abort', abortListener, { once: true });
        timer = setTimeout(() => { controller.abort(); resolve({ status: 'inconclusive', reason: 'timeout', revisionDigest }); }, timeoutMs);
      });
      const emit = phase => {
        try { Promise.resolve(onProgress?.({ phase })).catch(() => {}); } catch {}
      };
      const check = () => { if (controller.signal.aborted) throw failure('ABORTED', 'Verification cancelled'); };
      const authorize = async () => {
        let current;
        try { current = await resolvePrincipal(principal.id); }
        catch { check(); throw failure('AUTHORIZATION_UNAVAILABLE', 'Authorization unavailable'); }
        check();
        if (!current || current.id !== principal.id) throw failure('FORBIDDEN', 'Permission denied');
        requirePermission(current, 'sandbox.run', serverId);
      };
      const work = (async () => {
        try {
          emit('authorizing');
          check();
          await authorize();
          emit('starting');
          check();
          let result;
          try {
            result = await runInVerifiedSandbox({
              serverId,
              revisionId,
              revisionDigest,
              eulaAccepted,
              eulaAcceptedBy,
              eulaAcceptedAt,
              signal: controller.signal,
            });
          } catch (err) {
            check();
            if (err?.code === 'EULA_REQUIRED' || err?.code === 'ISOLATED_RUNTIME_UNAVAILABLE' || err?.code === 'RUNTIME_HASH_MISMATCH') throw err;
            throw failure('SANDBOX_FAILED', 'Sandbox verification failed');
          }
          check();
          emit('checking');
          check();
          await authorize();
          const verifiedLifecycle = result?.processRunning === true || (result?.processRunning === false && result?.shutdownVerified === true && result?.exitCode === 0);
          if (!result || result.revisionDigest !== revisionDigest || result.status !== 'ready' || result.ready !== true || !verifiedLifecycle) {
            return { status: 'inconclusive', reason: 'readiness or revision not verified', revisionDigest };
          }
          return {
            status: 'verified',
            revisionDigest,
            isolated: result.isolated !== false,
            eulaRecorded: Boolean(result.eulaRecorded ?? eulaAccepted),
            runtimeSha256: result.runtimeSha256 || null,
            image: result.image || null,
            limitations: ['Sandbox boot observation only'],
          };
        } finally { release(); }
      })();
      try { return await Promise.race([work, stopped]); }
      finally { clearTimeout(timer); signal?.removeEventListener('abort', abortListener); }
    },
  };
}
