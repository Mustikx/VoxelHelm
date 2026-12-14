import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promises as fs, createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import yauzl from 'yauzl';
import { verifyJavaExecutable } from './environment.js';

const execute = promisify(execFile);
const gunzipAsync = promisify(gunzip);
const ADOPTIUM_API = 'https://api.adoptium.net/v3';
const ALLOWED_JAVA_DOWNLOAD_HOSTS = new Set([
  'api.adoptium.net',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

export function recommendedJavaForMinecraft(mcVersion) {
  if (typeof mcVersion !== 'string' || !mcVersion.trim()) return 21;
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(mcVersion.trim());
  if (!m) return 21;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3] || 0);

  if (major > 1) return 21;
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21;
  if (minor >= 18) return 17;
  if (minor === 17) return 17;
  return 8;
}

export function parseJavaMajorVersion(versionOutput) {
  const m = /(?:version\s+"|java\.version\s*=\s*)(\d+)(?:\.(\d+))?/.exec(String(versionOutput || ''));
  if (!m) return null;
  const first = Number(m[1]);
  if (first === 1 && m[2]) return Number(m[2]);
  return first;
}

export async function probeJavaInstallation(javaPath) {
  await verifyJavaExecutable(javaPath);
  const { stdout, stderr } = await execute(javaPath, ['-XshowSettings:properties', '-version'], {
    timeout: 5000,
    windowsHide: true,
  });
  const combined = `${stderr}\n${stdout}`;
  const major = parseJavaMajorVersion(combined);
  const versionMatch = /version\s+"([^"]+)"/.exec(combined);
  const homeMatch = /^\s*java\.home\s*=\s*(.+)$/m.exec(combined);
  return {
    path: javaPath,
    major,
    version: versionMatch ? versionMatch[1] : String(major || 'unknown'),
    home: homeMatch ? homeMatch[1].trim() : path.dirname(path.dirname(javaPath)),
  };
}

export async function discoverJavaInstallations({ stateRoot, env = process.env } = {}) {
  const executable = process.platform === 'win32' ? 'java.exe' : 'java';
  const candidates = new Set();

  if (env.JAVA_HOME && path.isAbsolute(env.JAVA_HOME)) {
    candidates.add(path.join(env.JAVA_HOME, 'bin', executable));
  }
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (clean && path.isAbsolute(clean)) candidates.add(path.join(clean, executable));
  }

  const searchRoots = [];
  if (stateRoot) searchRoots.push(path.join(stateRoot, 'java'));
  if (process.platform === 'win32') {
    searchRoots.push('C:\\Program Files\\Eclipse Adoptium', 'C:\\Program Files\\Java', 'C:\\Program Files\\Microsoft');
  } else if (process.platform === 'darwin') {
    searchRoots.push('/Library/Java/JavaVirtualMachines');
  } else {
    searchRoots.push('/usr/lib/jvm', '/usr/lib64/jvm', '/usr/java', '/opt/java', '/opt/jdk');
    if (env.HOME && path.isAbsolute(env.HOME)) {
      searchRoots.push(path.join(env.HOME, '.sdkman', 'candidates', 'java'));
    }
  }

  for (const root of searchRoots) {
    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        candidates.add(path.join(root, entry.name, 'bin', executable));
        if (process.platform === 'darwin') {
          candidates.add(path.join(root, entry.name, 'Contents', 'Home', 'bin', executable));
        }
      }
    } catch {
      // Directory does not exist
    }
  }

  const realPaths = [];
  const seenReal = new Set();
  for (const candidate of candidates) {
    try {
      const real = await fs.realpath(candidate);
      const norm = process.platform === 'win32' ? real.toLowerCase() : real;
      if (seenReal.has(norm)) continue;
      seenReal.add(norm);
      realPaths.push({ real, norm });
    } catch {
      // Skip invalid/non-existent candidates
    }
  }

  const managedPrefix = stateRoot
    ? (process.platform === 'win32' ? path.join(stateRoot, 'java').toLowerCase() : path.join(stateRoot, 'java'))
    : '';
  const found = [];
  const batchSize = 4;
  for (let i = 0; i < realPaths.length; i += batchSize) {
    const batch = realPaths.slice(i, i + batchSize);
    const settled = await Promise.allSettled(
      batch.map(async ({ real, norm }) => {
        const info = await probeJavaInstallation(real);
        return {
          ...info,
          managed: Boolean(managedPrefix && norm.startsWith(managedPrefix)),
        };
      })
    );
    for (const item of settled) {
      if (item.status === 'fulfilled') found.push(item.value);
    }
  }

  return found.sort((a, b) => (b.major || 0) - (a.major || 0));
}

