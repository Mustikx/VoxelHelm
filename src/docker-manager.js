import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { requirePermission } from './authorization.js';

const execute = promisify(execFile);
const idPattern = /^[a-f0-9]{64}$/;
const maxMemory = 8 * 1024 ** 3;
const maxCpu = 4;
const maxPids = 512;

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

/** Configuration and enrollments must come from a trusted administrator. */
export function createDockerManager(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw failure('INVALID_CONFIG', 'Invalid container manager configuration');
  const { executable, containers, resolvePrincipal, runner = execute } = options;
  if (typeof executable !== 'string' || !path.isAbsolute(executable) || /\.(?:cmd|bat)$/i.test(executable) || !Array.isArray(containers) || typeof runner !== 'function' || typeof resolvePrincipal !== 'function') {
    throw failure('INVALID_CONFIG', 'A trusted executable, enrollments and principal resolver are required');
  }
  const enrolled = new Map();
  const containerIds = new Set();
  for (const item of containers) {
    if (!item || typeof item.serverId !== 'string' || !item.serverId.trim() || item.serverId.length > 128 || item.serverId.includes('*') || /[\x00-\x1f\x7f-\x9f]/.test(item.serverId) || !idPattern.test(item.containerId) || item.trusted !== true || enrolled.has(item.serverId) || containerIds.has(item.containerId)) {
      throw failure('INVALID_CONFIG', 'Invalid container enrollment');
    }
    enrolled.set(item.serverId, item.containerId);
    containerIds.add(item.containerId);
  }
  async function checkPermission(principal, serverId) {
    requirePermission(principal, 'container.manage', serverId);
    let current;
    try { current = await resolvePrincipal(principal); }
    catch { throw failure('AUTHORIZATION_UNAVAILABLE', 'Authorization unavailable'); }
    if (!current || current.id !== principal.id) throw failure('FORBIDDEN', 'Permission denied');
    requirePermission(current, 'container.manage', serverId);
  }
  async function run(args) {
    try {
      // Do not inherit Docker connection settings or credentials from the host environment.
      const env = process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
      return await runner(executable, args, { shell: false, timeout: 10000, maxBuffer: 1024 * 1024, env, windowsHide: true });
    } catch {
      throw failure('CONTAINER_OPERATION_FAILED', 'Container operation failed');
    }
  }
  async function inspect(id) {
    const result = await run(['inspect', '--type', 'container', id]);
    let data;
    try { data = JSON.parse(result.stdout); } catch { throw failure('INVALID_INSPECTION', 'Invalid container inspection'); }
    if (!Array.isArray(data) || data.length !== 1 || data[0]?.Id !== id || typeof data[0]?.State?.Running !== 'boolean') {
      throw failure('INVALID_INSPECTION', 'Invalid container inspection');
    }
    return data[0];
  }
  return Object.freeze({
    async manage(principal, serverId, operation) {
      await checkPermission(principal, serverId);
      const id = enrolled.get(serverId);
      if (!id || !['status', 'start', 'stop'].includes(operation)) throw failure('INVALID_OPERATION', 'Invalid container operation');
      const container = await inspect(id);
      if (operation === 'start') {
        const config = container.HostConfig;
        const cpu = Number.isSafeInteger(config?.NanoCpus) && config.NanoCpus > 0 ? config.NanoCpus / 1e9 : Number.isSafeInteger(config?.NanoCpus) && config.NanoCpus === 0 && Number.isSafeInteger(config?.CpuQuota) && Number.isSafeInteger(config?.CpuPeriod) && config.CpuPeriod > 0 ? config.CpuQuota / config.CpuPeriod : NaN;
        const emptyOptionalList = value => value === null || Array.isArray(value) && value.length === 0;
        if (!config || config.Privileged !== false || !Number.isSafeInteger(config.Memory) || config.Memory <= 0 || config.Memory > maxMemory ||
            !Number.isFinite(cpu) || cpu <= 0 || cpu > maxCpu || !Number.isInteger(config.PidsLimit) || config.PidsLimit <= 0 || config.PidsLimit > maxPids ||
            (!Array.isArray(container.Mounts) || container.Mounts.length !== 0) || !emptyOptionalList(config.Devices) || !emptyOptionalList(config.CapAdd)) {
          throw failure('UNSAFE_CONTAINER', 'Container does not meet safety limits');
        }
        await checkPermission(principal, serverId);
        await run(['start', id]);
      } else if (operation === 'stop') {
        await checkPermission(principal, serverId);
        await run(['stop', '--time', '5', id]);
      }
      const observed = operation === 'status' ? container : await inspect(id);
      return { containerId: id, running: observed.State.Running };
    },
  });
}
