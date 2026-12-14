import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const MAX_EDIT_BYTES = 2 * 1024 * 1024; // 2 MiB
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

const EDITABLE_EXTENSIONS = new Set([
  '.txt', '.properties', '.yml', '.yaml', '.toml', '.json', '.json5',
  '.cfg', '.conf', '.ini', '.log', '.mcmeta', '.md', '.sh', '.bat', '.ps1', '.js', '.ts',
]);

export function isEditableFilename(name) {
  const lower = String(name || '').toLowerCase();
  if (lower === 'eula.txt' || lower === 'server.properties' || lower.endsWith('.log')) return true;
  const ext = path.extname(lower);
  return EDITABLE_EXTENSIONS.has(ext);
}

export async function resolveSafeServerPath(serverDir, relPath = '') {
  if (!serverDir || !path.isAbsolute(serverDir)) throw Error('Select a server folder first');
  const rootStat = await fs.lstat(serverDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw Error('Server root must be a regular directory');
  }
  const realRoot = await fs.realpath(serverDir);
  const cleaned = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleaned.includes('\0')) throw Error('Invalid path');

  const segments = cleaned ? cleaned.split('/').filter(Boolean) : [];
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || WINDOWS_RESERVED.test(seg)) {
      throw Error(`Unsafe path segment: ${seg}`);
    }
  }

  const candidate = path.resolve(realRoot, ...segments);
  const rootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  if (candidate !== realRoot && !candidate.startsWith(rootPrefix)) {
    throw Error('Path escapes server directory');
  }

  // Verify no intermediate symlink escapes root
  let walk = realRoot;
  for (const seg of segments) {
    walk = path.join(walk, seg);
    try {
      const st = await fs.lstat(walk);
      if (st.isSymbolicLink()) throw Error('Symlinks are not permitted in file manager');
    } catch (err) {
      if (err.code === 'ENOENT') break;
      throw err;
    }
  }

  return { realRoot, target: candidate, relative: segments.join('/') };
}

export async function listDirectory(serverDir, relPath = '') {
  const { target, relative } = await resolveSafeServerPath(serverDir, relPath);
  const st = await fs.lstat(target);
  if (!st.isDirectory()) throw Error('Target is not a directory');

  const entries = await fs.readdir(target, { withFileTypes: true });
  const items = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(target, entry.name);
    const stat = await fs.lstat(full).catch(() => null);
    if (!stat) continue;
    const isDir = entry.isDirectory();
    items.push({
      name: entry.name,
      path: relative ? `${relative}/${entry.name}` : entry.name,
      type: isDir ? 'dir' : 'file',
      size: isDir ? 0 : stat.size,
      mtimeMs: stat.mtimeMs,
      editable: !isDir && isEditableFilename(entry.name) && stat.size <= MAX_EDIT_BYTES,
    });
  }

  items.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return { path: relative, items };
}

export async function readFileText(serverDir, relPath, { maxBytes = MAX_EDIT_BYTES } = {}) {
  const { target, relative } = await resolveSafeServerPath(serverDir, relPath);
  const st = await fs.lstat(target);
  if (st.isSymbolicLink() || !st.isFile()) throw Error('Expected a regular file');
  if (st.size > maxBytes) throw Error(`File exceeds ${Math.round(maxBytes / 1024 / 1024)} MiB editor limit`);
  const content = await fs.readFile(target, 'utf8');
  return { path: relative, size: st.size, mtimeMs: st.mtimeMs, content };
}

export async function writeFileText(serverDir, relPath, content) {
  if (typeof content !== 'string') throw Error('File content must be a string');
  if (Buffer.byteLength(content, 'utf8') > MAX_EDIT_BYTES) {
    throw Error('Content exceeds 2 MiB editor limit');
  }
  const { target, relative } = await resolveSafeServerPath(serverDir, relPath);
  if (!relative) throw Error('Cannot overwrite server root directory');
  const existing = await fs.lstat(target).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  if (existing && (existing.isSymbolicLink() || existing.isDirectory())) {
    throw Error('Target must be a regular file');
  }

  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = path.join(path.dirname(target), `.vh-edit-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, content, { encoding: 'utf8', flush: true });
    await fs.rename(temp, target);
  } catch (err) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw err;
  }
  const st = await fs.lstat(target);
  return { path: relative, size: st.size, mtimeMs: st.mtimeMs };
}

export async function createEntry(serverDir, relPath, kind = 'file') {
  const { target, relative } = await resolveSafeServerPath(serverDir, relPath);
  if (!relative) throw Error('Invalid entry path');
  const exists = await fs.lstat(target).then(() => true).catch(() => false);
  if (exists) throw Error('Entry already exists');
  if (kind === 'dir') {
    await fs.mkdir(target, { recursive: true });
  } else {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, '', { flag: 'wx' });
  }
  return { path: relative, type: kind === 'dir' ? 'dir' : 'file' };
}

export async function renameEntry(serverDir, fromRelPath, toRelPath) {
  const from = await resolveSafeServerPath(serverDir, fromRelPath);
  const to = await resolveSafeServerPath(serverDir, toRelPath);
  if (!from.relative || !to.relative) throw Error('Cannot rename server root');
  await fs.mkdir(path.dirname(to.target), { recursive: true });
  await fs.rename(from.target, to.target);
  return { from: from.relative, to: to.relative };
}

export async function deleteEntry(serverDir, relPath, { confirmed = false } = {}) {
  if (confirmed !== true) throw Error('Explicit confirmation is required to delete files or folders');
  const { target, relative } = await resolveSafeServerPath(serverDir, relPath);
  if (!relative) throw Error('Refused to delete server root directory');
  const st = await fs.lstat(target);
  if (st.isSymbolicLink()) throw Error('Refused to delete symlink');
  await fs.rm(target, { recursive: st.isDirectory(), force: false });
  return { deleted: relative };
}

const MAX_TRANSFER_BYTES = 64 * 1024 * 1024;

export async function copyFileBetweenServers(
  srcServerDir,
  srcRelPath,
  destServerDir,
  destRelPath,
  { overwrite = false, maxBytes = MAX_TRANSFER_BYTES } = {}
) {
  const src = await resolveSafeServerPath(srcServerDir, srcRelPath);
  const dest = await resolveSafeServerPath(destServerDir, destRelPath || src.relative);
  if (!src.relative || !dest.relative) throw Error('Invalid source or destination path');
  if (src.realRoot === dest.realRoot && src.relative === dest.relative) {
    throw Error('Source and destination paths refer to the same file');
  }
  const srcStat = await fs.lstat(src.target);
  if (srcStat.isSymbolicLink() || !srcStat.isFile()) {
    throw Error('Cross-server copy only supports regular non-symlink files');
  }
  if (srcStat.size > maxBytes) {
    throw Error(`File exceeds ${Math.round(maxBytes / 1024 / 1024)} MiB cross-server transfer limit`);
  }
  const destExists = await fs.lstat(dest.target).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  if (destExists) {
    if (destExists.isSymbolicLink() || destExists.isDirectory()) {
      throw Error('Destination target must be a regular file');
    }
    if (!overwrite) throw Error('Destination file already exists');
  }
  await fs.mkdir(path.dirname(dest.target), { recursive: true });
  const temp = path.join(path.dirname(dest.target), `.vh-copy-${randomUUID()}.tmp`);
  try {
    await fs.copyFile(src.target, temp);
    await fs.rename(temp, dest.target);
  } catch (err) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw err;
  }
  return { from: src.relative, to: dest.relative, size: srcStat.size };
}
