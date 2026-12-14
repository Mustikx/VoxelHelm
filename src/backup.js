import { promises as fs, createReadStream } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const BACKUP_MANIFEST_FILE = '.voxelhelm-manifest.json';
export const BACKUP_FORMAT_VERSION = 1;

const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const STAGING_PREFIXES = ['.vh-incomplete-', '.vh-staging-', '.vh-restore-staging-', '.vh-retention-'];

function makeError(message, code) {
  const error = Error(message);
  if (code) error.code = code;
  return error;
}

function toPosixRelative(relPath) {
  return relPath.split(path.sep).join('/');
}

function validateRelativePosixPath(p) {
  if (typeof p !== 'string' || p.length === 0) {
    throw Error('Backup manifest is corrupt');
  }
  if (p.includes('\0') || p.includes('\\') || p.startsWith('/') || p.endsWith('/') || /^[A-Za-z]:/.test(p)) {
    throw Error('Backup manifest is corrupt');
  }
  const segments = p.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw Error('Backup manifest is corrupt');
    }
  }
  return p;
}

function isInsideOrEqual(baseDir, candidatePath) {
  const rel = path.relative(baseDir, candidatePath);
  return !rel || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

async function assertNonSymlinkDirectory(dirPath) {
  const st = await fs.lstat(dirPath);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw makeError('Symlinks are not supported: ' + dirPath, 'SYMLINK_UNSUPPORTED');
  }
  return st;
}

async function assertDestinationAvailable(actualPath) {
  try {
    await fs.lstat(actualPath);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw makeError('Destination already exists: ' + actualPath, 'EEXIST');
}

async function scanTree(rootDir, { rejectRootManifest = false } = {}) {
  const directories = [];
  const files = new Map();
  const seenLower = new Set();
  const sessionLocks = [];
  let totalBytes = 0n;

  async function walk(relPosix) {
    const absDir = relPosix ? path.join(rootDir, ...relPosix.split('/')) : rootDir;
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const ent of entries) {
      const childPosix = relPosix ? `${relPosix}/${ent.name}` : ent.name;
      const childAbs = path.join(absDir, ent.name);

      if (ent.isSymbolicLink()) {
        throw makeError('Symlinks are not supported: ' + childAbs, 'SYMLINK_UNSUPPORTED');
      }

      const st = await fs.lstat(childAbs);
      if (st.isSymbolicLink()) {
        throw makeError('Symlinks are not supported: ' + childAbs, 'SYMLINK_UNSUPPORTED');
      }

      if (!relPosix && ent.name.toLowerCase() === BACKUP_MANIFEST_FILE && rejectRootManifest) {
        throw makeError('Source directory cannot already contain ' + BACKUP_MANIFEST_FILE, 'UNEXPECTED_MANIFEST');
      }

      const lower = childPosix.toLowerCase();
      if (seenLower.has(lower)) {
        throw makeError('Backup verification failed: case-insensitive path collision at ' + childPosix, 'CASE_COLLISION');
      }
      seenLower.add(lower);

      if (st.isDirectory()) {
        directories.push(childPosix);
        await walk(childPosix);
      } else if (st.isFile()) {
        if (ent.name === 'session.lock' && (relPosix === '' || !relPosix.includes('/'))) {
          sessionLocks.push(childAbs);
        }
        totalBytes += BigInt(st.size);
        files.set(childPosix, { path: childPosix, absPath: childAbs, size: st.size });
      } else {
        throw makeError('Special files are not supported: ' + childAbs, 'UNSUPPORTED_FILE');
      }
    }
  }

  await walk('');
  return { directories, files, totalBytes, sessionLocks };
}

async function probeSessionLocks(lockPaths) {
  const detected = [];
  for (const lockPath of lockPaths) {
    let activeLock = false;
    try {
      const fh = await fs.open(lockPath, 'r');
      try {
        await fh.read(Buffer.alloc(1), 0, 1, 0);
      } finally {
        await fh.close();
      }
    } catch (error) {
      if (error.code === 'EBUSY' || error.code === 'EACCES') {
        activeLock = true;
      }
    }
    detected.push({ lockPath, activeLock });
  }
  return detected;
}