export function adoptiumPlatform(platform = process.platform, arch = process.arch) {
  const osMap = { win32: 'windows', linux: 'linux', darwin: 'mac' };
  const archMap = { x64: 'x64', arm64: 'aarch64' };
  const osName = osMap[platform];
  const archName = archMap[arch];
  if (!osName || !archName) throw Error(`Unsupported platform for automatic Java install: ${platform}/${arch}`);
  return { osName, archName };
}

function readTarString(buf, start, end) {
  let stop = start;
  while (stop < end && buf[stop] !== 0) stop += 1;
  return buf.subarray(start, stop).toString('utf8');
}

function parseTarNumber(buf, start, end) {
  if (buf[start] & 0x80) {
    let val = BigInt(buf[start] & 0x7f);
    for (let i = start + 1; i < end; i++) val = (val << 8n) | BigInt(buf[i]);
    if (val > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Tar entry size exceeds safe bounds');
    return Number(val);
  }
  const str = readTarString(buf, start, end).trim();
  if (!str) return 0;
  if (!/^[0-7]+$/.test(str)) throw Error('Invalid tar header field');
  return parseInt(str, 8);
}

function verifyTarChecksum(header) {
  const recorded = parseTarNumber(header, 148, 156);
  let unsignedSum = 0;
  let signedSum = 0;
  for (let i = 0; i < 512; i++) {
    const byte = i >= 148 && i < 156 ? 0x20 : header[i];
    unsignedSum += byte;
    signedSum += byte < 128 ? byte : byte - 256;
  }
  if (recorded !== unsignedSum && recorded !== signedSum) {
    throw Error('Invalid tar header checksum');
  }
}

function parsePaxHeaders(buf) {
  const records = {};
  let offset = 0;
  while (offset < buf.length) {
    const space = buf.indexOf(0x20, offset);
    if (space <= offset) throw Error('Malformed PAX header record');
    const lenStr = buf.subarray(offset, space).toString('utf8');
    if (!/^\d+$/.test(lenStr)) throw Error('Invalid PAX header length');
    const len = Number(lenStr);
    if (!Number.isInteger(len) || len < 3 || offset + len > buf.length || buf[offset + len - 1] !== 0x0a) {
      throw Error('Truncated or malformed PAX header');
    }
    const record = buf.subarray(space + 1, offset + len - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) records[record.slice(0, eq)] = record.slice(eq + 1);
    offset += len;
  }
  return records;
}

/** Extracts a POSIX/USTAR .tar.gz archive while rejecting traversal, links, checksum errors, collisions, and oversized payloads. */
export async function extractTarGzSafely(tgzPath, destDir, { maxBytes = 768 * 1024 * 1024, maxEntries = 20_000 } = {}) {
  await fs.mkdir(destDir, { recursive: true });
  const resolvedDest = path.resolve(destDir);
  let tarBuf;
  try {
    tarBuf = await gunzipAsync(await fs.readFile(tgzPath), { maxOutputLength: maxBytes });
  } catch (err) {
    if (err?.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength/i.test(String(err?.message || ''))) {
      throw Error('Tar archive exceeds maximum extracted byte limit');
    }
    throw err;
  }

  let offset = 0;
  let totalWritten = 0;
  let entryCount = 0;
  let nextPax = null;
  let nextLongName = null;
  const seenFiles = new Set();
  const seenDirs = new Set();

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((b) => b === 0)) break;
    verifyTarChecksum(header);

    const rawSize = parseTarNumber(header, 124, 136);
    if (!Number.isSafeInteger(rawSize) || rawSize < 0 || rawSize > maxBytes) {
      throw Error('Invalid tar entry size');
    }
    const blocks = Math.ceil(rawSize / 512) * 512;
    if (offset + blocks > tarBuf.length) throw Error('Truncated tar archive entry');

    const payload = tarBuf.subarray(offset, offset + rawSize);
    offset += blocks;

    const typeByte = header[156];
    const typeFlag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
    if (typeFlag === 'x') {
      if (rawSize > 1024 * 1024) throw Error('PAX header exceeds size bound');
      nextPax = parsePaxHeaders(payload);
      continue;
    }
    if (typeFlag === 'g') {
      if (rawSize > 1024 * 1024) throw Error('Global PAX header exceeds size bound');
      if (rawSize > 0) {
        const globalPax = parsePaxHeaders(payload);
        if (globalPax.path !== undefined || globalPax.linkpath !== undefined) {
          throw Error('Global PAX header cannot override archive paths');
        }
      }
      continue;
    }
    if (typeFlag === 'L') {
      if (rawSize > 4096) throw Error('GNU LongName header exceeds length bound');
      nextLongName = payload.toString('utf8').replace(/\0+$/, '');
      continue;
    }

    const prefix = readTarString(header, 345, 500);
    const shortName = readTarString(header, 0, 100);
    const headerName = prefix ? `${prefix}/${shortName}` : shortName;
    const rawName = (nextPax?.path ?? nextLongName ?? headerName).replace(/^\.\//, '');
    const entrySize = nextPax?.size !== undefined ? Number(nextPax.size) : rawSize;
    nextPax = null;
    nextLongName = null;
    if (!Number.isSafeInteger(entrySize) || entrySize < 0 || entrySize > maxBytes) {
      throw Error('Tar entry declared size exceeds safe bounds');
    }

    entryCount += 1;
    if (entryCount > maxEntries) throw Error('Tar archive exceeds maximum entry limit');

    const normalized = rawName.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!normalized || normalized === '.') continue;
    const segments = normalized.split('/');
    if (path.isAbsolute(rawName) || rawName.includes('\\') || segments.some((s) => s === '..' || /^[A-Za-z]:$/.test(s))) {
      throw Error(`Unsafe archive entry: ${rawName}`);
    }
    if (['1', '2', '3', '4', '6', 'K'].includes(typeFlag)) {
      throw Error(`Unsupported link or device entry in Java archive: ${rawName}`);
    }

    const target = path.resolve(resolvedDest, ...segments);
    if (!target.startsWith(resolvedDest + path.sep) && target !== resolvedDest) {
      throw Error(`Path traversal in Java archive: ${rawName}`);
    }
    const lowerKey = normalized.toLowerCase();

    if (typeFlag === '5') {
      if (seenFiles.has(lowerKey)) throw Error(`Duplicate or colliding entry in Java archive: ${rawName}`);
      seenDirs.add(lowerKey);
      await fs.mkdir(target, { recursive: true });
      continue;
    }
    if (typeFlag !== '0') continue;

    if (seenFiles.has(lowerKey) || seenDirs.has(lowerKey)) {
      throw Error(`Duplicate or colliding entry in Java archive: ${rawName}`);
    }
    seenFiles.add(lowerKey);

    totalWritten += Math.max(entrySize, rawSize);
    if (totalWritten > maxBytes) throw Error('Tar archive exceeds maximum extracted byte limit');
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, payload, { flag: 'wx' });
    if (process.platform !== 'win32') {
      const mode = parseTarNumber(header, 100, 108) & 0o777;
      await fs.chmod(target, mode ? (mode & 0o755) : 0o644);
    }
  }
}

