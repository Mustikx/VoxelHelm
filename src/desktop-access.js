import { createHash } from 'node:crypto';
import { requirePermission } from './authorization.js';

const scoped = Object.freeze({
  'access-context': ['server.read'],
  'exp-contract-info': ['server.read'],
  'server-migration-compatibility': ['server.read'],
  'status': ['server.read'],
  'health-history': ['server.read'],
  'metrics-history': ['server.read'],
  'notifications-list': ['server.read'],
  'server-limits-get': ['server.read'],
  'mod-profile-list': ['server.read'],
  'auto-restart-get': ['server.read'],
  'auto-restart-configure': ['server.configure'],
  'content-context': ['server.read'],
  'content-installed': ['server.read'],
  'files-list': ['server.read'],
  'files-read': ['server.read'],
  'players-list': ['server.read'],
  'players-profile': ['server.read'],
  'worlds-list': ['server.read'],
  'worlds-regions': ['server.read'],
  'proxy-inspect': ['server.read'],
  'plugin-list': ['plugin.manage'],
  'plugin-dispatch': ['plugin.manage'],
  'plugin-job-status': ['plugin.manage'],
  'plugin-job-cancel': ['plugin.manage'],
  'lab-list': ['sandbox.run'],
  'lab-usage': ['sandbox.run'],
  'lab-cleanup': ['sandbox.run'],
  'lab-recover-stale': ['sandbox.run'],
  'lab-diagnose-deps': ['sandbox.run'],
  'lab-resolve-deps': ['sandbox.run'],
  'lab-resolve-repair-start': ['sandbox.run'],
  'lab-isolate-start': ['sandbox.run'],
  'lab-runtime-status': ['sandbox.run'],
  'lab-boot-verify-start': ['sandbox.run'],
  'lab-deploy-list': ['repair.deploy'],
  'lab-deploy-preview': ['repair.deploy'],
  'lab-deploy-apply': ['repair.deploy'],
  'lab-deploy-rollback': ['repair.deploy'],
  'lab-deploy-recover': ['repair.deploy'],
  'lab-update-check': ['sandbox.run'],
  'lab-update-stage-verify-start': ['sandbox.run'],
  'lab-clone-start': ['sandbox.run'],
  'lab-repair-start': ['sandbox.run'],
  'lab-update-start': ['sandbox.run'],
  'lab-revision-verify': ['sandbox.run'],
  'lab-job-status': ['sandbox.run'],
  'lab-job-cancel': ['sandbox.run'],
  'docker-info': ['container.manage'],
  'docker-manage': ['container.manage'],
  'machine-list': ['remote.manage'],
  'machine-manage': ['remote.manage'],
  'jvm-memory-recommendation': ['server.read'],
  'benchmark-capture': ['server.read'],
  'benchmark-compare': ['server.read'],
  'benchmark-list': ['server.read'],
  'automation-list': ['automation.read'],
  'automation-rule-create': ['automation.manage'],
  'automation-rule-remove': ['automation.manage', 'automation.read'],
  'automation-rule-resume': ['automation.manage', 'automation.read'],
  'automation-cancel': ['automation.manage'],
  'security-scan-start': ['security.read'],
  'security-scan-status': ['security.read'],
  'security-scan-cancel': ['security.manage'],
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
  if (action === 'exp-contract-info') {
    requirePermission(principal, 'server.read', serverId || '*');
    return serverId || '*';
  }
  if (!serverId || !Object.hasOwn(scoped, action)) forbidden();
  for (const permission of scoped[action]) requirePermission(principal, permission, serverId);
  if (action === 'automation-rule-create') {
    if (data?.action === 'backup.create') requirePermission(principal, 'backup.create', serverId);
    else if (data?.action === 'server.stop') requirePermission(principal, 'server.stop', serverId);
    else forbidden();
  }
  if (action === 'security-scan-start' && data?.mode === 'osv') requirePermission(principal, 'security.manage', serverId);
  if (action === 'stop' && data?.force === true) requirePermission(principal, 'server.configure', serverId);
  return serverId;
}
export function restrictDesktopResult(action, result) {
  if (action !== 'status') return result;
  const { running, serverState, lastExitCode, lastFailureCode, started, usage, processUsage, tickMetrics, health } = result;
  return { running, serverState, lastExitCode, lastFailureCode, started, usage, processUsage, tickMetrics, health };
}
