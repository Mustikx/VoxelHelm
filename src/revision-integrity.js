import { promises as fs, constants } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const safeName = name => typeof name === 'string' && name.length > 0 && name.length <= 180 && name !== '.' && name !== '..' && !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
const cancelled = signal => { if (signal?.aborted) fail('CANCELLED', 'Revision verification cancelled'); };

async function readStable(file, max, signal, collect = false) {
  const before = await fs.lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || before.size > max) fail('INVALID_REVISION', 'Invalid revision file');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!same(before, await handle.stat())) fail('REVISION_CHANGED', 'Revision changed');
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(64 * 1024), chunks = []; let size = 0;
    for (;;) {
      cancelled(signal);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > before.size || size > max) fail('REVISION_CHANGED', 'Revision changed');
      const chunk = buffer.subarray(0, bytesRead); hash.update(chunk);
      if (collect) chunks.push(Buffer.from(chunk));
    }
    if (size !== before.size || !same(before, await handle.stat()) || !same(before, await fs.lstat(file))) fail('REVISION_CHANGED', 'Revision changed');
    return { size, sha256: hash.digest('hex'), ...(collect ? { bytes: Buffer.concat(chunks) } : {}) };
  } finally { await handle.close(); }
}

/** Hash and verify all manifest-bound JAR bytes; trusted callers own root isolation. */
export async function verifyRevision(directory, { signal, onProgress = () => {} } = {}) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || typeof onProgress !== 'function') fail('INVALID_ARGUMENT', 'Invalid revision request');
  cancelled(signal);
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('INVALID_REVISION', 'Revision must be a real directory');
  const root = await fs.realpath(directory), manifestPath = path.join(root, 'sandbox-manifest.json');
  const manifestData = await readStable(manifestPath, 1024 * 1024, signal, true);
  let manifest;
  try { manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestData.bytes)); } catch { fail('INVALID_REVISION', 'Invalid revision manifest'); }
  if (!manifest || manifest.version !== 1 || !safeName(manifest.serverJar) || !manifest.serverJar.toLowerCase().endsWith('.jar') || !Array.isArray(manifest.files) || manifest.files.length < 1 || manifest.files.length > 257) fail('INVALID_REVISION', 'Invalid revision manifest');
  const entries = new Map(); let total = 0;
  for (const file of manifest.files) {
    if (!file || typeof file !== 'object' || typeof file.path !== 'string' || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > 256 * 1024 * 1024 || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) fail('INVALID_REVISION', 'Invalid manifest entry');
    const parts = file.path.split('/');
    if (!(parts.length === 1 && parts[0] === manifest.serverJar || parts.length === 2 && parts[0] === 'mods' && safeName(parts[1]) && parts[1].toLowerCase().endsWith('.jar'))) fail('INVALID_REVISION', 'Invalid manifest path');
    const key = file.path.toLowerCase();
    if (entries.has(key)) fail('INVALID_REVISION', 'Duplicate manifest entry');
    entries.set(key, { path: file.path, size: file.size, sha256: file.sha256 });
    total += file.size;
    if (total > 2 * 1024 * 1024 * 1024) fail('LIMIT_EXCEEDED', 'Revision exceeds size limit');
  }
  if (!entries.has(manifest.serverJar.toLowerCase())) fail('INVALID_REVISION', 'Server JAR is missing');
  const top = await fs.readdir(root, { withFileTypes: true });
  if (top.some(item => item.isSymbolicLink() || ![manifest.serverJar, 'mods', 'sandbox-manifest.json'].includes(item.name)) || top.some(item => item.name === 'mods' && !item.isDirectory())) fail('INVALID_REVISION', 'Unexpected revision entry');
  const mods = path.join(root, 'mods'); let actualMods = [];
  try { const modStat = await fs.lstat(mods); if (!modStat.isDirectory() || modStat.isSymbolicLink()) fail('INVALID_REVISION', 'Invalid mods directory'); actualMods = await fs.readdir(mods, { withFileTypes: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const expectedMods = [...entries.values()].filter(entry => entry.path.startsWith('mods/'));
  if (actualMods.length !== expectedMods.length || actualMods.some(item => !item.isFile() || item.isSymbolicLink() || !entries.has(('mods/' + item.name).toLowerCase()))) fail('INVALID_REVISION', 'Revision contents do not match manifest');
  let complete = 0;
  for (const entry of entries.values()) {
    const result = await readStable(path.join(root, ...entry.path.split('/')), 256 * 1024 * 1024, signal);
    if (result.size !== entry.size || result.sha256 !== entry.sha256) fail('VERIFY_FAILED', 'Revision contents do not match manifest');
    try { Promise.resolve(onProgress({ completed: ++complete, total: entries.size })).catch(() => {}); } catch {}
  }
  const after = await readStable(manifestPath, 1024 * 1024, signal);
  if (after.sha256 !== manifestData.sha256 || after.size !== manifestData.size) fail('REVISION_CHANGED', 'Revision manifest changed');
  return { revisionDigest: manifestData.sha256, serverJar: manifest.serverJar, files: [...entries.values()] };
}
