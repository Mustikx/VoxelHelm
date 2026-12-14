import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { openDurableAutomation } from './durable-automation.js';
import { backup } from './backup.js';
import { acquireServerLock } from './server-lock.js';

function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function serverId(server) { return createHash('sha256').update(server).digest('hex'); }
function separate(a, b) {
  const inside = (root, target) => { const rel = path.relative(root, target); return !rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)); };
  return !inside(a, b) && !inside(b, a);
}
function cancelled(signal) { if (signal?.aborted) fail('CANCELLED', 'Automation cancelled'); }
async function destinationRoot(source, destination) {
  if (typeof destination !== 'string' || !path.isAbsolute(destination) || destination.length > 4096) fail('INVALID_ARGUMENT', 'Invalid backup directory');
  const st = await fs.lstat(destination);
  if (!st.isDirectory() || st.isSymbolicLink()) fail('INVALID_ARGUMENT', 'Backup directory must be a real directory');
  const sourceStat = await fs.lstat(source);
  if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) fail('INVALID_ARGUMENT', 'Server directory must be a real directory');
  const sourceReal = await fs.realpath(source);
  const real = await fs.realpath(destination);
  if (!separate(sourceReal, real)) fail('INVALID_ARGUMENT', 'Backup directory must be separate from the server');
  return real;
}