function emitWarning(options, warning) {
  if (!options) return;
  if (Array.isArray(options.warnings)) {
    options.warnings.push(warning);
  }
  if (typeof options.onWarning === 'function') {
    options.onWarning(warning);
  }
}

async function checkDiskSpace(targetDir, requiredBytes, options = {}) {
  const statfsImpl = options.statfs || fs.statfs;
  if (typeof statfsImpl !== 'function') return;
  const st = await statfsImpl(targetDir);
  if (!st || st.bavail == null || st.bsize == null) return;
  const available = BigInt(st.bavail) * BigInt(st.bsize);
  if (available < BigInt(requiredBytes)) {
    throw makeError('Insufficient disk space for backup', 'ENOSPC');
  }
}

async function inventory(root, relative = '', out = new Map()) {
  const current = relative ? path.join(root, relative) : root;
  const entries = await fs.readdir(current, { withFileTypes: true });
  for (const ent of entries) {
    const relNative = relative ? path.join(relative, ent.name) : ent.name;
    const relPosix = toPosixRelative(relNative);
    const full = path.join(root, relNative);
    if (ent.isSymbolicLink()) {
      throw Error('Symlinks are not supported: ' + full);
    }
    const st = await fs.lstat(full);
    if (st.isSymbolicLink()) {
      throw Error('Symlinks are not supported: ' + full);
    }
    if (st.isDirectory()) {
      out.set(relPosix, 'directory');
      await inventory(root, relNative, out);
    } else if (st.isFile()) {
      out.set(relPosix, await sha256File(full));
    } else {
      throw Error('Special files are not supported: ' + full);
    }
  }
  return out;
}

export async function verifyCopy(source, destination) {
  await assertNonSymlinkDirectory(source);
  await assertNonSymlinkDirectory(destination);
  const a = await inventory(source);
  const b = await inventory(destination);
  if (!a.has(BACKUP_MANIFEST_FILE)) {
    const destManifest = b.get(BACKUP_MANIFEST_FILE);
    if (destManifest && destManifest !== 'directory') {
      b.delete(BACKUP_MANIFEST_FILE);
    }
  }
  if (a.size !== b.size || [...a].some(([name, hash]) => b.get(name) !== hash)) {
    throw makeError('Backup verification failed: contents differ', 'BACKUP_VERIFICATION_FAILED');
  }
  return {
    files: [...a.values()].filter((x) => x !== 'directory').length,
    algorithm: 'SHA-256',
  };
}

async function copyTreeToStage(sourceRoot, stageRoot, scan, options = {}, { excludeRootManifest = false } = {}) {
  const hooks = options.hooks || {};
  for (const dirPosix of scan.directories) {
    if (typeof hooks.beforeCopyEntry === 'function') {
      await hooks.beforeCopyEntry({ relPath: dirPosix, type: 'directory', sourceRoot, stageRoot });
    }
    const stageDir = path.join(stageRoot, ...dirPosix.split('/'));
    await fs.mkdir(stageDir, { recursive: true });
    if (typeof hooks.afterCopyEntry === 'function') {
      await hooks.afterCopyEntry({ relPath: dirPosix, type: 'directory', sourceRoot, stageRoot });
    }
  }

  for (const [filePosix, info] of scan.files) {
    if (excludeRootManifest && filePosix === BACKUP_MANIFEST_FILE) continue;
    const stageFile = path.join(stageRoot, ...filePosix.split('/'));
    if (typeof hooks.beforeCopyEntry === 'function') {
      await hooks.beforeCopyEntry({ relPath: filePosix, type: 'file', srcPath: info.absPath, stagePath: stageFile });
    }
    await fs.copyFile(info.absPath, stageFile, fs.constants.COPYFILE_EXCL);
    if (typeof hooks.afterCopyEntry === 'function') {
      await hooks.afterCopyEntry({ relPath: filePosix, type: 'file', srcPath: info.absPath, stagePath: stageFile });
    }
  }
}

