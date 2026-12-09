const permissions = new Set([
  'server.read', 'server.start', 'server.stop', 'server.configure',
  'backup.read', 'backup.create', 'backup.restore', 'backup.delete',
  'automation.read', 'automation.manage', 'sandbox.run', 'repair.deploy',
  'security.read', 'security.manage', 'remote.manage', 'container.manage',
  'plugin.manage', 'access.manage',
]);
const roles = Object.freeze({
  viewer: ['server.read', 'backup.read', 'automation.read', 'security.read'],
  operator: ['server.read', 'server.start', 'server.stop', 'backup.read', 'backup.create', 'automation.read', 'sandbox.run', 'security.read'],
  administrator: [...permissions],
});

/** Evaluate a trusted, already-authenticated principal against server-scoped grants. */
export function authorize(principal, permission, serverId) {
  if (!permissions.has(permission) || typeof serverId !== 'string' || !serverId.trim()) return false;
  if (!principal || typeof principal.id !== 'string' || !principal.id.trim() || !Array.isArray(principal.grants)) return false;
  return principal.grants.some(grant =>
    grant && Object.hasOwn(roles, grant.role) &&
    (grant.serverId === serverId || grant.serverId === '*') &&
    roles[grant.role].includes(permission)
  );
}

export function requirePermission(principal, permission, serverId) {
  if (!authorize(principal, permission, serverId)) {
    const error = new Error('Permission denied');
    error.code = 'FORBIDDEN';
    throw error;
  }
}