async function extractZipSafely(zipPath, destDir) {
  await fs.mkdir(destDir, { recursive: true });
  const resolvedDest = path.resolve(destDir);

  await new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err) return reject(err);
      zipfile.on('error', reject);
      zipfile.on('end', resolve);
      zipfile.on('entry', (entry) => {
        const entryName = entry.fileName.replace(/\\/g, '/');
        if (entryName.includes('..') || path.isAbsolute(entryName)) {
          zipfile.close();
          return reject(Error(`Unsafe archive entry: ${entry.fileName}`));
        }
        const target = path.resolve(resolvedDest, entryName);
        if (!target.startsWith(resolvedDest + path.sep) && target !== resolvedDest) {
          zipfile.close();
          return reject(Error(`Path traversal in Java archive: ${entry.fileName}`));
        }
        if (/\/$/.test(entryName)) {
          fs.mkdir(target, { recursive: true })
            .then(() => zipfile.readEntry())
            .catch(reject);
        } else {
          fs.mkdir(path.dirname(target), { recursive: true })
            .then(() => {
              zipfile.openReadStream(entry, (streamErr, readStream) => {
                if (streamErr) return reject(streamErr);
                const ws = createWriteStream(target);
                readStream.on('error', reject);
                ws.on('error', reject);
                ws.on('finish', () => zipfile.readEntry());
                readStream.pipe(ws);
              });
            })
            .catch(reject);
        }
      });
      zipfile.readEntry();
    });
  });
}

