import path from 'node:path';
import { listBackups } from './backup.js';
import { requirePermission } from './authorization.js';

function invalid(message) {
  const error = new Error(message);
  error.code = 'INVALID_ARGUMENT';
  return error;
}

function checkAbort(signal) {
  if (signal?.aborted) {
    const error = new Error('Retention planning cancelled');
    error.code = 'CANCELLED';
    throw error;
  }
}

/** Build a review-only retention plan; no snapshots are deleted or modified. */
export async function planBackupRetention({ principal, serverId, root, policy }, { signal, requireSourceMatch = false } = {}) {
  requirePermission(principal, 'backup.read', serverId);
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw invalid('Backup root must be absolute');
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw invalid('Retention policy is required');
  const limits = ['keepLast', 'daily', 'weekly', 'monthly'];
  if (Object.keys(policy).some(key => !limits.includes(key)) ||
      limits.some(key => !Number.isInteger(policy[key]) || policy[key] < (key === 'keepLast' ? 1 : 0) || policy[key] > 3650)) {
    throw invalid('Invalid retention policy');
  }
  checkAbort(signal);
  const snapshots = await listBackups(root);
  checkAbort(signal);
  if (typeof requireSourceMatch !== 'boolean') throw invalid('Invalid source matching option');
  const verified = snapshots.filter(item => item.verified && Number.isFinite(Date.parse(item.createdAt)) && (!requireSourceMatch || item.sourceServerId === serverId))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.name.localeCompare(b.name, 'en'));
  const keep = new Set(verified.slice(0, policy.keepLast).map(item => item.path));
  for (const [kind, limit] of [['daily', policy.daily], ['weekly', policy.weekly], ['monthly', policy.monthly]]) {
    const buckets = new Set();
    for (const item of verified) {
      if (buckets.size >= limit) break;
      const date = new Date(item.createdAt);
      let bucket;
      if (kind === 'monthly') bucket = `${date.getUTCFullYear()}-${date.getUTCMonth()}`;
      else if (kind === 'daily') bucket = Math.floor(date.getTime() / 86_400_000);
      else bucket = Math.floor((date.getTime() + 3 * 86_400_000) / (7 * 86_400_000));
      if (!buckets.has(bucket)) {
        buckets.add(bucket);
        keep.add(item.path);
      }
    }
  }
  return {
    keep: verified.filter(item => keep.has(item.path)),
    candidates: verified.filter(item => !keep.has(item.path)),
    unverified: snapshots.filter(item => !item.verified),
    ...(requireSourceMatch ? { excluded: snapshots.filter(item => item.verified && item.sourceServerId !== serverId) } : {}),
  };
}