function parseAndValidateManifest(rawText) {
  let manifest;
  try {
    manifest = JSON.parse(rawText);
  } catch {
    throw Error('Backup manifest is corrupt');
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw Error('Backup manifest is corrupt');
  }
  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw Error('Backup manifest is corrupt');
  }
  if (manifest.status !== 'completed') {
    if (manifest.status === 'incomplete' || manifest.status === 'staging' || manifest.status === 'in_progress' || manifest.status === 'in-progress') {
      throw Error('Backup is incomplete');
    }
    throw Error('Backup manifest is corrupt');
  }
  if (manifest.algorithm !== 'SHA-256') {
    throw Error('Backup manifest is corrupt');
  }
  if (manifest.sourceServerId !== undefined && (typeof manifest.sourceServerId !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.sourceServerId))) {
    throw Error('Backup manifest is corrupt');
  }
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt))) {
    throw Error('Backup manifest is corrupt');
  }
  if (!Array.isArray(manifest.directories) || !Array.isArray(manifest.files)) {
    throw Error('Backup manifest is corrupt');
  }

  const seenLower = new Set();
  const dirSet = new Set();
  for (const dir of manifest.directories) {
    validateRelativePosixPath(dir);
    if (dir === BACKUP_MANIFEST_FILE) throw Error('Backup manifest is corrupt');
    const lower = dir.toLowerCase();
    if (seenLower.has(lower)) throw Error('Backup manifest is corrupt');
    seenLower.add(lower);
    dirSet.add(dir);
  }

  const fileMap = new Map();
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw Error('Backup manifest is corrupt');
    }
    const relPath = validateRelativePosixPath(entry.path);
    if (relPath === BACKUP_MANIFEST_FILE) throw Error('Backup manifest is corrupt');
    const lower = relPath.toLowerCase();
    if (seenLower.has(lower)) throw Error('Backup manifest is corrupt');
    seenLower.add(lower);

    if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw Error('Backup manifest is corrupt');
    }
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(entry.sha256)) {
      throw Error('Backup manifest is corrupt');
    }
    fileMap.set(relPath, { path: relPath, size: entry.size, sha256: entry.sha256.toLowerCase() });
  }

  return { manifest, dirSet, fileMap };
}

async function verifyTreeAgainstManifest(rootDir, parsedManifest, { includeRootManifestCheck = true } = {}) {
  const { dirSet, fileMap } = parsedManifest;
  const disk = await scanTree(rootDir, { rejectRootManifest: false });

  if (includeRootManifestCheck && !disk.files.has(BACKUP_MANIFEST_FILE)) {
    throw Error('Backup manifest is corrupt');
  }

  const diskDirs = new Set(disk.directories);
  for (const dir of dirSet) {
    if (!diskDirs.has(dir)) {
      throw Error('Backup verification failed: missing directory ' + dir);
    }
  }
  for (const dir of diskDirs) {
    if (!dirSet.has(dir)) {
      throw Error('Backup verification failed: unexpected directory ' + dir);
    }
  }

  for (const [relPath, expected] of fileMap) {
    const actual = disk.files.get(relPath);
    if (!actual) {
      throw Error('Backup verification failed: missing file ' + relPath);
    }
    if (actual.size !== expected.size) {
      throw Error('Backup verification failed: size mismatch for ' + relPath);
    }
    const digest = await sha256File(actual.absPath);
    if (digest !== expected.sha256) {
      throw Error('Backup verification failed: hash mismatch for ' + relPath);
    }
  }

  for (const relPath of disk.files.keys()) {
    if (relPath === BACKUP_MANIFEST_FILE) continue;
    if (!fileMap.has(relPath)) {
      throw Error('Backup verification failed: unexpected file ' + relPath);
    }
  }
}

