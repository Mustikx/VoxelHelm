import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promises as fs, createWriteStream } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import yauzl from 'yauzl';
import { backup, verifyBackup } from './core.js';
import { resolveJavaStrict } from './environment.js';
import { inspectServer } from './inspect.js';
import { recommendedJavaForMinecraft } from './java-manager.js';
import { ALLOWED_DOWNLOAD_HOSTS } from './content-providers.js';
import { withServerOperationLock } from './operation-lock.js';

const execute = promisify(execFile);

export const SUPPORTED_DISTRIBUTIONS = [
  'vanilla',
  'paper',
  'purpur',
  'folia',
  'fabric',
  'quilt',
  'forge',
  'neoforge',
  'spigot',
  'bedrock',
  'velocity',
  'bungeecord',
];

const ALLOWED_DIST_HOSTS = new Set([
  'piston-meta.mojang.com',
  'piston-data.mojang.com',
  'launcher.mojang.com',
  'fill.papermc.io',
  'fill-data.papermc.io',
  'api.purpurmc.org',
  'meta.fabricmc.net',
  'meta.quiltmc.org',
  'maven.quiltmc.org',
  'files.minecraftforge.net',
  'maven.minecraftforge.net',
  'maven.neoforged.net',
  'ci.md-5.net',
]);

export const BUILTIN_TEMPLATES = [
  {
    id: 'vanilla-survival',
    name: 'Vanilla Survival',
    distribution: 'vanilla',
    minecraftVersion: '1.21.4',
    memoryMb: 2048,
    properties: { gamemode: 'survival', difficulty: 'normal', 'view-distance': '10', 'simulation-distance': '8' },
  },
  {
    id: 'paper-optimized',
    name: 'Paper Optimized SMP',
    distribution: 'paper',
    minecraftVersion: '1.21.4',
    memoryMb: 4096,
    properties: { gamemode: 'survival', difficulty: 'normal', 'view-distance': '10', 'simulation-distance': '6' },
  },
  {
    id: 'fabric-modded',
    name: 'Fabric Modded Server',
    distribution: 'fabric',
    minecraftVersion: '1.21.4',
    memoryMb: 4096,
    properties: { gamemode: 'survival', difficulty: 'normal', 'view-distance': '10' },
  },
  {
    id: 'velocity-proxy',
    name: 'Velocity Network Proxy',
    distribution: 'velocity',
    minecraftVersion: '3.4.0-SNAPSHOT',
    memoryMb: 1024,
    properties: {},
  },
];

