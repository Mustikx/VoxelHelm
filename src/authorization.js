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

/** Validate grant records before they enter a trusted identity store. */
export function isValidGrant(grant) {
  if (!grant || typeof grant !== 'object' || Array.isArray(grant) || typeof grant.serverId !== 'string' || !grant.serverId.trim() || grant.serverId.length > 256) return false;
  const keys = Object.keys(grant).sort().join(',');
  if (keys === 'role,serverId') return typeof grant.role === 'string' && Object.hasOwn(roles, grant.role);
  if (keys === 'effect,permission,serverId') return permissions.has(grant.permission) && (grant.effect === 'allow' || grant.effect === 'deny');
  return false;
}

/** Evaluate a trusted, already-authenticated principal against server-scoped grants. */
export function authorize(principal, permission, serverId) {
  if (!permissions.has(permission) || typeof serverId !== 'string' || !serverId.trim()) return false;
  if (!principal || typeof principal.id !== 'string' || !principal.id.trim() || !Array.isArray(principal.grants)) return false;
  let allowed = false;
  for (const grant of principal.grants) {
    if (!grant || typeof grant !== 'object' || (grant.serverId !== serverId && grant.serverId !== '*')) continue;
    if (grant.role === undefined && grant.permission === permission && (grant.effect === 'allow' || grant.effect === 'deny')) {
      if (grant.effect === 'deny') return false;
      allowed = true;
    } else if (grant.permission === undefined && grant.effect === undefined &&
               Object.hasOwn(roles, grant.role) && roles[grant.role].includes(permission)) {
      allowed = true;
    }
  }
  return allowed;
}

export function requirePermission(principal, permission, serverId) {
  if (!authorize(principal, permission, serverId)) {
    const error = new Error('Permission denied');
    error.code = 'FORBIDDEN';
    throw error;
  }
}