export async function verifyBackup(snapshot) {
  await assertNonSymlinkDirectory(snapshot);
  const root = await fs.realpath(snapshot);
  const manifestPath = path.join(root, BACKUP_MANIFEST_FILE);

  let manifestStat = null;
  try {
    manifestStat = await fs.lstat(manifestPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  if (!manifestStat) {
    const disk = await scanTree(root, { rejectRootManifest: false });
    return {
      verified: false,
      legacy: true,
      warning: 'Legacy backup has no integrity manifest; files could not be verified before restore.',
      files: disk.files.size,
    };
  }

  if (manifestStat.isSymbolicLink()) {
    throw Error('Symlinks are not supported: ' + manifestPath);
  }
  if (!manifestStat.isFile()) {
    throw Error('Backup manifest is corrupt');
  }
  if (manifestStat.size > MAX_MANIFEST_BYTES) {
    throw Error('Backup manifest is corrupt');
  }

  const rawText = await fs.readFile(manifestPath, 'utf8');
  const parsed = parseAndValidateManifest(rawText);
  await verifyTreeAgainstManifest(root, parsed, { includeRootManifestCheck: true });

  return {
    verified: true,
    legacy: false,
    warning: null,
    manifest: parsed.manifest,
    files: parsed.manifest.files.length,
  };
}

export async function backup(source, destination, options = {}) {
  await assertNonSymlinkDirectory(source);
  const src = await fs.realpath(source);

  if (typeof destination !== 'string' || !destination) {
    throw makeError('Enter an absolute new destination path', 'INVALID_DESTINATION');
  }
  const dest = path.resolve(destination);
  const destBase = path.basename(dest);
  if (!destBase || destBase === '.' || destBase === '..' || destBase === BACKUP_MANIFEST_FILE) {
    throw makeError('Invalid backup destination name', 'INVALID_DESTINATION');
  }

  const parentRaw = path.dirname(dest);
  const parentStat = await fs.lstat(parentRaw);
  if (!parentStat.isDirectory() && !parentStat.isSymbolicLink()) {
    throw makeError('Not a directory', 'INVALID_DESTINATION');
  }
  const parent = await fs.realpath(parentRaw);
  if (!(await fs.stat(parent)).isDirectory()) {
    throw makeError('Not a directory', 'INVALID_DESTINATION');
  }

  const actual = path.join(parent, destBase);
  if (isInsideOrEqual(src, actual)) {
    throw makeError('Backup destination must be outside the source', 'INVALID_DESTINATION');
  }
  await assertDestinationAvailable(actual);

  const scan = await scanTree(src, { rejectRootManifest: true });

  const lockProbes = await probeSessionLocks(scan.sessionLocks);
  if (lockProbes.length > 0 || options.allowLiveWarning === true) {
    const hasActiveLock = lockProbes.some((p) => p.activeLock);
    emitWarning(options, {
      code: 'live-server-warning',
      activeLock: hasActiveLock,
      locks: lockProbes.map((p) => p.lockPath),
      message:
        'Server session.lock detected or live backup requested; live backups are not guaranteed consistent without stopping the server.',
    });
  }

  await checkDiskSpace(parent, scan.totalBytes, options);

  const hooks = options.hooks || {};
  const stage = await fs.mkdtemp(path.join(parent, '.vh-staging-'));
  let promoted = false;
  try {
    if (typeof hooks.onStageCreated === 'function') {
      await hooks.onStageCreated({ stage, src, actual });
    }
    await copyTreeToStage(src, stage, scan, options, { excludeRootManifest: false });

    const stagedFiles = [];
    for (const [filePosix] of scan.files) {
      const stageFile = path.join(stage, ...filePosix.split('/'));
      const st = await fs.lstat(stageFile);
      stagedFiles.push({
        path: filePosix,
        size: st.size,
        sha256: await sha256File(stageFile),
      });
    }

    if (typeof hooks.beforeVerify === 'function') {
      await hooks.beforeVerify({ src, stage, actual });
    }
    await verifyCopy(src, stage);

    const manifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt: new Date().toISOString(),
      status: 'completed',
      algorithm: 'SHA-256',
      sourceServerId: createHash('sha256').update(src).digest('hex'),
      directories: [...scan.directories],
      files: stagedFiles,
    };

    if (typeof hooks.beforeWriteManifest === 'function') {
      await hooks.beforeWriteManifest({ src, stage, actual, manifest });
    }
    const manifestText = JSON.stringify(manifest, null, 2);
    if (Buffer.byteLength(manifestText, 'utf8') > MAX_MANIFEST_BYTES) {
      throw Error('Backup manifest exceeds the supported size limit');
    }
    await fs.writeFile(path.join(stage, BACKUP_MANIFEST_FILE), manifestText, {
      flag: 'wx',
      flush: true,
    });

    if (typeof hooks.beforePromote === 'function') {
      await hooks.beforePromote({ src, stage, actual, manifest });
    }
    await assertDestinationAvailable(actual);
    await fs.rename(stage, actual);
    promoted = true;
    return actual;
  } catch (error) {
    if (error.code === 'ENOSPC' || error.code === 'EEXIST') throw error;
    throw makeError('Backup incomplete at ' + actual + ': ' + error.message, error.code || 'BACKUP_FAILED');
  } finally {
    if (!promoted) {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function restore(snapshot, destination, options = {}) {
  const verification = await verifyBackup(snapshot);

  if (verification.legacy) {
    if (options.allowUnverified !== true) {
      throw Error('Unverified legacy backup requires explicit confirmation');
    }
    emitWarning(options, {
      code: 'legacy-unverified-backup',
      message: verification.warning,
    });
  }

  const snapReal = await fs.realpath(snapshot);
  if (typeof destination !== 'string' || !destination) {
    throw Error('Enter an absolute new destination path');
  }
  const dest = path.resolve(destination);
  const destBase = path.basename(dest);
  if (!destBase || destBase === '.' || destBase === '..' || destBase === BACKUP_MANIFEST_FILE) {
    throw Error('Invalid restore destination name');
  }

  const parent = await fs.realpath(path.dirname(dest));
  if (!(await fs.stat(parent)).isDirectory()) {
    throw Error('Not a directory');
  }

  const actual = path.join(parent, destBase);
  if (isInsideOrEqual(snapReal, actual)) {
    throw Error('Backup destination must be outside the source');
  }
  await assertDestinationAvailable(actual);

  const snapScan = await scanTree(snapReal, { rejectRootManifest: false });
  const requiredBytes = snapScan.files.has(BACKUP_MANIFEST_FILE)
    ? snapScan.totalBytes - BigInt(snapScan.files.get(BACKUP_MANIFEST_FILE).size)
    : snapScan.totalBytes;

  await checkDiskSpace(parent, requiredBytes, options);

  const hooks = options.hooks || {};
  const stage = await fs.mkdtemp(path.join(parent, '.vh-restore-staging-'));
  let promoted = false;
  try {
    if (typeof hooks.onStageCreated === 'function') {
      await hooks.onStageCreated({ stage, snapshot: snapReal, actual });
    }
    await copyTreeToStage(snapReal, stage, snapScan, options, { excludeRootManifest: true });

    if (typeof hooks.beforeVerify === 'function') {
      await hooks.beforeVerify({ snapshot: snapReal, stage, actual });
    }

    if (verification.legacy) {
      await verifyCopy(snapReal, stage);
    } else {
      const parsed = parseAndValidateManifest(JSON.stringify(verification.manifest));
      await verifyTreeAgainstManifest(stage, parsed, { includeRootManifestCheck: false });
    }

    if (typeof hooks.beforePromote === 'function') {
      await hooks.beforePromote({ snapshot: snapReal, stage, actual });
    }
    await assertDestinationAvailable(actual);
    await fs.rename(stage, actual);
    promoted = true;
    return actual;
  } catch (error) {
    if (error.code === 'ENOSPC' || error.code === 'EEXIST') throw error;
    throw makeError('Restore incomplete at ' + actual + ': ' + error.message, error.code);
  } finally {
    if (!promoted) {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function listBackups(root) {
  await assertNonSymlinkDirectory(root);
  const realRoot = await fs.realpath(root);
  const entries = await fs.readdir(realRoot, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const results = [];
  for (const ent of entries) {
    if (ent.isSymbolicLink() || !ent.isDirectory()) continue;
    if (STAGING_PREFIXES.some((prefix) => ent.name.startsWith(prefix))) continue;
    const candidate = path.join(realRoot, ent.name);
    try {
      const status = await verifyBackup(candidate);
      results.push({
        name: ent.name,
        path: candidate,
        verified: status.verified,
        legacy: status.legacy,
        warning: status.warning,
        createdAt: status.manifest?.createdAt ?? null,
        sourceServerId: status.manifest?.sourceServerId ?? null,
        files: status.files,
      });
    } catch {
      // Exclude directories with corrupt/incomplete manifests or invalid entries.
    }
  }
  return results;
}
