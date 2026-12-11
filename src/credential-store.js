import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { acquireServerLock } from './server-lock.js';
import { isValidGrant } from './authorization.js';

const MAX_USERS = 128, MAX_GRANTS = 32, MAX_BYTES = 512 * 1024, MAX_TTL = 365 * 24 * 60 * 60;
const HASH = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function validScope(value) { return value === '*' || (typeof value === 'string' && HASH.test(value)); }
function validGrants(grants) { return Array.isArray(grants) && grants.length > 0 && grants.length <= MAX_GRANTS && grants.every(grant => isValidGrant(grant) && validScope(grant.serverId)); }
function validRecord(record) {
  return record && typeof record === 'object' && !Array.isArray(record) && UUID.test(record.id) &&
    typeof record.label === 'string' && record.label.trim().length > 0 && record.label.length <= 80 && !/[\x00-\x1f\x7f]/.test(record.label) &&
    HASH.test(record.tokenHash) && validGrants(record.grants) && Number.isSafeInteger(record.createdAt) &&
    Number.isSafeInteger(record.expiresAt) && record.expiresAt > record.createdAt && record.expiresAt - record.createdAt <= MAX_TTL * 1000;
}
function publicRecord(record) { return { id: record.id, label: record.label, grants: structuredClone(record.grants), createdAt: record.createdAt, expiresAt: record.expiresAt }; }

/** Own one private credential directory per process; plaintext tokens are returned only on issuance. */
export async function openCredentialStore(stateDir, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) fail('INVALID_ARGUMENT', 'Invalid credential store');
  const { clock = Date.now } = options;
  if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir) || typeof clock !== 'function') fail('INVALID_ARGUMENT', 'Invalid credential store');
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const rootStat = await fs.lstat(stateDir);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) fail('INVALID_ARGUMENT', 'Credential directory must be a real directory');
  if (process.platform !== 'win32' && (rootStat.mode & 0o077)) fail('INSECURE_PERMISSIONS', 'Credential directory must be private');
  const root = await fs.realpath(stateDir), locks = path.join(root, 'locks');
  await fs.mkdir(locks, { recursive: true, mode: 0o700 });
  const lockStat = await fs.lstat(locks);
  if (!lockStat.isDirectory() || lockStat.isSymbolicLink()) fail('INVALID_ARGUMENT', 'Credential lock directory must be a real directory');
  if (process.platform !== 'win32' && (lockStat.mode & 0o077)) fail('INSECURE_PERMISSIONS', 'Credential lock directory must be private');
  const lock = await acquireServerLock(root, root), file = path.join(root, 'credentials.json');
  let records = [], closed = false;
  try {
    try {
      const st = await fs.lstat(file);
      if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_BYTES) fail('CORRUPT_STATE', 'Invalid credential state');
      if (process.platform !== 'win32' && (st.mode & 0o077)) fail('INSECURE_PERMISSIONS', 'Credential state must be private');
      const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      let text;
      try {
        const opened = await handle.stat();
        if (!opened.isFile() || opened.dev !== st.dev || opened.ino !== st.ino || opened.size !== st.size) fail('CORRUPT_STATE', 'Credential state changed');
        const buffer = Buffer.alloc(MAX_BYTES + 1); let offset = 0;
        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        const after = await handle.stat();
        if (offset > MAX_BYTES || offset !== st.size || after.size !== st.size || after.mtimeMs !== st.mtimeMs || after.ctimeMs !== st.ctimeMs) fail('CORRUPT_STATE', 'Credential state changed');
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset)); } catch { fail('CORRUPT_STATE', 'Invalid credential state'); }
      } finally { await handle.close(); }
      let saved;
      try { saved = JSON.parse(text); } catch { fail('CORRUPT_STATE', 'Invalid credential state'); }
      if (!saved || saved.version !== 1 || !Array.isArray(saved.credentials) || saved.credentials.length > MAX_USERS || !saved.credentials.every(validRecord)) fail('CORRUPT_STATE', 'Invalid credential state');
      if (new Set(saved.credentials.map(item => item.id)).size !== saved.credentials.length || new Set(saved.credentials.map(item => item.tokenHash)).size !== saved.credentials.length) fail('CORRUPT_STATE', 'Duplicate credentials');
      records = saved.credentials;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  } catch (error) { await lock.release(); throw error; }
  async function persist(next) {
    const data = JSON.stringify({ version: 1, credentials: next });
    if (Buffer.byteLength(data) > MAX_BYTES) fail('LIMIT_EXCEEDED', 'Credential store is full');
    const temp = path.join(root, '.credential-' + randomUUID() + '.tmp');
    try {
      await fs.writeFile(temp, data, { flag: 'wx', mode: 0o600, flush: true });
      try { const st = await fs.lstat(file); if (!st.isFile() || st.isSymbolicLink()) fail('CORRUPT_STATE', 'Invalid credential state'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await fs.rename(temp, file);
    } catch (error) { await fs.rm(temp, { force: true }).catch(() => {}); throw error; }
  }
  let tail = Promise.resolve();
  function ordered(fn) { const result = tail.then(fn); tail = result.catch(() => {}); return result; }
  function open() { if (closed) fail('STORE_CLOSED', 'Credential store is closed'); }
  function principal(record) {
    const now = clock();
    if (!record || !Number.isSafeInteger(now) || now < 0 || now >= record.expiresAt) return null;
    return { id: record.id, grants: structuredClone(record.grants) };
  }
  return {
    authenticate(token) {
      open();
      if (typeof token !== 'string' || !/^vh2_[A-Za-z0-9_-]{43}$/.test(token)) return null;
      const candidate = createHash('sha256').update(token).digest();
      let match = null;
      for (const item of records) if (timingSafeEqual(candidate, Buffer.from(item.tokenHash, 'hex'))) match = item;
      return principal(match);
    },
    resolve(id) { open(); return principal(records.find(item => item.id === id)); },
    list() { open(); return records.map(publicRecord); },
    issue(request = {}) {
      return ordered(async () => {
        open();
        if (!request || typeof request !== 'object' || Array.isArray(request)) fail('INVALID_ARGUMENT', 'Invalid credential request');
        const { label, grants, ttlSeconds } = request;
        if (typeof label !== 'string' || !label.trim() || label.length > 80 || /[\x00-\x1f\x7f]/.test(label) || !validGrants(grants) ||
            !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > MAX_TTL) fail('INVALID_ARGUMENT', 'Invalid credential request');
        if (records.length >= MAX_USERS) fail('LIMIT_EXCEEDED', 'Too many credentials');
        const now = clock();
        if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + ttlSeconds * 1000)) fail('INVALID_ARGUMENT', 'Invalid clock');
        const token = 'vh2_' + randomBytes(32).toString('base64url');
        const record = { id: randomUUID(), label: label.trim(), tokenHash: createHash('sha256').update(token).digest('hex'), grants: structuredClone(grants), createdAt: now, expiresAt: now + ttlSeconds * 1000 };
        await persist([...records, record]);
        records.push(record);
        return { ...publicRecord(record), token };
      });
    },
    revoke(id) {
      return ordered(async () => {
        open();
        if (typeof id !== 'string' || !records.some(item => item.id === id)) fail('NOT_FOUND', 'Credential not found');
        const next = records.filter(item => item.id !== id);
        await persist(next); records = next;
      });
    },
    close() { return ordered(async () => { if (closed) return; closed = true; await lock.release(); }); },
  };
}
