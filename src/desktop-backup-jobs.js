import { createHash, randomUUID } from 'node:crypto';
import { createBackupRecovery } from './backup-recovery.js';
import { createRetentionQuarantine } from './retention-quarantine.js';

function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function identity(selected) {
  const serverId = createHash('sha256').update(selected).digest('hex');
  return { serverId, principal: { id: 'local-owner', grants: [{ role: 'administrator', serverId }] } };
}

/** Adapter for the existing authenticated local desktop session. */
export function createDesktopBackupJobs({ selectedServer, serverRunning, acquireMutation }) {
  const retention = createRetentionQuarantine({ resolvePrincipal: async id => id === 'local-owner' ? { id, grants: [{ role: 'administrator', serverId: '*' }] } : null });
  const jobs = new Map();
  let active = null;
  function snapshot(job) {
    return { jobId: job.id, status: job.status, phase: job.phase, errorCode: job.errorCode, result: job.result, cleanupWarning: job.cleanupWarning };
  }
  function lookup(id) {
    if (typeof id !== 'string' || !jobs.has(id)) fail('NOT_FOUND', 'Recovery job not found');
    return jobs.get(id);
  }
  return {
    async retention(data) {
      const selected = selectedServer();
      if (!selected) fail('INVALID_ARGUMENT', 'Select a server folder first');
      const { serverId, principal } = identity(selected);
      return retention.preview({ principal, serverId, serverRoot: selected, root: data.root, policy: data.policy });
    },
    retentionAction(action, data) {
      const selected = selectedServer();
      if (!selected) fail('INVALID_ARGUMENT', 'Select a server folder first');
      const { serverId, principal } = identity(selected);
      if (action === 'apply') return retention.apply({ principal, serverId, ticket: data.ticket, confirmed: data.confirmed });
      const request = { principal, serverId, serverRoot: selected, root: data.root, quarantineId: data.quarantineId, confirmed: data.confirmed };
      if (action === 'list') return retention.list(request);
      if (action === 'restore') return retention.restore(request);
      if (action === 'purge') return retention.purge(request);
      fail('INVALID_ARGUMENT', 'Invalid retention action');
    },
    start(data) {
      const selected = selectedServer();
      if (!selected) fail('INVALID_ARGUMENT', 'Select a server folder first');
      if (data.confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm recovery to a new folder');
      if (serverRunning()) fail('SERVER_RUNNING', 'Stop the managed server before recovery');
      const release = acquireMutation();
      const { principal, serverId } = identity(selected);
      const id = randomUUID();
      const controller = new AbortController();
      const job = { id, status: 'running', phase: 'queued', errorCode: null, result: null, cleanupWarning: false, controller, settled: null };
      for (const [key, item] of jobs) {
        if (jobs.size < 32) break;
        if (item.status !== 'running') jobs.delete(key);
      }
      jobs.set(id, job);
      active = job;
      const recover = createBackupRecovery({
        resolveServerPaths: async () => ({ serverRoot: selected, backupRoot: data.backupRoot, recoveryRoot: data.recoveryRoot }),
        resolvePrincipal: async ownerId => ownerId === principal.id ? principal : null,
      });
      job.settled = recover({ principal, serverId, snapshotName: data.snapshotName, destinationName: data.destinationName }, {
        signal: controller.signal,
        onProgress(event) {
          if (event.phase === 'cleanup-warning') job.cleanupWarning = true;
          else job.phase = event.phase;
        },
      }).then(result => {
        job.result = result;
        job.status = 'succeeded';
      }, cause => {
        job.errorCode = cause?.code || 'RECOVERY_FAILED';
        job.status = job.errorCode === 'CANCELLED' ? 'cancelled' : 'failed';
      }).finally(() => {
        if (active === job) active = null;
        release();
      });
      return snapshot(job);
    },
    status(id) { return snapshot(lookup(id)); },
    cancel(id) {
      const job = lookup(id);
      if (job.status !== 'running') fail('NOT_RUNNING', 'Recovery job is no longer running');
      job.controller.abort();
      return { accepted: true };
    },
    async shutdown() {
      const job = active;
      if (!job) return;
      job.controller.abort();
      await job.settled;
    },
  };
}
