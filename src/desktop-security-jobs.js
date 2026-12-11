import { createHash, randomUUID } from 'node:crypto';
import { createModSecurityScanner } from './mod-security.js';
import { requirePermission } from './authorization.js';

function fail(code, message) { throw Object.assign(new Error(message), { code }); }
export function createDesktopSecurityJobs({ selectedServer, resolvePrincipal = async () => null, fetcher = fetch }) {
  const jobs = new Map();
  let active = null;
  function snapshot(job) { return { jobId: job.id, serverId: job.serverId, mode: job.mode, status: job.status, phase: job.phase, completed: job.completed, total: job.total, errorCode: job.errorCode, result: job.result }; }
  function lookup(id) { if (typeof id !== 'string' || !jobs.has(id)) fail('NOT_FOUND', 'Security scan job not found'); return jobs.get(id); }
  return {
    start(data, actor) {
      const selected = selectedServer();
      if (!selected) fail('INVALID_ARGUMENT', 'Select a server folder first');
      if (!data || !['inventory', 'osv'].includes(data.mode)) fail('INVALID_ARGUMENT', 'Choose a security scan mode');
      if (data.mode === 'osv' && data.allowNetwork !== true) fail('CONSENT_REQUIRED', 'Explicit advisory network consent required');
      if (active) fail('SCAN_BUSY', 'A security scan is already running');
      const serverId = createHash('sha256').update(selected).digest('hex');
      const principal = actor || { id: 'local-owner', grants: [{ role: 'administrator', serverId }] };
      requirePermission(principal, 'security.read', serverId);
      if (data.mode === 'osv') requirePermission(principal, 'security.manage', serverId);
      const id = randomUUID(), controller = new AbortController();
      const job = { id, serverId, mode: data.mode, status: 'running', phase: 'queued', completed: 0, total: 0, errorCode: null, result: null, controller, settled: null };
      for (const [key, item] of jobs) { if (jobs.size < 16) break; if (item.status !== 'running') jobs.delete(key); }
      jobs.set(id, job); active = job;
      const scanner = createModSecurityScanner({ resolveServerRoot: async requested => requested === serverId ? selected : null, resolvePrincipal: async owner => {
        const current = owner === 'local-owner' && !actor ? principal : await resolvePrincipal(owner);
        if (data.mode === 'osv') requirePermission(current, 'security.manage', serverId);
        return current;
      }, fetcher });
      const options = { signal: controller.signal, onProgress(event) { job.phase = event.phase; job.completed = event.completed; job.total = event.total; } };
      const request = { principal, serverId, allowNetwork: data.mode === 'osv' };
      job.settled = (data.mode === 'osv' ? scanner.scan(request, options) : scanner.inventory(request, options)).then(result => {
        job.result = result; job.status = 'succeeded'; job.phase = 'completed';
      }, error => {
        job.errorCode = error?.code || 'SCAN_FAILED'; job.status = job.errorCode === 'CANCELLED' ? 'cancelled' : 'failed'; job.phase = job.status;
      }).finally(() => { if (active === job) active = null; });
      return snapshot(job);
    },
    status(id, actor, serverId) { const job = lookup(id); if (actor) { if (job.serverId !== serverId) fail('NOT_FOUND', 'Security scan job not found'); requirePermission(actor, 'security.read', job.serverId); } return snapshot(job); },
    cancel(id, actor, serverId) { const job = lookup(id); if (actor) { if (job.serverId !== serverId) fail('NOT_FOUND', 'Security scan job not found'); requirePermission(actor, 'security.manage', job.serverId); } if (job.status !== 'running') fail('NOT_RUNNING', 'Security scan is no longer running'); job.controller.abort(); return { accepted: true }; },
    async shutdown() { const job = active; if (!job) return; job.controller.abort(); await job.settled; },
  };
}
