import path from 'node:path';

const activeServerLocks = new Map(); // normalized serverDir -> { operation, startedAt }

export function normalizeServerKey(serverDir) {
  const resolved = path.resolve(String(serverDir || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function getActiveServerOperation(serverDir) {
  return activeServerLocks.get(normalizeServerKey(serverDir)) || null;
}

export async function withServerOperationLock(serverDir, operationName, fn) {
  const key = normalizeServerKey(serverDir);
  const current = activeServerLocks.get(key);
  if (current) {
    throw Error(`Another server operation (${current.operation}) is already in progress for this server`);
  }
  activeServerLocks.set(key, { operation: operationName, startedAt: Date.now() });
  try {
    return await fn();
  } finally {
    activeServerLocks.delete(key);
  }
}
