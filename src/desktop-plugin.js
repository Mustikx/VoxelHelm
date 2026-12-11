import tls from 'node:tls';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createPluginHost } from './plugin-sdk.js';
import { createPluginTransport } from './plugin-transport.js';
import { requirePermission } from './authorization.js';
import { desktopServerId } from './desktop-access.js';

const OWNER = Object.freeze({ id: 'local-owner', grants: [{ role: 'administrator', serverId: '*' }] });
function fail(code, message) { throw Object.assign(Error(message), { code }); }

/** Connect only to an explicitly approved, certificate-pinned loopback peer. */
export function createDesktopPluginService({ selectedServer, resolvePrincipal }) {
  if (typeof selectedServer !== 'function' || typeof resolvePrincipal !== 'function') fail('INVALID_INPUT', 'Invalid plugin service');
  const connections = new Map(), jobs = new Map();
  let connecting = 0, closed = false;
  const current = actor => actor?.id === OWNER.id ? OWNER : resolvePrincipal(actor?.id);
  const host = createPluginHost({ resolvePrincipal: ({ principal }) => current(principal) });
  function context(actor = OWNER) {
    if (closed) fail('PLUGIN_UNAVAILABLE', 'Plugin service closed');
    let identity;
    try { identity = current(actor); } catch { fail('FORBIDDEN', 'Permission denied'); }
    const id = desktopServerId(selectedServer());
    if (!id || !identity || identity.id !== actor?.id) fail('FORBIDDEN', 'Permission denied');
    requirePermission(identity, 'plugin.manage', id);
    return { id, identity };
  }
  function jobSnapshot(job) { return { jobId: job.id, status: job.status, progress: structuredClone(job.progress), result: structuredClone(job.result), errorCode: job.errorCode }; }
  function jobFor(jobId, serverId) {
    const job = jobs.get(jobId);
    if (!job || job.serverId !== serverId) fail('NOT_FOUND', 'Plugin job not found');
    return job;
  }
  function removeConnection(id) {
    const entry = connections.get(id);
    if (!entry) return;
    connections.delete(id);
    try { host.unregister({ principal: OWNER, serverId: entry.serverId, pluginId: id }); } catch {}
    entry.transport.close();
    entry.socket.destroy();
  }
  return {
    async connect(data, actor = OWNER) {
      const { id: serverId } = context(actor);
      if (actor.id !== OWNER.id) fail('FORBIDDEN', 'Only the local owner may trust a plugin');
      if (!data || data.confirmed !== true || !Number.isSafeInteger(data.port) || data.port < 1 || data.port > 65535 || typeof data.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(data.fingerprint) || !data.manifest || typeof data.manifest !== 'object') fail('INVALID_INPUT', 'Confirm a loopback peer and certificate fingerprint');
      let manifest;
      try { const text = JSON.stringify(data.manifest); if (!text || Buffer.byteLength(text) > 65536) throw Error(); manifest = JSON.parse(text); } catch { fail('INVALID_INPUT', 'Invalid plugin manifest'); }
      if (connections.size + connecting >= 16) fail('LIMIT', 'Plugin connection limit reached');
      connecting++;
      let socket, transport, registered = false;
      try {
        socket = tls.connect({ host: '127.0.0.1', port: data.port, rejectUnauthorized: false, minVersion: 'TLSv1.2' });
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => finish(failError('PLUGIN_CONNECT_FAILED')), 5000);
          const finish = error => { clearTimeout(timer); socket.removeListener('secureConnect', secure); socket.removeListener('error', errorHandler); if (error) reject(error); else resolve(); };
          const errorHandler = () => finish(failError('PLUGIN_CONNECT_FAILED'));
          const secure = () => {
            const cert = socket.getPeerCertificate(true);
            if (!cert?.raw) return finish(failError('PLUGIN_IDENTITY_MISMATCH'));
            const actual = createHash('sha256').update(cert.raw).digest(), expected = Buffer.from(data.fingerprint, 'hex');
            if (!timingSafeEqual(actual, expected)) return finish(failError('PLUGIN_IDENTITY_MISMATCH'));
            finish();
          };
          socket.once('secureConnect', secure); socket.once('error', errorHandler);
        });
        if (closed || desktopServerId(selectedServer()) !== serverId) fail('PLUGIN_UNAVAILABLE', 'Server selection changed');
        transport = createPluginTransport(socket);
        const pluginId = host.register({ principal: OWNER, serverId, manifest, transport });
        registered = true;
        connections.set(pluginId, { serverId, manifest, socket, transport, connectionId: randomUUID(), fingerprint: data.fingerprint, port: data.port });
        socket.once('close', () => { if (connections.get(pluginId)?.socket === socket) removeConnection(pluginId); });
        return { pluginId, serverId };
      } catch (error) {
        if (!registered) { transport?.close(); socket?.destroy(); }
        if (['FORBIDDEN', 'INVALID_INPUT', 'CONFLICT', 'LIMIT', 'PLUGIN_UNAVAILABLE', 'PLUGIN_IDENTITY_MISMATCH'].includes(error?.code)) throw error;
        fail('PLUGIN_CONNECT_FAILED', 'Plugin connection failed');
      } finally { connecting--; }
    },
    list(actor = OWNER) {
      const { id } = context(actor);
      return [...connections.entries()].filter(([, entry]) => entry.serverId === id).map(([pluginId, entry]) => ({ pluginId, manifest: structuredClone(entry.manifest), connectionId: entry.connectionId, fingerprint: entry.fingerprint, port: entry.port }));
    },
    disconnect(pluginId, actor = OWNER) {
      const { id } = context(actor);
      if (actor.id !== OWNER.id) fail('FORBIDDEN', 'Only the local owner may remove a plugin');
      if (connections.get(pluginId)?.serverId !== id) fail('NOT_FOUND', 'Plugin not found');
      removeConnection(pluginId);
      return { ok: true };
    },
    start(data, actor = OWNER) {
      const { id: serverId, identity } = context(actor);
      if (!data || typeof data.pluginId !== 'string' || !connections.has(data.pluginId)) fail('NOT_FOUND', 'Plugin not found');
      if (connections.get(data.pluginId).serverId !== serverId) fail('NOT_FOUND', 'Plugin not found');
      if (data.expectedConnectionId !== undefined && data.expectedConnectionId !== connections.get(data.pluginId).connectionId) fail('PLUGIN_CHANGED', 'Plugin connection changed');
      const manifest = connections.get(data.pluginId).manifest;
      const operations = data.kind === 'command' ? manifest.commands : data.kind === 'event' ? manifest.events : null;
      const operation = Array.isArray(operations) ? operations.find(entry => entry.name === data.operation) : null;
      if (!operation) fail('NOT_FOUND', 'Plugin operation not found');
      requirePermission(identity, operation.permission, serverId);
      if ([...jobs.values()].filter(job => job.status === 'running').length >= 8) fail('LIMIT', 'Too many plugin jobs');
      for (const [id, job] of jobs) { if (jobs.size < 16) break; if (job.status !== 'running') jobs.delete(id); }
      if (jobs.size >= 16) fail('LIMIT', 'Too many plugin jobs');
      const job = { id: randomUUID(), serverId, permission: operation.permission, status: 'running', progress: [], result: null, errorCode: null, controller: new AbortController() };
      jobs.set(job.id, job);
      const reauthorize = () => { const { identity: refreshed } = context(identity); requirePermission(refreshed, operation.permission, serverId); };
      void host.dispatch({ principal: identity, serverId, pluginId: data.pluginId, kind: data.kind, operation: data.operation, payload: data.payload ?? null, signal: job.controller.signal, onProgress: value => {
        try { reauthorize(); } catch { job.controller.abort(); return; }
        if (job.progress.length >= 8) job.progress.shift();
        job.progress.push(value);
      } }).then(result => { try { reauthorize(); job.result = result; job.status = 'succeeded'; } catch { job.status = 'failed'; job.errorCode = 'FORBIDDEN'; } }, error => {
        job.errorCode = typeof error?.code === 'string' && /^[A-Z_]{1,40}$/.test(error.code) ? error.code : 'PLUGIN_FAILED';
        job.status = job.errorCode === 'CANCELLED' ? 'cancelled' : 'failed';
      });
      return jobSnapshot(job);
    },
    status(jobId, actor = OWNER) { const { id, identity } = context(actor), job = jobFor(jobId, id); requirePermission(identity, job.permission, id); return jobSnapshot(job); },
    cancel(jobId, actor = OWNER) {
      const { id, identity } = context(actor), job = jobFor(jobId, id);
      requirePermission(identity, job.permission, id);
      if (job.status !== 'running') fail('NOT_RUNNING', 'Plugin job is no longer running');
      job.controller.abort();
      return { accepted: true };
    },
    shutdown() { if (closed) return; closed = true; for (const job of jobs.values()) if (job.status === 'running') job.controller.abort(); for (const id of [...connections.keys()]) removeConnection(id); },
  };
}

function failError(code) { return Object.assign(Error('Plugin connection failed'), { code }); }