export async function installManagedJava(
  majorVersion,
  { stateRoot, fetcher = fetch, signal, onProgress = () => {} } = {}
) {
  const major = Number(majorVersion);
  if (![8, 11, 17, 21].includes(major)) {
    throw Error('Supported Java versions for automatic install are 8, 11, 17, and 21');
  }
  if (!stateRoot) throw Error('stateRoot is required for managed Java installation');

  const { osName, archName } = adoptiumPlatform();
  const apiUrl = `${ADOPTIUM_API}/assets/latest/${major}/hotspot?architecture=${archName}&image_type=jre&os=${osName}&vendor=eclipse`;

  onProgress({ phase: 'query', message: `Querying Adoptium Temurin Java ${major}...` });
  const metaRes = await fetcher(apiUrl, {
    headers: { 'User-Agent': 'VoxelHelm/1.1.0', Accept: 'application/json' },
    signal: signal || AbortSignal.timeout(15_000),
  });
  if (!metaRes.ok) throw Error(`Adoptium API HTTP ${metaRes.status}`);
  const assets = await metaRes.json();
  const pkg = Array.isArray(assets) && assets[0]?.binary?.package;
  if (!pkg?.link || !pkg?.checksum) {
    throw Error(`No Adoptium Temurin JRE ${major} asset found for ${osName}/${archName}`);
  }

  const dlUrl = new URL(pkg.link);
  if (dlUrl.protocol !== 'https:' || !ALLOWED_JAVA_DOWNLOAD_HOSTS.has(dlUrl.hostname.toLowerCase())) {
    throw Error(`Refused untrusted Java download host: ${dlUrl.hostname}`);
  }

  const javaRoot = path.join(stateRoot, 'java');
  const staging = path.join(javaRoot, `.staging-${randomUUID()}`);
  await fs.mkdir(staging, { recursive: true });

  try {
    onProgress({ phase: 'download', message: `Downloading Temurin Java ${major}...` });
    const dlRes = await fetcher(pkg.link, {
      headers: { 'User-Agent': 'VoxelHelm/1.1.0' },
      signal: signal || AbortSignal.timeout(120_000),
    });
    if (!dlRes.ok) throw Error(`Java download failed with HTTP ${dlRes.status}`);
    const buffer = Buffer.from(await dlRes.arrayBuffer());
    const actualSha = createHash('sha256').update(buffer).digest('hex');
    if (actualSha !== String(pkg.checksum).toLowerCase()) {
      throw Error('Java archive SHA-256 checksum mismatch');
    }

    const defaultExt = osName === 'windows' ? 'zip' : 'tar.gz';
    const archivePath = path.join(staging, pkg.name || `temurin-${major}.${defaultExt}`);
    await fs.writeFile(archivePath, buffer);

    onProgress({ phase: 'extract', message: `Extracting Temurin Java ${major}...` });
    const extractDir = path.join(staging, 'extracted');
    const lowerArchive = archivePath.toLowerCase();
    if (lowerArchive.endsWith('.zip')) {
      await extractZipSafely(archivePath, extractDir);
    } else if (lowerArchive.endsWith('.tar.gz') || lowerArchive.endsWith('.tgz')) {
      await extractTarGzSafely(archivePath, extractDir);
    } else {
      throw Error(`Unsupported Java archive format: ${path.basename(archivePath)}`);
    }

    const extractedEntries = await fs.readdir(extractDir, { withFileTypes: true });
    const innerDir = extractedEntries.find((e) => e.isDirectory());
    let sourceRoot = innerDir ? path.join(extractDir, innerDir.name) : extractDir;
    if (process.platform === 'darwin') {
      const macHome = path.join(sourceRoot, 'Contents', 'Home');
      const macStat = await fs.stat(macHome).catch(() => null);
      if (macStat?.isDirectory()) sourceRoot = macHome;
    }

    const finalDir = path.join(javaRoot, `temurin-${major}`);
    await fs.rm(finalDir, { recursive: true, force: true });
    await fs.rename(sourceRoot, finalDir);
    await fs.rm(staging, { recursive: true, force: true });

    const executable = process.platform === 'win32' ? 'java.exe' : 'java';
    const javaBin = path.join(finalDir, 'bin', executable);
    const info = await probeJavaInstallation(javaBin);
    onProgress({ phase: 'complete', message: `Installed Java ${info.version}` });
    return { ...info, managed: true };
  } catch (err) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

const ALLOWED_JVM_FLAG_RE = /^(?:-XX:\+(?:UseG1GC|UseZGC|UseShenandoahGC|ParallelRefProcEnabled|UnlockExperimentalVMOptions|AlwaysPreTouch|DisableExplicitGC|PerfDisableSharedMem)|-XX:(?:MaxGCPauseMillis|G1NewSizePercent|G1MaxNewSizePercent|G1HeapRegionSize|G1ReservePercent|InitiatingHeapOccupancyPercent|SurvivorRatio)=\d{1,6}[MGK]?|-Xmn\d{1,6}[MG])$/;

async function readServerMeta(serverDir) {
  const prefFile = path.join(serverDir, '.voxelhelm-server.json');
  try {
    const data = JSON.parse(await fs.readFile(prefFile, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

async function writeServerMeta(serverDir, patch) {
  const existing = await readServerMeta(serverDir);
  const updated = { ...existing, ...patch };
  const prefFile = path.join(serverDir, '.voxelhelm-server.json');
  const tmp = path.join(serverDir, `.voxelhelm-server.${randomUUID()}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(updated, null, 2), 'utf8');
  await fs.rename(tmp, prefFile);
  return updated;
}

export async function getServerJavaPreference(serverDir) {
  const data = await readServerMeta(serverDir);
  return data.javaPath || null;
}

export async function setServerJavaPreference(serverDir, javaPath) {
  if (javaPath !== null) await verifyJavaExecutable(javaPath);
  return writeServerMeta(serverDir, { javaPath });
}

export async function getServerResourceLimits(serverDir) {
  const data = await readServerMeta(serverDir);
  return {
    memoryMb: Number.isSafeInteger(data.memoryMb) ? data.memoryMb : null,
    minMemoryMb: Number.isSafeInteger(data.minMemoryMb) ? data.minMemoryMb : null,
    jvmFlags: Array.isArray(data.jvmFlags) ? data.jvmFlags.filter((f) => ALLOWED_JVM_FLAG_RE.test(String(f))) : [],
  };
}

export async function setServerResourceLimits(serverDir, { memoryMb = null, minMemoryMb = null, jvmFlags = [] } = {}) {
  let cleanMax = null;
  if (memoryMb !== null && memoryMb !== '') {
    const parsed = Number(memoryMb);
    if (!Number.isSafeInteger(parsed) || parsed < 256 || parsed > 131072) {
      throw Error('memoryMb must be an integer between 256 and 131072 MiB');
    }
    cleanMax = parsed;
  }
  let cleanMin = null;
  if (minMemoryMb !== null && minMemoryMb !== '') {
    const parsed = Number(minMemoryMb);
    if (!Number.isSafeInteger(parsed) || parsed < 128 || parsed > 131072) {
      throw Error('minMemoryMb must be an integer between 128 and 131072 MiB');
    }
    cleanMin = parsed;
  }
  if (cleanMax !== null && cleanMin !== null && cleanMin > cleanMax) {
    throw Error('minMemoryMb cannot exceed memoryMb');
  }
  if (!Array.isArray(jvmFlags) || jvmFlags.length > 24) {
    throw Error('jvmFlags must be an array of at most 24 allowlisted flags');
  }
  const cleanFlags = [];
  for (const raw of jvmFlags) {
    const flag = String(raw || '').trim();
    if (!flag) continue;
    if (!ALLOWED_JVM_FLAG_RE.test(flag)) {
      throw Error(`JVM flag rejected by allowlist policy: ${flag}`);
    }
    if (!cleanFlags.includes(flag)) cleanFlags.push(flag);
  }
  await writeServerMeta(serverDir, {
    memoryMb: cleanMax,
    minMemoryMb: cleanMin,
    jvmFlags: cleanFlags,
  });
  return getServerResourceLimits(serverDir);
}
