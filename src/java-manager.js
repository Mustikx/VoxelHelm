import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promises as fs, createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import yauzl from 'yauzl';
import { verifyJavaExecutable } from './environment.js';

const execute = promisify(execFile);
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
    searchRoots.push('/usr/lib/jvm');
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

  const found = [];
  const seenReal = new Set();
  for (const candidate of candidates) {
    try {
      const real = await fs.realpath(candidate);
      const norm = process.platform === 'win32' ? real.toLowerCase() : real;
      if (seenReal.has(norm)) continue;
      seenReal.add(norm);
      const info = await probeJavaInstallation(real);
      found.push({
        ...info,
        managed: Boolean(stateRoot && norm.startsWith((process.platform === 'win32' ? path.join(stateRoot, 'java').toLowerCase() : path.join(stateRoot, 'java')))),
      });
    } catch {
      // Skip invalid/non-existent candidates
    }
  }

  return found.sort((a, b) => (b.major || 0) - (a.major || 0));
}

function adoptiumPlatform() {
  const osMap = { win32: 'windows', linux: 'linux', darwin: 'mac' };
  const archMap = { x64: 'x64', arm64: 'aarch64' };
  const osName = osMap[process.platform];
  const archName = archMap[process.arch];
  if (!osName || !archName) throw Error(`Unsupported platform for automatic Java install: ${process.platform}/${process.arch}`);
  return { osName, archName };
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
    headers: { 'User-Agent': 'VoxelHelm/2.0.0', Accept: 'application/json' },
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
      headers: { 'User-Agent': 'VoxelHelm/2.0.0' },
      signal: signal || AbortSignal.timeout(120_000),
    });
    if (!dlRes.ok) throw Error(`Java download failed with HTTP ${dlRes.status}`);
    const buffer = Buffer.from(await dlRes.arrayBuffer());
    const actualSha = createHash('sha256').update(buffer).digest('hex');
    if (actualSha !== String(pkg.checksum).toLowerCase()) {
      throw Error('Java archive SHA-256 checksum mismatch');
    }

    const archivePath = path.join(staging, pkg.name || `temurin-${major}.zip`);
    await fs.writeFile(archivePath, buffer);

    onProgress({ phase: 'extract', message: `Extracting Temurin Java ${major}...` });
    const extractDir = path.join(staging, 'extracted');
    if (!archivePath.toLowerCase().endsWith('.zip')) {
      throw Error('Automatic extraction currently supports .zip archives; install tar.gz manually if needed');
    }
    await extractZipSafely(archivePath, extractDir);

    const extractedEntries = await fs.readdir(extractDir, { withFileTypes: true });
    const innerDir = extractedEntries.find((e) => e.isDirectory());
    const sourceRoot = innerDir ? path.join(extractDir, innerDir.name) : extractDir;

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

export async function getServerJavaPreference(serverDir) {
  const prefFile = path.join(serverDir, '.voxelhelm-server.json');
  try {
    const data = JSON.parse(await fs.readFile(prefFile, 'utf8'));
    return data?.javaPath || null;
  } catch {
    return null;
  }
}

export async function setServerJavaPreference(serverDir, javaPath) {
  if (javaPath !== null) await verifyJavaExecutable(javaPath);
  const prefFile = path.join(serverDir, '.voxelhelm-server.json');
  let existing = {};
  try {
    existing = JSON.parse(await fs.readFile(prefFile, 'utf8'));
  } catch {}
  const updated = { ...existing, javaPath };
  const tmp = path.join(serverDir, `.voxelhelm-server.${randomUUID()}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(updated, null, 2), 'utf8');
  await fs.rename(tmp, prefFile);
  return updated;
}
