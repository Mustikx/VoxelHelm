import { createHash, randomUUID } from 'node:crypto';
import { promises as fs, createWriteStream } from 'node:fs';
import path from 'node:path';
import yauzl from 'yauzl';
import { inspectServer } from './inspect.js';
import { recommendedJavaForMinecraft } from './java-manager.js';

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
  'api.papermc.io',
  'api.purpurmc.org',
  'meta.fabricmc.net',
  'meta.quiltmc.org',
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
    headers: { 'User-Agent': 'VoxelHelm/2.0.0' },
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
    const projMeta = await fetchJson(`https://api.papermc.io/v2/projects/${project}`, fetcher, signal);
    const versions = Array.isArray(projMeta.versions) ? projMeta.versions : [];
    const targetVer = mcVersion && versions.includes(mcVersion) ? mcVersion : versions[versions.length - 1];
    if (!targetVer) throw Error(`No versions available for ${project}`);
    const buildsMeta = await fetchJson(`https://api.papermc.io/v2/projects/${project}/versions/${encodeURIComponent(targetVer)}/builds`, fetcher, signal);
    const builds = Array.isArray(buildsMeta.builds) ? buildsMeta.builds : [];
    const latest = builds[builds.length - 1];
    const dl = latest?.downloads?.application;
    if (!dl?.name) throw Error(`No build available for ${project} ${targetVer}`);
    return {
      distribution: dist,
      minecraftVersion: targetVer,
      build: latest.build,
      jarName: `${project}-${targetVer}-${latest.build}.jar`,
      url: `https://api.papermc.io/v2/projects/${project}/versions/${encodeURIComponent(targetVer)}/builds/${latest.build}/downloads/${encodeURIComponent(dl.name)}`,
      sha256: dl.sha256 || null,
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

  // Distributions requiring official manual/installer flow (Spigot BuildTools, Forge/NeoForge/Quilt installer, Bedrock)
  return {
    distribution: dist,
    minecraftVersion: mcVersion || 'latest',
    manualRequired: true,
    guideUrl:
      dist === 'spigot'
        ? 'https://www.spigotmc.org/wiki/buildtools/'
        : dist === 'bedrock'
        ? 'https://www.minecraft.net/en-us/download/server/bedrock'
        : dist === 'forge'
        ? 'https://files.minecraftforge.net/'
        : dist === 'neoforge'
        ? 'https://neoforged.net/'
        : 'https://quiltmc.org/en/install/server/',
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
      headers: { 'User-Agent': 'VoxelHelm/2.0.0' },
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
    downloadedJar = resolved.jarName;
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