async function fetchJson(url, fetcher = fetch, signal) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !ALLOWED_DIST_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw Error(`Refused untrusted distribution host: ${parsed.hostname}`);
  }
  const res = await fetcher(url, {
    headers: { 'User-Agent': 'VoxelHelm/1.0.2' },
    redirect: 'error',
    signal: signal || AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw Error(`Distribution API HTTP ${res.status} (${url})`);
  return res.json();
}

export async function resolveDistributionDownload(distribution, mcVersion, { fetcher = fetch, signal } = {}) {
  const dist = String(distribution || '').toLowerCase();
  if (!SUPPORTED_DISTRIBUTIONS.includes(dist)) {
    throw Error(`Unsupported distribution: ${distribution}`);
  }

  if (dist === 'vanilla') {
    const manifest = await fetchJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', fetcher, signal);
    const targetId = mcVersion || manifest.latest?.release;
    const entry = (manifest.versions || []).find((v) => v.id === targetId);
    if (!entry) throw Error(`Minecraft Vanilla version ${targetId} not found`);
    const meta = await fetchJson(entry.url, fetcher, signal);
    const srv = meta.downloads?.server;
    if (!srv?.url) throw Error(`No server JAR available for Vanilla ${targetId}`);
    return {
      distribution: 'vanilla',
      minecraftVersion: targetId,
      jarName: 'server.jar',
      url: srv.url,
      sha1: srv.sha1 || null,
    };
  }

  if (dist === 'paper' || dist === 'folia' || dist === 'velocity') {
    const project = dist;
    const projMeta = await fetchJson(`https://fill.papermc.io/v3/projects/${project}`, fetcher, signal);
    const versionGroups = projMeta?.versions && typeof projMeta.versions === 'object' ? Object.values(projMeta.versions) : [];
    const versions = versionGroups.flat().filter((v) => typeof v === 'string');
    const targetVer = mcVersion && versions.includes(mcVersion) ? mcVersion : versions[0];
    if (!targetVer) throw Error(`No versions available for ${project}`);
    const builds = await fetchJson(
      `https://fill.papermc.io/v3/projects/${project}/versions/${encodeURIComponent(targetVer)}/builds`,
      fetcher,
      signal
    );
    if (!Array.isArray(builds) || builds.length === 0) throw Error(`No build available for ${project} ${targetVer}`);
    const latest = builds.find((b) => b.channel === 'STABLE') || builds[0];
    const dl = latest?.downloads?.['server:default'] || Object.values(latest?.downloads || {})[0];
    if (!dl?.url || !dl?.name) throw Error(`No build download available for ${project} ${targetVer}`);
    return {
      distribution: dist,
      minecraftVersion: targetVer,
      build: latest.id,
      jarName: dl.name,
      url: dl.url,
      sha256: dl.checksums?.sha256 || null,
    };
  }

  if (dist === 'purpur') {
    const projMeta = await fetchJson('https://api.purpurmc.org/v2/purpur', fetcher, signal);
    const versions = Array.isArray(projMeta.versions) ? projMeta.versions : [];
    const targetVer = mcVersion && versions.includes(mcVersion) ? mcVersion : versions[versions.length - 1];
    if (!targetVer) throw Error('No versions available for Purpur');
    return {
      distribution: 'purpur',
      minecraftVersion: targetVer,
      jarName: `purpur-${targetVer}.jar`,
      url: `https://api.purpurmc.org/v2/purpur/${encodeURIComponent(targetVer)}/latest/download`,
      sha256: null,
    };
  }

  if (dist === 'fabric') {
    const loaders = await fetchJson('https://meta.fabricmc.net/v2/versions/loader', fetcher, signal);
    const installers = await fetchJson('https://meta.fabricmc.net/v2/versions/installer', fetcher, signal);
    const games = await fetchJson('https://meta.fabricmc.net/v2/versions/game', fetcher, signal);
    const gameVer = mcVersion || games.find((g) => g.stable)?.version || games[0]?.version;
    const loaderVer = loaders.find((l) => l.stable)?.version || loaders[0]?.version;
    const instVer = installers.find((i) => i.stable)?.version || installers[0]?.version;
    if (!gameVer || !loaderVer || !instVer) throw Error('Unable to resolve Fabric version metadata');
    return {
      distribution: 'fabric',
      minecraftVersion: gameVer,
      loaderVersion: loaderVer,
      jarName: `fabric-server-mc.${gameVer}-loader.${loaderVer}-launcher.${instVer}.jar`,
      url: `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(gameVer)}/${encodeURIComponent(loaderVer)}/${encodeURIComponent(instVer)}/server/jar`,
      sha256: null,
    };
  }

  if (dist === 'bungeecord') {
    return {
      distribution: 'bungeecord',
      minecraftVersion: 'latest',
      jarName: 'BungeeCord.jar',
      url: 'https://ci.md-5.net/job/BungeeCord/lastSuccessfulBuild/artifact/bootstrap/target/BungeeCord.jar',
      sha256: null,
    };
  }

  if (dist === 'quilt') {
    const games = await fetchJson('https://meta.quiltmc.org/v3/versions/game', fetcher, signal);
    const gameVer = mcVersion || games.find((g) => g.stable)?.version || games[0]?.version;
    if (!gameVer) throw Error('Unable to resolve Quilt Minecraft version');
    const loaders = await fetchJson(`https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(gameVer)}`, fetcher, signal);
    const loaderVer = loaders[0]?.loader?.version;
    const installers = await fetchJson('https://meta.quiltmc.org/v3/versions/installer', fetcher, signal);
    const instVer = installers[0]?.version;
    if (!loaderVer || !instVer) throw Error(`No Quilt server build available for ${gameVer}`);
    return {
      distribution: 'quilt',
      minecraftVersion: gameVer,
      loaderVersion: loaderVer,
      jarName: `quilt-installer-${instVer}.jar`,
      url: `https://maven.quiltmc.org/repository/release/org/quiltmc/quilt-installer/${encodeURIComponent(instVer)}/quilt-installer-${encodeURIComponent(instVer)}.jar`,
      isInstaller: true,
      installerArgs: (jarName) => ['-jar', jarName, 'install', 'server', gameVer, loaderVer, '--install-dir=.', '--download-server'],
      expectedServerJar: 'quilt-server-launch.jar',
      sha256: null,
    };
  }

  if (dist === 'forge') {
    const promo = await fetchJson('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json', fetcher, signal);
    const targetMc = mcVersion || '1.21.4';
    const promos = promo?.promos || {};
    const forgeVer = promos[`${targetMc}-recommended`] || promos[`${targetMc}-latest`];
    if (!forgeVer) throw Error(`No Forge release found for Minecraft ${targetMc}`);
    const fullVer = `${targetMc}-${forgeVer}`;
    return {
      distribution: 'forge',
      minecraftVersion: targetMc,
      loaderVersion: forgeVer,
      jarName: `forge-${fullVer}-installer.jar`,
      url: `https://maven.minecraftforge.net/net/minecraftforge/forge/${encodeURIComponent(fullVer)}/forge-${encodeURIComponent(fullVer)}-installer.jar`,
      isInstaller: true,
      installerArgs: (jarName) => ['-jar', jarName, '--installServer'],
      expectedServerJar: null, // Forge 1.17+ uses run.bat/run.sh
      sha256: null,
    };
  }

  if (dist === 'neoforge') {
    const meta = await fetchJson('https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge', fetcher, signal);
    const versions = Array.isArray(meta?.versions) ? meta.versions : [];
    const targetMc = mcVersion || '1.21.4';
    const mcMatch = /^1\.(\d+)(?:\.(\d+))?/.exec(targetMc);
    const prefix = mcMatch ? `${mcMatch[1]}.${mcMatch[2] || '0'}.` : '';
    const matching = prefix ? versions.filter((v) => v.startsWith(prefix)) : versions;
    const neoVer = matching[matching.length - 1] || versions[versions.length - 1];
    if (!neoVer) throw Error(`No NeoForge release found for Minecraft ${targetMc}`);
    return {
      distribution: 'neoforge',
      minecraftVersion: targetMc,
      loaderVersion: neoVer,
      jarName: `neoforge-${neoVer}-installer.jar`,
      url: `https://maven.neoforged.net/releases/net/neoforged/neoforge/${encodeURIComponent(neoVer)}/neoforge-${encodeURIComponent(neoVer)}-installer.jar`,
      isInstaller: true,
      installerArgs: (jarName) => ['-jar', jarName, '--installServer'],
      expectedServerJar: null,
      sha256: null,
    };
  }

  // Distributions requiring official manual/installer flow (Spigot BuildTools, Bedrock)
  return {
    distribution: dist,
    minecraftVersion: mcVersion || 'latest',
    manualRequired: true,
    guideUrl:
      dist === 'spigot'
        ? 'https://www.spigotmc.org/wiki/buildtools/'
        : 'https://www.minecraft.net/en-us/download/server/bedrock',
  };
}

export async function createServerInstance(
  {
    targetDir,
    name,
    distribution = 'paper',
    minecraftVersion = '',
    memoryMb = 2048,
    properties = {},
    eulaAccepted = false,
    fetcher = fetch,
    signal,
  } = {}
) {
  if (!targetDir || !path.isAbsolute(targetDir)) throw Error('Enter an absolute target folder');
  if (eulaAccepted === 'auto') throw Error('Automatic EULA acceptance is not permitted');

  const resolved = await resolveDistributionDownload(distribution, minecraftVersion, { fetcher, signal });
  await fs.mkdir(targetDir, { recursive: true });

  let downloadedJar = null;
  if (!resolved.manualRequired && resolved.url) {
    const parsed = new URL(resolved.url);
    if (parsed.protocol !== 'https:' || !ALLOWED_DIST_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw Error(`Refused untrusted download host: ${parsed.hostname}`);
    }
    const res = await fetcher(resolved.url, {
      headers: { 'User-Agent': 'VoxelHelm/1.0.2' },
      signal: signal || AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw Error(`Server JAR download failed with HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (resolved.sha256) {
      const actual = createHash('sha256').update(buf).digest('hex');
      if (actual !== resolved.sha256.toLowerCase()) throw Error('Server JAR SHA-256 verification failed');
    } else if (resolved.sha1) {
      const actual = createHash('sha1').update(buf).digest('hex');
      if (actual !== resolved.sha1.toLowerCase()) throw Error('Server JAR SHA-1 verification failed');
    }
    const jarPath = path.join(targetDir, resolved.jarName);
    await fs.writeFile(jarPath, buf, { flush: true });
    if (resolved.isInstaller && typeof resolved.installerArgs === 'function') {
      const javaExe = await resolveJavaStrict();
      await execute(javaExe, resolved.installerArgs(resolved.jarName), {
        cwd: targetDir,
        timeout: 300_000,
        windowsHide: true,
      });
      downloadedJar = resolved.expectedServerJar || resolved.jarName;
    } else {
      downloadedJar = resolved.jarName;
    }
  }

  // Write server.properties if properties provided (never touch eula.txt unless user explicitly accepted)
  const propLines = Object.entries(properties || {})
    .filter(([k, v]) => /^[A-Za-z0-9._-]+$/.test(k) && !String(v).includes('\n'))
    .map(([k, v]) => `${k}=${v}`);
  if (propLines.length > 0) {
    await fs.writeFile(path.join(targetDir, 'server.properties'), propLines.join('\n') + '\n', 'utf8');
  }

  if (eulaAccepted === true) {
    await fs.writeFile(
      path.join(targetDir, 'eula.txt'),
      '# Explicitly accepted by user during server creation\neula=true\n',
      'utf8'
    );
  }

  const meta = {
    name: name || path.basename(targetDir),
    distribution: resolved.distribution,
    minecraftVersion: resolved.minecraftVersion,
    recommendedJava: recommendedJavaForMinecraft(resolved.minecraftVersion),
    memoryMb: Number(memoryMb) || 2048,
    jar: downloadedJar,
    createdAt: Date.now(),
  };
  await fs.writeFile(path.join(targetDir, '.voxelhelm-server.json'), JSON.stringify(meta, null, 2), 'utf8');

  return {
    ...meta,
    targetDir,
    manualRequired: Boolean(resolved.manualRequired),
    guideUrl: resolved.guideUrl || null,
  };
}

export async function importExistingServer(sourceDir, { targetDir = null, copy = false } = {}) {
  if (!sourceDir || !path.isAbsolute(sourceDir)) throw Error('Enter an absolute source server folder');
  const inspected = await inspectServer(sourceDir);

  let dest = sourceDir;
  if (copy) {
    if (!targetDir || !path.isAbsolute(targetDir)) throw Error('Enter an absolute destination folder for migration copy');
    await fs.cp(sourceDir, targetDir, { recursive: true, dereference: false });
    dest = targetDir;
  }

  return {
    serverDir: dest,
    copied: Boolean(copy),
    inspection: inspected,
  };
}

export async function listTemplates(stateRoot) {
  const customDir = stateRoot ? path.join(stateRoot, 'templates') : null;
  const custom = [];
  if (customDir) {
    try {
      const files = await fs.readdir(customDir);
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        try {
          const parsed = JSON.parse(await fs.readFile(path.join(customDir, file), 'utf8'));
          if (parsed?.id && parsed?.name) custom.push({ ...parsed, builtin: false });
        } catch {}
      }
    } catch {}
  }
  return [
    ...BUILTIN_TEMPLATES.map((t) => ({ ...t, builtin: true })),
    ...custom,
  ];
}

export async function saveTemplate(stateRoot, template) {
  if (!stateRoot) throw Error('stateRoot is required');
  const id = String(template?.id || randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '-');
  const dir = path.join(stateRoot, 'templates');
  await fs.mkdir(dir, { recursive: true });
  const record = {
    id,
    name: String(template?.name || id).slice(0, 80),
    distribution: String(template?.distribution || 'paper'),
    minecraftVersion: String(template?.minecraftVersion || '1.21.4'),
    memoryMb: Number(template?.memoryMb) || 2048,
    properties: template?.properties && typeof template.properties === 'object' ? template.properties : {},
    createdAt: Date.now(),
  };
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify(record, null, 2), 'utf8');
  return record;
}

export async function inspectModpackArchive(archivePath) {
  if (!archivePath || !path.isAbsolute(archivePath)) throw Error('Enter an absolute modpack archive path');
  const st = await fs.lstat(archivePath);
  if (st.isSymbolicLink() || !st.isFile() || st.size > 512 * 1024 * 1024) {
    throw Error('Invalid modpack archive');
  }

  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (err, zipfile) => {
      if (err) return reject(err);
      let foundMeta = null;
      const entries = [];
      zipfile.on('error', reject);
      zipfile.on('end', () => {
        if (!foundMeta) return reject(Error('No modrinth.index.json or manifest.json found in modpack archive'));
        resolve({ ...foundMeta, entryCount: entries.length });
      });
      zipfile.on('entry', (entry) => {
        const name = entry.fileName.replace(/\\/g, '/');
        if (name.includes('..') || path.isAbsolute(name)) {
          zipfile.close();
          return reject(Error(`Unsafe archive entry: ${entry.fileName}`));
        }
        entries.push(name);
        if ((name === 'modrinth.index.json' || name === 'manifest.json') && entry.uncompressedSize <= 5 * 1024 * 1024) {
          zipfile.openReadStream(entry, (sErr, stream) => {
            if (sErr) return reject(sErr);
            const chunks = [];
            stream.on('data', (c) => chunks.push(c));
            stream.on('error', reject);
            stream.on('end', () => {
              try {
                const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                if (name === 'modrinth.index.json') {
                  foundMeta = {
                    format: 'mrpack',
                    name: json.name || path.basename(archivePath),
                    versionId: json.versionId || '1.0.0',
                    dependencies: json.dependencies || {},
                    fileCount: Array.isArray(json.files) ? json.files.length : 0,
                    files: Array.isArray(json.files) ? json.files : [],
                  };
                } else {
                  foundMeta = {
                    format: 'curseforge',
                    name: json.name || path.basename(archivePath),
                    versionId: json.version || '1.0.0',
                    minecraftVersion: json.minecraft?.version || '',
                    modLoaders: Array.isArray(json.minecraft?.modLoaders) ? json.minecraft.modLoaders : [],
                    fileCount: Array.isArray(json.files) ? json.files.length : 0,
                    files: Array.isArray(json.files) ? json.files : [],
                  };
                }
                zipfile.readEntry();
              } catch (parseErr) {
                zipfile.close();
                reject(parseErr);
              }
            });
          });
        } else {
          zipfile.readEntry();
        }
      });
      zipfile.readEntry();
    });
  });
}

function safeModpackRelativePath(rel) {
  const cleaned = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0') || path.isAbsolute(cleaned)) throw Error(`Unsafe modpack path: ${rel}`);
  const segs = cleaned.split('/').filter(Boolean);
  if (segs.some((s) => s === '.' || s === '..')) throw Error(`Path traversal in modpack: ${rel}`);
  return segs;
}

async function extractModpackOverrides(archivePath, targetDir) {
  const resolvedDest = path.resolve(targetDir);
  let extractedBytes = 0;
  const MAX_EXTRACT_BYTES = 512 * 1024 * 1024;
  let extractedCount = 0;

  await new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (err, zipfile) => {
      if (err) return reject(err);
      zipfile.on('error', reject);
      zipfile.on('end', resolve);
      zipfile.on('entry', (entry) => {
        const name = entry.fileName.replace(/\\/g, '/');
        if (name.includes('..') || path.isAbsolute(name)) {
          zipfile.close();
          return reject(Error(`Unsafe archive entry: ${entry.fileName}`));
        }
        let relAfterPrefix = null;
        if (name.startsWith('overrides/')) relAfterPrefix = name.slice('overrides/'.length);
        else if (name.startsWith('server-overrides/')) relAfterPrefix = name.slice('server-overrides/'.length);

        if (!relAfterPrefix || relAfterPrefix.endsWith('/')) {
          return zipfile.readEntry();
        }

        let segs;
        try {
          segs = safeModpackRelativePath(relAfterPrefix);
        } catch (pathErr) {
          zipfile.close();
          return reject(pathErr);
        }

        const outPath = path.resolve(resolvedDest, ...segs);
        if (!outPath.startsWith(resolvedDest + path.sep)) {
          zipfile.close();
          return reject(Error(`Path escapes target directory: ${entry.fileName}`));
        }

        extractedBytes += entry.uncompressedSize || 0;
        if (extractedBytes > MAX_EXTRACT_BYTES) {
          zipfile.close();
          return reject(Error('Modpack overrides exceed 512 MiB extraction limit'));
        }

        fs.mkdir(path.dirname(outPath), { recursive: true })
          .then(() => {
            zipfile.openReadStream(entry, (sErr, readStream) => {
              if (sErr) return reject(sErr);
              const ws = createWriteStream(outPath);
              readStream.on('error', reject);
              ws.on('error', reject);
              ws.on('finish', () => {
                extractedCount++;
                zipfile.readEntry();
              });
              readStream.pipe(ws);
            });
          })
          .catch(reject);
      });
      zipfile.readEntry();
    });
  });

  return extractedCount;
}

async function collectStagedFiles(rootDir) {
  const files = [];
  async function walk(relSegs) {
    const cur = path.join(rootDir, ...relSegs);
    const entries = await fs.readdir(cur, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) throw Error(`Refused symlink in staging tree: ${entry.name}`);
      const nextSegs = [...relSegs, entry.name];
      if (entry.isDirectory()) {
        await walk(nextSegs);
      } else if (entry.isFile()) {
        files.push(nextSegs);
      }
    }
  }
  await walk([]);
  return files;
}

export async function promoteStagedTree(
  stagingDir,
  targetDir,
  {
    promoteFileFn = async (src, dest) => {
      try {
        await fs.rename(src, dest);
      } catch (err) {
        if (err.code === 'EXDEV') {
          await fs.copyFile(src, dest);
          await fs.rm(src, { force: true });
        } else {
          throw err;
        }
      }
    },
  } = {}
) {
  const realTarget = await fs.realpath(targetDir);
  const stagedFiles = await collectStagedFiles(stagingDir);
  if (stagedFiles.length === 0) return { promotedCount: 0 };

  const rollbackDir = path.join(realTarget, `.vh-modpack-rollback-${randomUUID()}`);
  await fs.mkdir(rollbackDir, { recursive: true });

  const applied = []; // { destPath, backupPath, existed }
  try {
    for (const segs of stagedFiles) {
      let walk = realTarget;
      for (let i = 0; i < segs.length - 1; i++) {
        walk = path.join(walk, segs[i]);
        const dirSt = await fs.lstat(walk).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
        if (dirSt && (dirSt.isSymbolicLink() || !dirSt.isDirectory())) {
          throw Error(`Unsafe non-directory in destination path: ${segs.slice(0, i + 1).join('/')}`);
        }
      }

      const destPath = path.resolve(realTarget, ...segs);
      const prefix = realTarget.endsWith(path.sep) ? realTarget : realTarget + path.sep;
      if (!destPath.startsWith(prefix)) throw Error(`Path escapes target directory: ${segs.join('/')}`);

      await fs.mkdir(path.dirname(destPath), { recursive: true });
      const existingStat = await fs.lstat(destPath).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
      let backupPath = null;
      let existed = false;
      if (existingStat) {
        if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
          throw Error(`Refused to overwrite non-regular file: ${segs.join('/')}`);
        }
        existed = true;
        backupPath = path.join(rollbackDir, ...segs);
        await fs.mkdir(path.dirname(backupPath), { recursive: true });
        await fs.rename(destPath, backupPath);
      }

      applied.push({ destPath, backupPath, existed, rel: segs.join('/') });
      const srcPath = path.join(stagingDir, ...segs);
      await promoteFileFn(srcPath, destPath);
    }

    await fs.rm(rollbackDir, { recursive: true, force: true });
    return { promotedCount: applied.length };
  } catch (err) {
    const rollbackErrors = [];
    for (const item of [...applied].reverse()) {
      try {
        await fs.rm(item.destPath, { force: true });
        if (item.existed && item.backupPath) {
          await fs.rename(item.backupPath, item.destPath);
        }
      } catch (rbErr) {
        rollbackErrors.push({ path: item.rel, error: rbErr.message });
      }
    }

    if (rollbackErrors.length > 0) {
      const recoveryRecordPath = path.join(realTarget, `.vh-modpack-recovery-${randomUUID()}.json`);
      await fs
        .writeFile(
          recoveryRecordPath,
          JSON.stringify({ failedAt: Date.now(), error: err.message, rollbackDir, stagingDir, rollbackErrors }, null, 2),
          'utf8'
        )
        .catch(() => {});
      const wrapped = Error(
        `Modpack promotion failed (${err.message}) and rollback partially failed. Recovery files preserved at ${rollbackDir} (record: ${recoveryRecordPath})`
      );
      wrapped.cause = err;
      wrapped.rolledBack = false;
      wrapped.recoveryDir = rollbackDir;
      wrapped.recoveryRecordPath = recoveryRecordPath;
      throw wrapped;
    }

    await fs.rm(rollbackDir, { recursive: true, force: true }).catch(() => {});
    const wrapped = Error(`Modpack promotion failed and was rolled back: ${err.message}`);
    wrapped.cause = err;
    wrapped.rolledBack = true;
    throw wrapped;
  }
}

export async function installModpack(
  archivePath,
  targetDir,
  { curseforgeApiKey = '', installLoader = true, serverRunning = false, fetcher = fetch, signal, onProgress = () => {}, promoteFileFn } = {}
) {
  if (serverRunning) throw Error('Stop the managed server before installing a modpack');
  if (!targetDir || !path.isAbsolute(targetDir)) throw Error('Enter an absolute target folder');
  const meta = await inspectModpackArchive(archivePath);
  await fs.mkdir(targetDir, { recursive: true });

  return withServerOperationLock(targetDir, 'modpack-install', async () => {
    const stagingDir = path.join(targetDir, `.vh-modpack-staging-${randomUUID()}`);
    await fs.mkdir(stagingDir, { recursive: true });

    const installedFiles = [];
    const skippedClientOnly = [];
    const manualDownloads = [];
    let promotionReached = false;

    try {
      onProgress({ phase: 'overrides', message: 'Staging modpack overrides...' });
      const overridesExtracted = await extractModpackOverrides(archivePath, stagingDir);

      if (meta.format === 'mrpack') {
        const deps = meta.dependencies || {};
        const mcVer = deps.minecraft || '';
        const loader = deps['fabric-loader']
          ? 'fabric'
          : deps['quilt-loader']
          ? 'quilt'
          : deps.neoforge
          ? 'neoforge'
          : deps.forge
          ? 'forge'
          : '';

        if (installLoader && loader && mcVer) {
          onProgress({ phase: 'loader', message: `Installing ${loader} ${mcVer}...` });
          await createServerInstance({ targetDir: stagingDir, name: meta.name, distribution: loader, minecraftVersion: mcVer, fetcher, signal });
        }

        const total = meta.files.length;
        for (let i = 0; i < total; i++) {
          if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
          const f = meta.files[i];
          if (f.env?.server === 'unsupported') {
            skippedClientOnly.push(f.path);
            continue;
          }
          const segs = safeModpackRelativePath(f.path);
          const stagedPath = path.resolve(stagingDir, ...segs);
          const dlUrl = Array.isArray(f.downloads)
            ? f.downloads.find((u) => {
                try {
                  const p = new URL(u);
                  return p.protocol === 'https:' && ALLOWED_DOWNLOAD_HOSTS.has(p.hostname.toLowerCase());
                } catch {
                  return false;
                }
              })
            : null;

          if (!dlUrl) {
            manualDownloads.push({ path: f.path, reason: 'No trusted HTTPS download URL in modpack index' });
            continue;
          }

          onProgress({ phase: 'downloading', current: i + 1, total, message: `Downloading ${path.basename(f.path)}...` });
          const res = await fetcher(dlUrl, { headers: { 'User-Agent': 'VoxelHelm/1.0.2' }, redirect: 'error', signal });
          if (!res.ok) throw Error(`Failed to download modpack file ${f.path}: HTTP ${res.status}`);
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 256 * 1024 * 1024) throw Error(`Modpack file ${f.path} exceeds 256 MiB limit`);

          if (f.hashes?.sha512) {
            const actual = createHash('sha512').update(buf).digest('hex');
            if (actual !== f.hashes.sha512.toLowerCase()) throw Error(`SHA-512 mismatch for ${f.path}`);
          } else if (f.hashes?.sha1) {
            const actual = createHash('sha1').update(buf).digest('hex');
            if (actual !== f.hashes.sha1.toLowerCase()) throw Error(`SHA-1 mismatch for ${f.path}`);
          }

          await fs.mkdir(path.dirname(stagedPath), { recursive: true });
          await fs.writeFile(stagedPath, buf, { flush: true });
          installedFiles.push(f.path);
        }
      } else if (meta.format === 'curseforge') {
        const mcVer = meta.minecraftVersion || '';
        const primaryLoader = Array.isArray(meta.modLoaders) ? (meta.modLoaders.find((l) => l.primary) || meta.modLoaders[0])?.id || '' : '';
        const cfLoader = /^forge-/i.test(primaryLoader)
          ? 'forge'
          : /^neoforge-/i.test(primaryLoader)
          ? 'neoforge'
          : /^fabric-/i.test(primaryLoader)
          ? 'fabric'
          : /^quilt-/i.test(primaryLoader)
          ? 'quilt'
          : '';

        if (installLoader && cfLoader && mcVer) {
          onProgress({ phase: 'loader', message: `Installing ${cfLoader} ${mcVer}...` });
          await createServerInstance({ targetDir: stagingDir, name: meta.name, distribution: cfLoader, minecraftVersion: mcVer, fetcher, signal });
        }

        if (!curseforgeApiKey) {
          manualDownloads.push({
            path: 'manifest.json',
            reason: 'CurseForge API key is required to download CurseForge modpack files automatically.',
          });
        } else {
          const total = meta.files.length;
          for (let i = 0; i < total; i++) {
            if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
            const entry = meta.files[i];
            const fileRes = await fetcher(`https://api.curseforge.com/v1/mods/${entry.projectID}/files/${entry.fileID}`, {
              headers: { 'User-Agent': 'VoxelHelm/1.0.2', 'x-api-key': curseforgeApiKey, Accept: 'application/json' },
              redirect: 'error',
              signal,
            });
            if (!fileRes.ok) {
              manualDownloads.push({ projectId: entry.projectID, fileId: entry.fileID, reason: `CurseForge HTTP ${fileRes.status}` });
              continue;
            }
            const fileMeta = (await fileRes.json())?.data;
            if (!fileMeta?.downloadUrl) {
              manualDownloads.push({
                projectId: entry.projectID,
                fileId: entry.fileID,
                url: `https://www.curseforge.com/minecraft/mc-mods/${entry.projectID}/files/${entry.fileID}`,
                reason: 'Author disabled third-party distribution; download manually.',
              });
              continue;
            }
            const parsed = new URL(fileMeta.downloadUrl);
            if (parsed.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) {
              throw Error(`Refused untrusted CurseForge CDN host: ${parsed.hostname}`);
            }
            onProgress({ phase: 'downloading', current: i + 1, total, message: `Downloading ${fileMeta.fileName}...` });
            const dlRes = await fetcher(fileMeta.downloadUrl, { headers: { 'User-Agent': 'VoxelHelm/1.0.2' }, redirect: 'error', signal });
            if (!dlRes.ok) throw Error(`Download failed for ${fileMeta.fileName}: HTTP ${dlRes.status}`);
            const buf = Buffer.from(await dlRes.arrayBuffer());
            const sha1 = Array.isArray(fileMeta.hashes) ? fileMeta.hashes.find((h) => h.algo === 1)?.value : null;
            if (sha1) {
              const actual = createHash('sha1').update(buf).digest('hex');
              if (actual !== sha1.toLowerCase()) throw Error(`SHA-1 mismatch for ${fileMeta.fileName}`);
            }
            const modsDir = path.join(stagingDir, 'mods');
            await fs.mkdir(modsDir, { recursive: true });
            const safeFile = path.basename(fileMeta.fileName);
            await fs.writeFile(path.join(modsDir, safeFile), buf, { flush: true });
            installedFiles.push(`mods/${safeFile}`);
          }
        }
      }

      promotionReached = true;
      await promoteStagedTree(stagingDir, targetDir, { promoteFileFn });
      await fs.rm(stagingDir, { recursive: true, force: true });

      return {
        format: meta.format,
        name: meta.name,
        overridesExtracted,
        installedFiles,
        skippedClientOnly,
        manualDownloads,
      };
    } catch (err) {
      if (!promotionReached || err.rolledBack !== false) {
        await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      }
      throw err;
    }
  });
}

export async function migrateServerVersion(
  serverDir,
  { distribution, targetMinecraftVersion, createBackup = false, backupDestination = null, serverRunning = false, fetcher = fetch, signal } = {}
) {
  if (serverRunning) throw Error('Stop the managed server before migrating server version');
  if (!serverDir || !path.isAbsolute(serverDir)) throw Error('Select a server folder first');
  return withServerOperationLock(serverDir, 'server-migrate', async () => {
    let backupResult = null;
    if (createBackup) {
      if (!backupDestination) throw Error('Backup destination is required for pre-migration backup');
      backupResult = await backup(serverDir, backupDestination);
      const verified = await verifyBackup(backupDestination);
      if (!verified?.verified) throw Error('Pre-migration backup verification failed; migration aborted');
    }
    const created = await createServerInstance({
      targetDir: serverDir,
      distribution,
      minecraftVersion: targetMinecraftVersion,
      eulaAccepted: false,
      fetcher,
      signal,
    });
    return { migrated: true, backup: backupResult, server: created };
  });
}