/** Local owner adapter for durable rules; actions never run code or replace existing snapshots. */
export async function openDesktopAutomation({ stateDir, stateRoot, selectedServer, serverRunning, acquireMutation, stopManaged, resolvePrincipal = async () => null }) {
  if (typeof selectedServer !== 'function' || typeof serverRunning !== 'function' || typeof acquireMutation !== 'function') fail('INVALID_ARGUMENT', 'Invalid automation dependencies');
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const state = await fs.lstat(stateDir);
  if (!state.isDirectory() || state.isSymbolicLink() || (process.platform !== 'win32' && (state.mode & 0o077))) fail('INVALID_ARGUMENT', 'Automation state directory must be private');
  const principal = { id: 'local-owner', grants: [{ role: 'administrator', serverId: '*' }] };
  let engine;
  function destinationApproved(id, destination) {
    return engine.list(principal, id).some(rule => rule.ownerId === principal.id && rule.action === 'backup.create' && rule.params.destination === destination);
  }
  const historyFile = path.join(stateDir, 'automation-history.json');
  let events = [], historyError = null, writes = Promise.resolve();
  async function loadHistory() {
  try {
    const st = await fs.lstat(historyFile);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 * 1024) fail('CORRUPT_STATE', 'Invalid automation history');
    const history = JSON.parse(await fs.readFile(historyFile, 'utf8'));
    const types = ['started', 'completed', 'failed', 'cancelled', 'skipped', 'backup.warning', 'backup.created'];
    if (!history || history.version !== 1 || !Array.isArray(history.events) || history.events.length > 200 || history.events.some(event => !event || typeof event !== 'object' || Array.isArray(event) || !types.includes(event.type) || !/^[a-f0-9]{64}$/.test(event.serverId) || !Number.isSafeInteger(event.at) || event.at < 0 || Object.keys(event).some(key => !['type', 'serverId', 'ruleId', 'runId', 'code', 'path', 'at'].includes(key)) || ['ruleId', 'runId', 'code', 'path'].some(key => event[key] !== undefined && (typeof event[key] !== 'string' || event[key].length > 4096)))) fail('CORRUPT_STATE', 'Invalid automation history');
    events = history.events;
  } catch (error) { if (error.code !== 'ENOENT') { if (error instanceof SyntaxError) fail('CORRUPT_STATE', 'Invalid automation history'); throw error; } }
  }
  async function saveHistory(snapshot) {
    const temp = path.join(stateDir, '.automation-history-' + randomUUID() + '.tmp');
    let handle, owned = false;
    try {
      handle = await fs.open(temp, 'wx', 0o600); owned = true;
      try { await handle.writeFile(JSON.stringify({ version: 1, events: snapshot })); await handle.sync(); } finally { await handle.close(); handle = null; }
      try { const st = await fs.lstat(historyFile); if (!st.isFile() || st.isSymbolicLink()) fail('CORRUPT_STATE', 'Invalid automation history'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await fs.rename(temp, historyFile); owned = false;
    } finally { await handle?.close().catch(() => {}); if (owned) await fs.unlink(temp).catch(() => {}); }
  }
  function record(event) {
    events.push({ ...event, at: Date.now() }); if (events.length > 200) events.shift();
    const snapshot = events.map(item => ({ ...item }));
    writes = writes.then(() => saveHistory(snapshot)).then(() => { historyError = null; }, () => { historyError = 'HISTORY_WRITE_FAILED'; });
  }
  const actions = {
    'backup.create': {
      permission: 'backup.create',
      validate(params) { return !!params && typeof params === 'object' && !Array.isArray(params) && Object.keys(params).sort().join(',') === 'destination,managedOnly' && typeof params.destination === 'string' && path.isAbsolute(params.destination) && params.destination.length <= 4096 && params.managedOnly === true; },
      async run({ serverId: requested, ownerId, params, signal, reauthorize }) {
        cancelled(signal);
        const source = selectedServer();
        if (!source || serverId(source) !== requested) fail('SERVER_UNAVAILABLE', 'Select the server for this rule');
        if (serverRunning()) fail('SERVER_RUNNING', 'Stop the managed server before backup');
        const release = acquireMutation(); let lock;
        try {
          if (selectedServer() !== source || serverRunning()) fail('SERVER_RUNNING', 'Server state changed');
          lock = await acquireServerLock(source, stateRoot);
          cancelled(signal);
          const destination = await destinationRoot(source, params.destination);
          if (path.relative(params.destination, destination)) fail('INVALID_ARGUMENT', 'Backup directory changed');
          const output = path.join(destination, 'vh-auto-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID());
          const check = async () => {
            cancelled(signal);
            await reauthorize();
            if (ownerId !== principal.id && !destinationApproved(requested, destination)) fail('FORBIDDEN', 'Backup destination is no longer approved');
          };
          await check();
          const result = await backup(source, output, {
            onWarning(warning) { if (warning.activeLock) fail('SERVER_RUNNING', 'An active world lock was detected'); record({ type: 'backup.warning', serverId: requested, code: warning.code }); },
            hooks: { onStageCreated: check, beforeCopyEntry: check, beforeVerify: check, beforeWriteManifest: check, beforePromote: check },
          });
          record({ type: 'backup.created', serverId: requested, path: result });
        } catch (err) {
          if (!err?.code) console.error('Automation backup.create unexpected error:', err?.message || String(err));
          throw err;
        } finally { try { await lock?.release(); } finally { release(); } }
      },
    },
  };
  if (typeof stopManaged === 'function') actions['server.stop'] = {
    permission: 'server.stop',
    validate(params) { return !!params && typeof params === 'object' && !Array.isArray(params) && Object.keys(params).length === 0; },
    async run({ serverId: requested, signal, reauthorize }) {
      cancelled(signal);
      const source = selectedServer();
      if (!source || serverId(source) !== requested || !serverRunning()) fail('SERVER_UNAVAILABLE', 'Managed server is not running');
      const release = acquireMutation();
      try {
        await reauthorize();
        cancelled(signal);
        if (selectedServer() !== source || !serverRunning()) fail('SERVER_UNAVAILABLE', 'Managed server changed');
        await stopManaged({ signal, reauthorize });
      } finally { release(); }
    },
  };
  engine = await openDurableAutomation({ stateDir, actions, resolvePrincipal: async id => id === principal.id ? principal : resolvePrincipal(id), onEvent: record, onLocked: loadHistory, beforeUnlock: async () => { await writes; } });
  async function publish(event) { const result = await engine.publish(event); await writes; return result; }
  function current() {
    const selected = selectedServer();
    if (!selected) fail('SERVER_UNAVAILABLE', 'Select a server folder first');
    return { selected, id: serverId(selected) };
  }
  return {
    async create(data, actor = principal) {
      const { selected, id } = current();
      if (!data || data.confirmed !== true || !['backup.create', 'server.stop'].includes(data.action)) fail('INVALID_ARGUMENT', 'Confirm the automation rule');
      const trigger = data.trigger;
      const events = data.action === 'backup.create' ? ['server.stopped'] : ['server.started', 'health.degraded'];
      if (!trigger || !(trigger.type === 'event' && events.includes(trigger.event) || trigger.type === 'interval' && Number.isSafeInteger(trigger.milliseconds) && trigger.milliseconds >= 60_000 && trigger.milliseconds <= 2_147_483_647)) fail('INVALID_ARGUMENT', 'Invalid automation trigger');
      if (data.action === 'server.stop') {
        if (!actions['server.stop'] || !data.params || typeof data.params !== 'object' || Array.isArray(data.params) || Object.keys(data.params).length) fail('INVALID_ARGUMENT', 'Invalid stop rule');
        return engine.create(actor, { serverId: id, action: data.action, params: {}, trigger });
      }
      if (!data.params || data.params.managedOnly !== true) fail('INVALID_ARGUMENT', 'Confirm managed-only scheduled backup');
      const destination = await destinationRoot(selected, data.params.destination);
      if (actor.id !== principal.id && !destinationApproved(id, destination)) fail('FORBIDDEN', 'Backup destination is not approved');
      return engine.create(actor, { serverId: id, action: 'backup.create', params: { destination, managedOnly: true }, trigger });
    },
    list(actor = principal) { const { id } = current(); return { rules: engine.list(actor, id).map(({ ownerId, ...rule }) => rule), events: events.filter(event => event.serverId === id).map(event => ({ ...event })), historyError }; },
    async resume(data, actor = principal) {
      const { id } = current();
      if (!data || data.confirmed !== true || typeof data.ruleId !== 'string') fail('INVALID_ARGUMENT', 'Confirm rule reactivation');
      if (!engine.list(actor, id).some(rule => rule.id === data.ruleId)) fail('NOT_FOUND', 'Rule not found');
      return engine.resume(actor, data.ruleId);
    },
    async remove(data, actor = principal) {
      const { id } = current();
      if (!data || data.confirmed !== true || typeof data.ruleId !== 'string') fail('INVALID_ARGUMENT', 'Confirm rule removal');
      if (!engine.list(actor, id).some(rule => rule.id === data.ruleId)) fail('NOT_FOUND', 'Rule not found');
      await engine.remove(actor, data.ruleId);
      return { ok: true };
    },
    cancel(data, actor = principal) { current(); if (!data || typeof data.runId !== 'string') fail('INVALID_ARGUMENT', 'Invalid run ID'); engine.cancel(actor, data.runId); return { accepted: true }; },
    async stopped(server) { if (typeof server !== 'string' || selectedServer() !== server || serverRunning()) return; await publish({ serverId: serverId(server), event: 'server.stopped' }); },
    async started(server) { if (typeof server !== 'string' || selectedServer() !== server || !serverRunning()) return; await publish({ serverId: serverId(server), event: 'server.started' }); },
    async healthChanged(id, status) { const server = selectedServer(); if (!server || serverId(server) !== id || status !== 'degraded' || !serverRunning()) return; await publish({ serverId: id, event: 'health.degraded' }); },
    async shutdown() { await engine.shutdown(); await writes; },
  };
}
