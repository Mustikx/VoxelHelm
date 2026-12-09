import { requirePermission } from './authorization.js';

const NAME = /^[a-z][a-z0-9.-]{0,63}$/;
const MAX_BYTES = 65536;
const MAX_PLUGINS = 32;
const MAX_IN_FLIGHT = 32;
const MAX_OPERATIONS = 32;

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

function name(value) {
  if (typeof value !== 'string' || !NAME.test(value)) throw fail('INVALID_INPUT', 'Invalid identifier');
  return value;
}

function json(value) {
  let encoded;
  try { encoded = JSON.stringify(value); } catch { throw fail('INVALID_INPUT', 'Expected JSON data'); }
  if (encoded === undefined || Buffer.byteLength(encoded) > MAX_BYTES) throw fail('INVALID_INPUT', 'JSON data exceeds limit or is invalid');
  return JSON.parse(encoded);
}

function operations(value) {
  if (!Array.isArray(value) || value.length > MAX_OPERATIONS) throw fail('INVALID_INPUT', 'Invalid operations');
  const result = new Map();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') throw fail('INVALID_INPUT', 'Invalid operation');
    const id = name(entry.name);
    const permission = name(entry.permission);
    if (result.has(id)) throw fail('INVALID_INPUT', 'Duplicate operation');
    result.set(id, permission);
  }
  return result;
}

/** The synchronous resolver authenticates the caller and returns current grants. The transport is trusted, not sandboxed. */
export function createPluginHost({ resolvePrincipal, timeoutMs = 5000 } = {}) {
  if (typeof resolvePrincipal !== 'function') throw fail('INVALID_INPUT', 'A trusted principal resolver is required');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw fail('INVALID_INPUT', 'Invalid timeout');
  const plugins = new Map();
  let inFlight = 0;

  function checkServer(serverId) {
    if (typeof serverId !== 'string' || !serverId.trim() || serverId.trim() === '*' || serverId.length > 128 || /[\x00-\x1f\x7f]/.test(serverId)) {
      throw fail('INVALID_INPUT', 'Invalid server ID');
    }
  }

  function checkPrincipal(principal, serverId, permission) {
    checkServer(serverId);
    let current;
    try { current = resolvePrincipal({ principal, serverId }); }
    catch { throw fail('AUTHORIZATION_UNAVAILABLE', 'Authorization unavailable'); }
    if (!principal || typeof principal.id !== 'string' || !principal.id.trim() || !current || current.id !== principal.id) {
      throw fail('FORBIDDEN', 'Permission denied');
    }
    requirePermission(current, permission, serverId);
  }

  function register({ principal, serverId, manifest, transport }) {
    checkPrincipal(principal, serverId, 'plugin.manage');
    if (!manifest || typeof manifest !== 'object' || !transport || typeof transport.invoke !== 'function') throw fail('INVALID_INPUT', 'Invalid plugin');
    const id = name(manifest.id);
    const commands = operations(manifest.commands ?? []);
    const events = operations(manifest.events ?? []);
    if (plugins.has(id)) throw fail('CONFLICT', 'Plugin already registered');
    if (plugins.size >= MAX_PLUGINS) throw fail('LIMIT', 'Plugin limit reached');
    plugins.set(id, { serverId, commands, events, invoke: transport.invoke.bind(transport) });
    return id;
  }

  function unregister({ principal, serverId, pluginId }) {
    checkPrincipal(principal, serverId, 'plugin.manage');
    const plugin = plugins.get(name(pluginId));
    if (!plugin || plugin.serverId !== serverId) throw fail('NOT_FOUND', 'Plugin not found');
    plugins.delete(pluginId);
  }

  async function dispatch({ principal, serverId, pluginId, kind, operation, payload = null, signal, onProgress }) {
    checkServer(serverId);
    name(pluginId); name(operation);
    if (kind !== 'command' && kind !== 'event') throw fail('INVALID_INPUT', 'Invalid operation kind');
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw fail('INVALID_INPUT', 'Invalid signal');
    if (onProgress !== undefined && typeof onProgress !== 'function') throw fail('INVALID_INPUT', 'Invalid progress callback');
    const plugin = plugins.get(pluginId);
    if (!plugin || plugin.serverId !== serverId) throw fail('NOT_FOUND', 'Plugin not found');
    const permission = (kind === 'command' ? plugin.commands : plugin.events).get(operation);
    if (!permission) throw fail('NOT_FOUND', 'Operation not found');
    const data = json(payload);
    if (signal?.aborted) throw fail('CANCELLED', 'Operation cancelled');
    checkPrincipal(principal, serverId, permission);
    if (signal?.aborted) throw fail('CANCELLED', 'Operation cancelled');
    if (plugins.get(pluginId) !== plugin) throw fail('NOT_FOUND', 'Plugin not found');
    if (inFlight >= MAX_IN_FLIGHT) throw fail('LIMIT', 'Too many operations');
    inFlight++;
    const controller = new AbortController();
    let active = true;
    let timer;
    let abort;
    const stopped = new Promise((_, reject) => {
      abort = () => { controller.abort(); reject(fail('CANCELLED', 'Operation cancelled')); };
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => { controller.abort(); reject(fail('TIMEOUT', 'Operation timed out')); }, timeoutMs);
    });
    const pending = (async () => {
      if (controller.signal.aborted) throw fail('CANCELLED', 'Operation cancelled');
      try {
        return await plugin.invoke({ kind, operation, payload: data, signal: controller.signal,
          progress: value => {
            if (!active || !onProgress) return;
            try { Promise.resolve(onProgress(json(value))).catch(() => {}); } catch { /* observers cannot affect execution */ }
          },
        });
      } catch { throw fail('PLUGIN_FAILED', 'Plugin operation failed'); }
    })().then(json).finally(() => { inFlight--; });
    try { return await Promise.race([pending, stopped]); }
    finally { active = false; clearTimeout(timer); signal?.removeEventListener('abort', abort); }
  }

  return Object.freeze({ register, unregister, dispatch });
}
