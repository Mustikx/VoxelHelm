import { createHash } from 'node:crypto';
import { requirePermission } from './authorization.js';

const scoped = Object.freeze({
  'access-context': ['server.read'],
  'status': ['server.read'],
  'jvm-memory-recommendation': ['server.read'],
  'benchmark-capture': ['server.read'],
  'benchmark-compare': ['server.read'],
  'spark-measure': ['server.configure'],
  'stop': ['server.stop'],
  'property': ['server.configure'],
  'property-undo': ['server.configure'],
});
function forbidden() { throw Object.assign(new Error('Permission denied'), { code: 'FORBIDDEN' }); }
export function desktopServerId(selected) {
  if (typeof selected !== 'string' || !selected) return null;
  return createHash('sha256').update(selected).digest('hex');
}
/** Legacy actions without a scoped resource boundary are denied to delegated credentials. */
export function authorizeDesktopAction(principal, action, data, selected) {
  const serverId = desktopServerId(selected);
  if (!serverId || !Object.hasOwn(scoped, action)) forbidden();
  for (const permission of scoped[action]) requirePermission(principal, permission, serverId);
  if (action === 'stop' && data?.force === true) requirePermission(principal, 'server.configure', serverId);
  return serverId;
}
export function restrictDesktopResult(action, result) {
  if (action !== 'status') return result;
  const { running, serverState, lastExitCode, lastFailureCode, started, usage, processUsage, tickMetrics, health } = result;
  return { running, serverState, lastExitCode, lastFailureCode, started, usage, processUsage, tickMetrics, health };
}
