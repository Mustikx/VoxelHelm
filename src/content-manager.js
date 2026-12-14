import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { crc32 as zlibCrc32, deflateRawSync } from 'node:zlib';
import { inspectServer } from './inspect.js';
import { readPropertyFile, findSimpleProperty, backup, verifyBackup } from './core.js';
import { versionByHash } from './modrinth.js';
import {
  ALLOWED_DOWNLOAD_HOSTS,
  getModrinthProjectDetails,
  getModrinthProjectVersions,
  getCurseForgeProjectDetails,
  getCurseForgeProjectFiles,
  isClientOnlyModrinth,
  selectBestCompatibleVersion,
} from './content-providers.js';
import { withServerOperationLock } from './operation-lock.js';

const MANIFEST_FILENAME = '.voxelhelm-content.json';
const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024; // 256 MiB per file
const MAX_BATCH_BYTES = 1024 * 1024 * 1024; // 1 GiB per batch
const MAX_DEP_DEPTH = 4;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function assertSafeFilename(name) {
  if (
    typeof name !== 'string' ||
    !name ||
    name.length > 255 ||
    name.includes('/') ||
    name.includes('\\') ||
    /^[A-Za-z]:/.test(name) ||
    /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) ||
    name === '.' ||
    name === '..' ||
    /[. ]$/.test(name) ||
    WINDOWS_RESERVED.test(name) ||
    path.basename(name) !== name
  ) {
    throw Error(`Unsafe content filename: ${String(name)}`);
  }
  return name;
}

export async function assertSafeServerSubdir(serverDir, subSegments) {
  const realRoot = await fs.realpath(serverDir);
  const rootStat = await fs.lstat(serverDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw Error('Server root must be a regular directory');
  }
  let walk = realRoot;
  for (const seg of subSegments) {
    assertSafeFilename(seg);
    walk = path.join(walk, seg);
    try {
      const st = await fs.lstat(walk);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw Error(`Unsafe non-directory or symlink in content path: ${seg}`);
      }
    } catch (err) {
      if (err.code === 'ENOENT') break;
      throw err;
    }
  }
  const resolved = path.resolve(realRoot, ...subSegments);
  const prefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  if (!resolved.startsWith(prefix)) {
    throw Error('Content destination escapes server directory');
  }
  return resolved;
}

export function resolveContentDirectory(serverDir, contentType, levelName = 'world') {
  const safeLevel =
    typeof levelName === 'string' &&
    /^[A-Za-z0-9._ -]{1,64}$/.test(levelName) &&
    !WINDOWS_RESERVED.test(levelName) &&
    levelName !== '.' &&
    levelName !== '..'
      ? levelName.trim()
      : 'world';

  switch (contentType) {
    case 'mod':
      return path.join(serverDir, 'mods');
    case 'plugin':
      return path.join(serverDir, 'plugins');
    case 'datapack':
      return path.join(serverDir, safeLevel, 'datapacks');
    case 'resourcepack':
      return path.join(serverDir, 'resourcepacks');
    case 'world':
      return path.join(serverDir, 'saves');
    case 'modpack':
      return path.join(serverDir, 'modpacks');
    default:
      throw Error(`Unsupported content type: ${contentType}`);
  }
}

export function contentSubSegments(contentType, levelName = 'world') {
  const safeLevel =
    typeof levelName === 'string' &&
    /^[A-Za-z0-9._ -]{1,64}$/.test(levelName) &&
    !WINDOWS_RESERVED.test(levelName) &&
    levelName !== '.' &&
    levelName !== '..'
      ? levelName.trim()
      : 'world';

  switch (contentType) {
    case 'mod':
      return ['mods'];
    case 'plugin':
      return ['plugins'];
    case 'datapack':
      return [safeLevel, 'datapacks'];
    case 'resourcepack':
      return ['resourcepacks'];
    case 'world':
      return ['saves'];
    case 'modpack':
      return ['modpacks'];
    default:
      throw Error(`Unsupported content type: ${contentType}`);
  }
}

export async function detectServerContext(serverDir) {
  const inspected = await inspectServer(serverDir);
  let levelName = 'world';
  try {
    const { contents } = await readPropertyFile(path.join(serverDir, 'server.properties'));
    const prop = findSimpleProperty(contents.toString('utf8'), 'level-name');
    if (prop?.value?.trim()) levelName = prop.value.trim();
  } catch {
    // server.properties may not exist yet
  }

  const mcEvidence = inspected.environment?.evidence?.find((e) => e.field === 'minecraft' && e.value);
  const loaderEvidence = inspected.environment?.evidence?.find((e) => e.field === 'loader' && e.value);

  const normalizedType = String(inspected.type || '').toLowerCase();
  let loader = '';
  if (['fabric', 'quilt', 'forge', 'neoforge', 'paper', 'purpur', 'folia', 'spigot', 'bukkit', 'velocity', 'bungeecord'].includes(normalizedType)) {
    loader = normalizedType;
  } else if (loaderEvidence?.value) {
    const m = /^([A-Za-z]+)/.exec(loaderEvidence.value);
    if (m) loader = m[1].toLowerCase();
  }

  let minecraftVersion = '';
  if (mcEvidence?.value) {
    const m = /(\d+\.\d+(?:\.\d+)?)/.exec(mcEvidence.value);
    if (m) minecraftVersion = m[1];
  }

  const installedIds = new Set();
  const installedFiles = new Set();
  for (const item of inspected.items || []) {
    if (item.file) installedFiles.add(item.file.toLowerCase());
    if (item.meta?.id) installedIds.add(item.meta.id.toLowerCase());
    if (Array.isArray(item.meta?.provides)) {
      for (const p of item.meta.provides) installedIds.add(String(p).toLowerCase());
    }
  }

  return {
    serverDir,
    serverType: inspected.type,
    loader,
    minecraftVersion,
    levelName,
    installedIds: [...installedIds],
    installedFiles: [...installedFiles],
    serverSide: true,
    compatibilityCertain: Boolean(loader && minecraftVersion),
  };
}

export function contextFingerprint(context) {
  return createHash('sha256')
    .update(JSON.stringify({
      serverDir: path.resolve(context.serverDir),
      loader: context.loader,
      minecraftVersion: context.minecraftVersion,
      levelName: context.levelName,
    }))
    .digest('hex');
}

export async function readContentManifest(serverDir) {
  const manifestPath = path.join(serverDir, MANIFEST_FILENAME);
  try {
    const st = await fs.lstat(manifestPath);
    if (st.isSymbolicLink() || !st.isFile()) return { version: 1, items: [] };
    const parsed = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    if (!parsed || !Array.isArray(parsed.items)) return { version: 1, items: [] };
    return parsed;
  } catch (err) {
    if (err.code === 'ENOENT') return { version: 1, items: [] };
    throw err;
  }
}

export async function writeContentManifest(serverDir, manifest) {
  const manifestPath = path.join(serverDir, MANIFEST_FILENAME);
  const tempPath = path.join(serverDir, `${MANIFEST_FILENAME}.${randomUUID()}.tmp`);
  await fs.writeFile(tempPath, JSON.stringify(manifest, null, 2), { encoding: 'utf8', flush: true });
  await fs.rename(tempPath, manifestPath);
}

function isVersionCompatible(version, { loader = '', minecraftVersion = '', contentType = 'mod' } = {}) {
  const needsLoader = contentType === 'mod' || contentType === 'plugin';
  const loaderLower = String(loader || '').toLowerCase();
  const loaderOk =
    !needsLoader ||
    !loaderLower ||
    (Array.isArray(version.loaders) && version.loaders.some((l) => String(l).toLowerCase() === loaderLower));
  const mcOk =
    !minecraftVersion ||
    (Array.isArray(version.gameVersions) && version.gameVersions.includes(minecraftVersion));
  return loaderOk && mcOk;
}

export async function resolveContentPlan(
  {
    serverDir,
    requests = [],
    curseforgeApiKey = '',
    fetcher = fetch,
    signal,
  } = {}
) {
  if (!serverDir) throw Error('Select a server folder first');
  if (!Array.isArray(requests) || requests.length === 0) throw Error('No content items selected');

  const context = await detectServerContext(serverDir);
  const manifest = await readContentManifest(serverDir);
  const installedByProject = new Map(manifest.items.map((i) => [`${i.provider}:${i.projectId}`, i]));
  const installedFilesSet = new Set(context.installedFiles);

  const actions = [];
  const warnings = [];
  const conflicts = [];
  const manualDownloads = [];
  const plannedByProject = new Map(); // provider:projectId -> { versionId, versionNumber, title, dependencies }
  const visited = new Set();

  if (!context.compatibilityCertain) {
    warnings.push({
      kind: 'compatibility-uncertain',
      message: 'Server loader or Minecraft version could not be fully verified; compatibility is uncertain.',
    });
  }

  async function resolveItem(req, depth = 0, isDependency = false, parentTitle = null) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (depth > MAX_DEP_DEPTH) {
      conflicts.push({
        kind: 'max-depth',
        projectId: req.projectId,
        message: 'Dependency resolution depth limit reached; cannot safely resolve full dependency tree.',
      });
      return;
    }

    const key = `${req.provider}:${req.projectId}`;
    const alreadyPlanned = plannedByProject.get(key);
    if (alreadyPlanned) {
      if (req.versionId && alreadyPlanned.versionId !== req.versionId) {
        conflicts.push({
          kind: 'contradictory-dependency',
          projectId: req.projectId,
          title: alreadyPlanned.title,
          message: `Contradictory version requirements for ${alreadyPlanned.title}: ${alreadyPlanned.versionId} vs ${req.versionId}.`,
        });
      }
      return;
    }

    if (visited.has(key)) return;
    visited.add(key);

    const existing = installedByProject.get(key);
    if (existing?.pinned) {
      if (req.versionId && req.versionId !== existing.versionId) {
        conflicts.push({
          kind: 'pinned-conflict',
          projectId: req.projectId,
          title: existing.title || req.projectId,
          message: `${existing.title || req.projectId} is pinned at ${existing.versionNumber} and conflicts with requested version ${req.versionId}.`,
        });
        return;
      }
      if (isDependency) return;
      if (!req.force) {
        warnings.push({
          kind: 'pinned-skipped',
          projectId: req.projectId,
          title: existing.title,
          message: `${existing.title} is pinned to ${existing.versionNumber} and was skipped.`,
        });
        return;
      }
    }

    let details;
    let versions;
    const cType = req.contentType || 'mod';
    const filterLoader = cType === 'mod' || cType === 'plugin' ? context.loader : '';

    if (req.provider === 'modrinth') {
      details = await getModrinthProjectDetails(req.projectId, { fetcher, signal });
      if (isClientOnlyModrinth(details) && (cType === 'mod' || cType === 'modpack')) {
        const msg = `${details.title} is client-only and cannot be installed on a dedicated server.`;
        if (isDependency) {
          conflicts.push({ kind: 'unresolved-dependency', projectId: req.projectId, title: details.title, message: msg });
        } else {
          warnings.push({ kind: 'client-only-excluded', projectId: req.projectId, title: details.title, message: msg });
        }
        return;
      }
      // Fetch all versions when explicit versionId requested so we can validate compatibility strictly instead of substituting
      versions = await getModrinthProjectVersions(
        req.projectId,
        req.versionId ? {} : { loader: filterLoader, minecraftVersion: context.minecraftVersion },
        { fetcher, signal }
      );
    } else if (req.provider === 'curseforge') {
      details = await getCurseForgeProjectDetails(req.projectId, { apiKey: curseforgeApiKey, fetcher, signal });
      versions = await getCurseForgeProjectFiles(
        req.projectId,
        req.versionId ? { apiKey: curseforgeApiKey } : { loader: cType === 'mod' ? context.loader : '', minecraftVersion: context.minecraftVersion, apiKey: curseforgeApiKey },
        { fetcher, signal }
      );
    } else {
      throw Error(`Unsupported provider: ${req.provider}`);
    }

    let chosen = null;
    if (req.versionId) {
      chosen = versions.find((v) => v.versionId === req.versionId) || null;
      if (!chosen) {
        conflicts.push({
          kind: 'requested-version-missing',
          projectId: req.projectId,
          title: details.title,
          message: `Requested version ${req.versionId} for ${details.title} was not found.`,
        });
        return;
      }
      if (!isVersionCompatible(chosen, { loader: filterLoader, minecraftVersion: context.minecraftVersion, contentType: cType })) {
        conflicts.push({
          kind: 'incompatible-requested-version',
          projectId: req.projectId,
          title: details.title,
          message: `Requested version ${chosen.versionNumber} of ${details.title} is incompatible with ${context.loader || 'server'} ${context.minecraftVersion || ''}.`,
        });
        return;
      }
    } else {
      chosen = selectBestCompatibleVersion(versions, {
        loader: filterLoader,
        minecraftVersion: context.minecraftVersion,
      });
    }

    if (!chosen) {
      const msg = `No compatible release found for ${details.title} (${context.loader || 'any'} / ${context.minecraftVersion || 'any'}).`;
      if (isDependency) {
        conflicts.push({ kind: 'unresolved-dependency', projectId: req.projectId, title: details.title, message: msg });
      } else {
        warnings.push({ kind: 'no-compatible-version', projectId: req.projectId, title: details.title, message: msg });
      }
      return;
    }

    if (chosen.manualDownloadOnly || !chosen.file?.url) {
      manualDownloads.push({
        provider: req.provider,
        projectId: req.projectId,
        title: details.title,
        versionNumber: chosen.versionNumber,
        url: chosen.manualDownloadUrl || details.websiteUrl,
        reason: 'Author disabled third-party distribution; download manually from the official page.',
      });
      if (isDependency) {
        conflicts.push({
          kind: 'manual-dependency',
          projectId: req.projectId,
          title: details.title,
          message: `Required dependency ${details.title} requires manual download.`,
        });
      }
      return;
    }

    const safeName = assertSafeFilename(chosen.file.filename);
    const subSegs = contentSubSegments(cType, context.levelName);
    const targetDir = await assertSafeServerSubdir(serverDir, subSegs);
    const targetPath = path.join(targetDir, safeName);

    if (!existing && installedFilesSet.has(safeName.toLowerCase())) {
      conflicts.push({
        kind: 'duplicate-file',
        projectId: req.projectId,
        title: details.title,
        filename: safeName,
        message: `${safeName} already exists in the server folder (manually installed or untracked).`,
      });
    }

    // Check incompatible dependencies against installed AND planned items
    for (const dep of chosen.dependencies || []) {
      if (dep.type === 'incompatible' && dep.projectId) {
        const depKey = `${req.provider}:${dep.projectId}`;
        const incompatibleInstalled = installedByProject.get(depKey);
        const incompatiblePlanned = plannedByProject.get(depKey);
        if (incompatibleInstalled || incompatiblePlanned) {
          const otherTitle = incompatibleInstalled?.title || incompatiblePlanned?.title || dep.projectId;
          conflicts.push({
            kind: 'incompatible-dependency',
            projectId: req.projectId,
            title: details.title,
            conflictWith: otherTitle,
            message: `${details.title} is incompatible with ${otherTitle}.`,
          });
        }
      }
    }

    plannedByProject.set(key, {
      versionId: chosen.versionId,
      versionNumber: chosen.versionNumber,
      title: details.title,
      dependencies: chosen.dependencies || [],
    });

    actions.push({
      action: existing ? (existing.versionId === chosen.versionId ? 'reinstall' : 'update') : 'install',
      isDependency,
      requiredBy: parentTitle,
      provider: req.provider,
      projectId: req.projectId,
      slug: details.slug,
      title: details.title,
      iconUrl: details.iconUrl,
      contentType: cType,
      versionId: chosen.versionId,
      versionNumber: chosen.versionNumber,
      filename: safeName,
      previousFilename: existing?.filename || null,
      targetDir,
      targetPath,
      url: chosen.file.url,
      size: chosen.file.size,
      hashes: chosen.file.hashes || {},
    });

    for (const dep of chosen.dependencies || []) {
      if (dep.type === 'required' && dep.projectId) {
        await resolveItem(
          {
            provider: req.provider,
            projectId: dep.projectId,
            contentType: cType,
            versionId: dep.versionId || undefined,
          },
          depth + 1,
          true,
          details.title
        );
      }
    }
  }

  for (const req of requests) {
    await resolveItem(req, 0, false, null);
  }

  return {
    planId: randomUUID(),
    context,
    contextHash: contextFingerprint(context),
    compatibilityStatus: context.compatibilityCertain ? 'verified' : 'uncertain',
    actions,
    warnings,
    conflicts,
    manualDownloads,
  };
}

function validateDownloadUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw Error(`Refused non-HTTPS download URL: ${parsed.protocol}`);
  }
  if (!ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw Error(`Refused untrusted download host: ${parsed.hostname}`);
  }
  return parsed;
}

async function downloadAndVerify(url, destPath, expectedHashes = {}, { fetcher = fetch, signal } = {}) {
  validateDownloadUrl(url);
  const response = await fetcher(url, {
    headers: { 'User-Agent': 'VoxelHelm/1.1.0' },
    redirect: 'error',
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw Error(`Download failed with HTTP ${response.status}`);
  }

  const chunks = [];
  let total = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      if (signal?.aborted) {
        await response.body.cancel?.().catch(() => {});
        throw new DOMException('Cancelled', 'AbortError');
      }
      total += chunk.length;
      if (total > MAX_DOWNLOAD_BYTES) {
        await response.body.cancel?.().catch(() => {});
        throw Error('Downloaded file exceeds 256 MiB safety limit');
      }
      chunks.push(chunk);
    }
  } else {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > MAX_DOWNLOAD_BYTES) throw Error('Downloaded file exceeds 256 MiB safety limit');
    chunks.push(buf);
  }

  const buffer = Buffer.concat(chunks);
  if (expectedHashes.sha512) {
    const actual = createHash('sha512').update(buffer).digest('hex');
    if (actual !== expectedHashes.sha512.toLowerCase()) {
      throw Error(`SHA-512 hash mismatch for ${path.basename(destPath)}`);
    }
  } else if (expectedHashes.sha1) {
    const actual = createHash('sha1').update(buffer).digest('hex');
    if (actual !== expectedHashes.sha1.toLowerCase()) {
      throw Error(`SHA-1 hash mismatch for ${path.basename(destPath)}`);
    }
  } else if (expectedHashes.md5) {
    const actual = createHash('md5').update(buffer).digest('hex');
    if (actual !== expectedHashes.md5.toLowerCase()) {
      throw Error(`MD5 hash mismatch for ${path.basename(destPath)}`);
    }
  }

  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.writeFile(destPath, buffer, { flush: true });
  return { bytes: buffer.length };
}

export async function executeContentPlan(
  {
    serverDir,
    plan,
    createBackup = false,
    backupDestination = null,
    stateRoot = null,
    serverRunning = false,
    isServerRunning = null,
    isAuthorized = null,
    fetcher = fetch,
    signal,
    onProgress = () => {},
  } = {}
) {
  if (serverRunning || isServerRunning?.()) {
    throw Error('Stop the managed server before installing or updating content');
  }
  if (isAuthorized && !isAuthorized()) {
    throw Error('Session authorization is invalid; installation refused');
  }
  if (!serverDir || !plan || !Array.isArray(plan.actions)) {
    throw Error('Invalid content execution plan');
  }
  if (Array.isArray(plan.conflicts) && plan.conflicts.length > 0) {
    throw Error(`Refused to execute plan with unresolved conflicts: ${plan.conflicts.map((c) => c.message).join('; ')}`);
  }
  if (plan.actions.length === 0) {
    return { installed: [], backup: null, rolledBack: false };
  }

  return withServerOperationLock(serverDir, 'content-install', async () => {
    // Revalidate server context hasn't drifted since planning
    if (plan.contextHash) {
      const currentContext = await detectServerContext(serverDir);
      if (contextFingerprint(currentContext) !== plan.contextHash) {
        throw Error('Server configuration changed since plan was generated; re-plan required');
      }
    }

    let backupResult = null;
    if (createBackup) {
      let dest = backupDestination;
      if (!dest) {
        const baseRoot = stateRoot ? path.join(stateRoot, 'content-backups') : path.join(path.dirname(serverDir), '.voxelhelm-content-backups');
        await fs.mkdir(baseRoot, { recursive: true });
        dest = path.join(baseRoot, `${path.basename(serverDir)}-${Date.now()}-${randomUUID().slice(0, 8)}`);
      }
      const resolvedServer = path.resolve(serverDir);
      const resolvedDest = path.resolve(dest);
      if (resolvedDest === resolvedServer || resolvedDest.startsWith(resolvedServer + path.sep)) {
        throw Error('Backup destination cannot be inside the server directory');
      }
      onProgress({ phase: 'backup', current: 0, total: plan.actions.length, message: 'Creating and verifying pre-install backup...' });
      backupResult = await backup(serverDir, dest);
      const verified = await verifyBackup(dest);
      if (!verified?.verified) {
        throw Error('Pre-install backup verification failed; installation aborted');
      }
    }

    const stagingDir = path.join(serverDir, `.voxelhelm-staging-${randomUUID()}`);
    await fs.mkdir(stagingDir, { recursive: true });

    const stagedItems = [];
    const applied = [];
    const backupsForRollback = [];
    const manifest = await readContentManifest(serverDir);

    try {
      // Phase 1: Stage & hash-verify ALL downloads before touching production directories
      const total = plan.actions.length;
      let totalDownloadedBytes = 0;
      for (let i = 0; i < total; i++) {
        if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
        const item = plan.actions[i];
        const safeFile = assertSafeFilename(item.filename);
        const subSegs = contentSubSegments(item.contentType || 'mod', plan.context?.levelName || 'world');
        const verifiedTargetDir = await assertSafeServerSubdir(serverDir, subSegs);
        const verifiedTargetPath = path.join(verifiedTargetDir, safeFile);

        onProgress({
          phase: 'downloading',
          current: i + 1,
          total,
          item: item.title,
          message: `Staging ${item.title} (${item.versionNumber})...`,
        });

        const stagedFile = path.join(stagingDir, `${i}-${safeFile}`);
        const { bytes } = await downloadAndVerify(item.url, stagedFile, item.hashes, { fetcher, signal });
        totalDownloadedBytes += bytes;
        if (totalDownloadedBytes > MAX_BATCH_BYTES) {
          throw Error('Batch download exceeds 1 GiB safety limit');
        }
        stagedItems.push({ ...item, safeFile, subSegs, stagedFile, verifiedTargetDir, verifiedTargetPath });
      }

      // Immediate Pre-Promotion Revalidation (state, authorization, context, and paths)
      if (isServerRunning?.()) {
        throw Error('Managed server started during staging; promotion aborted');
      }
      if (isAuthorized && !isAuthorized()) {
        throw Error('Session authorization changed during staging; promotion aborted');
      }
      if (plan.contextHash) {
        const prePromoteContext = await detectServerContext(serverDir);
        if (contextFingerprint(prePromoteContext) !== plan.contextHash) {
          throw Error('Server configuration changed during staging; promotion aborted');
        }
      }
      for (const item of stagedItems) {
        const revalidatedDir = await assertSafeServerSubdir(serverDir, item.subSegs);
        item.verifiedTargetDir = revalidatedDir;
        item.verifiedTargetPath = path.join(revalidatedDir, item.safeFile);
      }

      // Phase 2: Atomic promotion into production
      for (let i = 0; i < stagedItems.length; i++) {
        if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
        const item = stagedItems[i];
        await fs.mkdir(item.verifiedTargetDir, { recursive: true });

        if (item.previousFilename && item.previousFilename !== item.safeFile) {
          const prevSafe = assertSafeFilename(item.previousFilename);
          const oldPath = path.join(item.verifiedTargetDir, prevSafe);
          const oldStat = await fs.lstat(oldPath).catch(() => null);
          if (oldStat && oldStat.isFile() && !oldStat.isSymbolicLink()) {
            const rollbackPath = path.join(stagingDir, `rollback-prev-${i}-${prevSafe}`);
            await fs.rename(oldPath, rollbackPath);
            backupsForRollback.push({ originalPath: oldPath, backupPath: rollbackPath });
          }
        }

        const targetStat = await fs.lstat(item.verifiedTargetPath).catch(() => null);
        if (targetStat) {
          if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
            throw Error(`Refused to overwrite non-regular file: ${item.safeFile}`);
          }
          const rollbackPath = path.join(stagingDir, `rollback-curr-${i}-${item.safeFile}`);
          await fs.rename(item.verifiedTargetPath, rollbackPath);
          backupsForRollback.push({ originalPath: item.verifiedTargetPath, backupPath: rollbackPath });
        }

        await fs.rename(item.stagedFile, item.verifiedTargetPath);
        applied.push(item);

        const existingIdx = manifest.items.findIndex(
          (m) => m.provider === item.provider && m.projectId === item.projectId
        );
        const record = {
          provider: item.provider,
          projectId: item.projectId,
          slug: item.slug,
          title: item.title,
          contentType: item.contentType,
          versionId: item.versionId,
          versionNumber: item.versionNumber,
          filename: item.safeFile,
          enabled: true,
          pinned: existingIdx >= 0 ? Boolean(manifest.items[existingIdx].pinned) : false,
          installedAt: Date.now(),
          hashes: item.hashes,
        };
        if (existingIdx >= 0) manifest.items[existingIdx] = record;
        else manifest.items.push(record);
      }

      await writeContentManifest(serverDir, manifest);
      await fs.rm(stagingDir, { recursive: true, force: true });
      onProgress({ phase: 'complete', current: total, total, message: 'Content installation complete.' });

      return {
        installed: applied.map((a) => ({
          provider: a.provider,
          projectId: a.projectId,
          title: a.title,
          versionNumber: a.versionNumber,
          filename: a.safeFile,
          contentType: a.contentType,
        })),
        backup: backupResult,
        rolledBack: false,
      };
    } catch (error) {
      const rollbackErrors = [];
      for (const item of applied) {
        try {
          await fs.rm(item.verifiedTargetPath, { force: true });
        } catch (rmErr) {
          rollbackErrors.push(`remove ${item.safeFile}: ${rmErr.message}`);
        }
      }
      for (const b of backupsForRollback.reverse()) {
        try {
          await fs.rename(b.backupPath, b.originalPath);
        } catch (renErr) {
          rollbackErrors.push(`restore ${path.basename(b.originalPath)}: ${renErr.message}`);
        }
      }

      if (rollbackErrors.length > 0) {
        // Never delete stagingDir when rollback fails — preserve recovery copies!
        const wrapped = Error(
          `Content operation failed (${error.message}) AND rollback partially failed (${rollbackErrors.join('; ')}). Recovery copies preserved in ${stagingDir}`
        );
        wrapped.cause = error;
        wrapped.rolledBack = false;
        wrapped.recoveryDir = stagingDir;
        throw wrapped;
      }

      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      const wrapped = Error(`Content operation failed and was rolled back: ${error.message}`);
      wrapped.cause = error;
      wrapped.rolledBack = true;
      throw wrapped;
    }
  });
}

export async function listInstalledContent(serverDir) {
  const context = await detectServerContext(serverDir);
  const manifest = await readContentManifest(serverDir);
  const byFile = new Map(manifest.items.map((m) => [m.filename.toLowerCase(), m]));
  const types = ['mod', 'plugin', 'datapack', 'resourcepack'];
  const items = [];

  for (const contentType of types) {
    const dir = resolveContentDirectory(serverDir, contentType, context.levelName);
    let entries;
    try {
      const st = await fs.lstat(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }

    const candidates = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      const isDisabled = name.endsWith('.disabled');
      const baseName = isDisabled ? name.slice(0, -'.disabled'.length) : name;
      if (!baseName.endsWith('.jar') && !baseName.endsWith('.zip')) continue;
      candidates.push({ name, isDisabled, baseName });
    }

    const STAT_CONCURRENCY = 4;
    for (let i = 0; i < candidates.length; i += STAT_CONCURRENCY) {
      const chunk = candidates.slice(i, i + STAT_CONCURRENCY);
      const stats = await Promise.all(chunk.map((c) => fs.lstat(path.join(dir, c.name)).catch(() => null)));
      for (let j = 0; j < chunk.length; j++) {
        const { name, isDisabled, baseName } = chunk[j];
        const stat = stats[j];
        const meta = byFile.get(baseName.toLowerCase()) || byFile.get(name.toLowerCase()) || null;
        items.push({
          contentType,
          filename: name,
          baseFilename: baseName,
          enabled: !isDisabled,
          manual: !meta,
          pinned: Boolean(meta?.pinned),
          provider: meta?.provider || null,
          projectId: meta?.projectId || null,
          title: meta?.title || baseName,
          versionNumber: meta?.versionNumber || null,
          versionId: meta?.versionId || null,
          size: stat?.size || 0,
        });
      }
    }
  }

  return { context, items };
}

export async function toggleContentEnabled(serverDir, contentType, filename, enabled, { serverRunning = false } = {}) {
  if (serverRunning) throw Error('Stop the managed server before toggling content');
  return withServerOperationLock(serverDir, 'content-toggle', async () => {
    const context = await detectServerContext(serverDir);
    const dir = await assertSafeServerSubdir(serverDir, contentSubSegments(contentType, context.levelName));
    const safe = assertSafeFilename(filename);
    const currentPath = path.join(dir, safe);
    const st = await fs.lstat(currentPath);
    if (st.isSymbolicLink() || !st.isFile()) throw Error('Expected a regular content file');

    const currentlyDisabled = safe.endsWith('.disabled');
    if (Boolean(enabled) === !currentlyDisabled) {
      return { filename: safe, enabled: Boolean(enabled) };
    }

    const nextName = enabled ? safe.slice(0, -'.disabled'.length) : `${safe}.disabled`;
    const nextPath = path.join(dir, assertSafeFilename(nextName));
    await fs.rename(currentPath, nextPath);

    const manifest = await readContentManifest(serverDir);
    const baseName = enabled ? nextName : safe;
    const entry = manifest.items.find((m) => m.filename.toLowerCase() === baseName.toLowerCase());
    if (entry) {
      entry.enabled = Boolean(enabled);
      await writeContentManifest(serverDir, manifest);
    }
    return { filename: nextName, enabled: Boolean(enabled) };
  });
}

export async function removeContent(serverDir, contentType, filename, { confirmed = false, serverRunning = false } = {}) {
  if (serverRunning) throw Error('Stop the managed server before removing content');
  if (confirmed !== true) throw Error('Explicit confirmation is required to remove content');
  return withServerOperationLock(serverDir, 'content-remove', async () => {
    const context = await detectServerContext(serverDir);
    const dir = await assertSafeServerSubdir(serverDir, contentSubSegments(contentType, context.levelName));
    const safe = assertSafeFilename(filename);
    const targetPath = path.join(dir, safe);
    const st = await fs.lstat(targetPath);
    if (st.isSymbolicLink() || !st.isFile()) throw Error('Expected a regular content file');

    await fs.rm(targetPath);

    const manifest = await readContentManifest(serverDir);
    const baseName = safe.endsWith('.disabled') ? safe.slice(0, -'.disabled'.length) : safe;
    manifest.items = manifest.items.filter((m) => m.filename.toLowerCase() !== baseName.toLowerCase());
    await writeContentManifest(serverDir, manifest);
    return { removed: safe };
  });
}

export async function pinContent(serverDir, filename, pinned) {
  const safe = assertSafeFilename(filename);
  const baseName = safe.endsWith('.disabled') ? safe.slice(0, -'.disabled'.length) : safe;
  const manifest = await readContentManifest(serverDir);
  const entry = manifest.items.find((m) => m.filename.toLowerCase() === baseName.toLowerCase());
  if (!entry) {
    throw Error('Only tracked content items can be pinned');
  }
  entry.pinned = Boolean(pinned);
  await writeContentManifest(serverDir, manifest);
  return { filename: baseName, pinned: entry.pinned };
}

export async function identifyManualContentByHash(serverDir, contentType, filename, { fetcher = fetch } = {}) {
  const context = await detectServerContext(serverDir);
  const dir = await assertSafeServerSubdir(serverDir, contentSubSegments(contentType, context.levelName));
  const safe = assertSafeFilename(filename);
  const filePath = path.join(dir, safe);
  const st = await fs.lstat(filePath);
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_DOWNLOAD_BYTES) {
    throw Error('Invalid content file');
  }
  const buf = await fs.readFile(filePath);
  const sha512 = createHash('sha512').update(buf).digest('hex');
  const match = await versionByHash(sha512, fetcher);
  return { filename: safe, sha512, match };
}

export async function checkContentUpdates(serverDir, { curseforgeApiKey = '', fetcher = fetch, signal } = {}) {
  const context = await detectServerContext(serverDir);
  const manifest = await readContentManifest(serverDir);
  const updates = [];

  for (const item of manifest.items) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (item.pinned) continue;

    try {
      let versions = [];
      if (item.provider === 'modrinth') {
        versions = await getModrinthProjectVersions(
          item.projectId,
          { loader: item.contentType === 'mod' || item.contentType === 'plugin' ? context.loader : '', minecraftVersion: context.minecraftVersion },
          { fetcher, signal }
        );
      } else if (item.provider === 'curseforge' && curseforgeApiKey) {
        versions = await getCurseForgeProjectFiles(
          item.projectId,
          { loader: item.contentType === 'mod' ? context.loader : '', minecraftVersion: context.minecraftVersion, apiKey: curseforgeApiKey },
          { fetcher, signal }
        );
      }

      const best = selectBestCompatibleVersion(versions, {
        loader: item.contentType === 'mod' || item.contentType === 'plugin' ? context.loader : '',
        minecraftVersion: context.minecraftVersion,
      });

      if (best && best.versionId !== item.versionId) {
        updates.push({
          provider: item.provider,
          projectId: item.projectId,
          title: item.title,
          contentType: item.contentType,
          currentVersion: item.versionNumber,
          availableVersion: best.versionNumber,
          versionId: best.versionId,
          manualDownloadOnly: best.manualDownloadOnly,
          manualDownloadUrl: best.manualDownloadUrl || null,
        });
      }
    } catch {
      // Skip individual update check errors cleanly
    }
  }

  return { context, updates };
}

/** Checks installed mods/plugins for target Minecraft/loader compatibility before migrating server version. */
export async function analyzeMigrationCompatibility(
  serverDir,
  { targetMinecraftVersion = '', targetLoader = '', curseforgeApiKey = '', fetcher = fetch, signal } = {}
) {
  const context = await detectServerContext(serverDir);
  const mcVer = String(targetMinecraftVersion || context.minecraftVersion || '').trim();
  const loader = String(targetLoader || context.loader || '').trim().toLowerCase();
  const listed = await listInstalledContent(serverDir);
  const compatible = [];
  const incompatible = [];
  const unverified = [];

  for (const item of listed.items || []) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (item.manual) {
      unverified.push({
        filename: item.filename,
        title: item.title,
        contentType: item.contentType,
        reason: 'Manual JAR cannot be verified automatically against remote registries.',
      });
      continue;
    }
    try {
      let versions = [];
      const itemLoader = item.contentType === 'mod' || item.contentType === 'plugin' ? loader : '';
      if (item.provider === 'modrinth') {
        versions = await getModrinthProjectVersions(
          item.projectId,
          { loader: itemLoader, minecraftVersion: mcVer },
          { fetcher, signal }
        );
      } else if (item.provider === 'curseforge') {
        if (!curseforgeApiKey) {
          unverified.push({
            filename: item.filename,
            title: item.title,
            contentType: item.contentType,
            reason: 'CurseForge API key required to verify target version compatibility.',
          });
          continue;
        }
        versions = await getCurseForgeProjectFiles(
          item.projectId,
          { loader: itemLoader, minecraftVersion: mcVer, apiKey: curseforgeApiKey },
          { fetcher, signal }
        );
      }
      const best = selectBestCompatibleVersion(versions, { loader: itemLoader, minecraftVersion: mcVer });
      if (best) {
        compatible.push({
          filename: item.filename,
          title: item.title,
          provider: item.provider,
          availableVersion: best.versionNumber,
        });
      } else {
        incompatible.push({
          filename: item.filename,
          title: item.title,
          provider: item.provider,
          reason: `No release matching ${loader || 'any'} / ${mcVer || 'any'}`,
        });
      }
    } catch (err) {
      unverified.push({
        filename: item.filename,
        title: item.title,
        contentType: item.contentType,
        reason: err?.message || 'Compatibility lookup failed',
      });
    }
  }

  return {
    safeToMigrate: incompatible.length === 0,
    targetMinecraftVersion: mcVer || null,
    targetLoader: loader || null,
    compatible,
    incompatible,
    unverified,
  };
}

function assertSafeProfileName(name) {
  const clean = String(name || '').trim();
  if (!clean || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(clean) || clean === '.' || clean === '..') {
    throw Error('Profile name must use 1-63 safe alphanumeric, dot, underscore, or hyphen characters');
  }
  return clean;
}

function buildZipArchive(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const compBuf = deflateRawSync(rawBuf);
    const crc = zlibCrc32(rawBuf) >>> 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);

    localChunks.push(lfh, nameBuf, compBuf);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);

    centralChunks.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const centralSize = centralChunks.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, ...centralChunks, eocd]);
}

export async function saveModProfile(serverDir, name) {
  const safeName = assertSafeProfileName(name);
  const listed = await listInstalledContent(serverDir);
  const profilesDir = path.join(serverDir, '.voxelhelm', 'profiles');
  await fs.mkdir(profilesDir, { recursive: true });
  const target = path.join(profilesDir, `${safeName}.json`);
  const payload = {
    name: safeName,
    savedAt: new Date().toISOString(),
    context: listed.context,
    items: (listed.items || []).map((i) => ({
      contentType: i.contentType,
      filename: i.filename.replace(/\.disabled$/i, ''),
      enabled: i.enabled,
      pinned: Boolean(i.pinned),
      provider: i.provider || 'manual',
      projectId: i.projectId || null,
      sha512: i.sha512 || null,
    })),
  };
  const tmp = path.join(profilesDir, `.${safeName}.${randomUUID()}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8');
  await fs.rename(tmp, target);
  return payload;
}

export async function listModProfiles(serverDir) {
  const profilesDir = path.join(serverDir, '.voxelhelm', 'profiles');
  const entries = await fs.readdir(profilesDir, { withFileTypes: true }).catch((e) => (e.code === 'ENOENT' ? [] : Promise.reject(e)));
  const profiles = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith('.json')) continue;
    const raw = await fs.readFile(path.join(profilesDir, entry.name), 'utf8').catch(() => null);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      profiles.push({
        name: parsed.name || entry.name.replace(/\.json$/i, ''),
        savedAt: parsed.savedAt || null,
        itemCount: Array.isArray(parsed.items) ? parsed.items.length : 0,
      });
    } catch {}
  }
  return { profiles };
}

export async function applyModProfile(serverDir, name, { serverRunning = false } = {}) {
  if (serverRunning) throw Error('Stop the server before switching mod profiles');
  const safeName = assertSafeProfileName(name);
  const target = path.join(serverDir, '.voxelhelm', 'profiles', `${safeName}.json`);
  const st = await fs.lstat(target);
  if (st.isSymbolicLink() || !st.isFile()) throw Error('Profile file invalid');
  const profile = JSON.parse(await fs.readFile(target, 'utf8'));
  const desired = new Map();
  for (const item of profile.items || []) {
    desired.set(`${item.contentType}:${item.filename.replace(/\.disabled$/i, '')}`, Boolean(item.enabled));
  }
  const listed = await listInstalledContent(serverDir);
  const toggled = [];
  for (const cur of listed.items || []) {
    const baseName = cur.filename.replace(/\.disabled$/i, '');
    const key = `${cur.contentType}:${baseName}`;
    if (!desired.has(key)) continue;
    const targetEnabled = desired.get(key);
    if (Boolean(cur.enabled) !== targetEnabled) {
      const res = await toggleContentEnabled(serverDir, cur.contentType, cur.filename, targetEnabled, { serverRunning });
      toggled.push({ contentType: cur.contentType, baseName, enabled: res.enabled });
    }
  }
  return { profile: safeName, appliedChanges: toggled.length, changes: toggled };
}

export async function exportModrinthPack(serverDir, { name = 'voxelhelm-pack', versionId = '1.0.0', summary = '' } = {}) {
  const safeName = assertSafeProfileName(name);
  const listed = await listInstalledContent(serverDir);
  const context = listed.context || (await detectServerContext(serverDir));
  const files = [];
  const manualRefs = [];

  for (const item of listed.items || []) {
    if (!item.enabled) continue;
    const folder = item.contentType === 'plugin' ? 'plugins' : item.contentType === 'datapack' ? 'datapacks' : 'mods';
    const relPath = `${folder}/${item.filename.replace(/\.disabled$/i, '')}`;
    if (item.downloadUrl && item.sha512) {
      files.push({
        path: relPath,
        hashes: { sha512: item.sha512, ...(item.sha1 ? { sha1: item.sha1 } : {}) },
        env: { client: 'optional', server: 'required' },
        downloads: [item.downloadUrl],
        fileSize: item.fileSize || 0,
      });
    } else {
      manualRefs.push({ path: relPath, sha512: item.sha512 || null, provider: item.provider || 'manual' });
    }
  }

  const dependencies = {};
  if (context.minecraftVersion) dependencies.minecraft = context.minecraftVersion;
  if (context.loader === 'fabric') dependencies['fabric-loader'] = '*';
  else if (context.loader === 'quilt') dependencies['quilt-loader'] = '*';
  else if (context.loader === 'forge') dependencies.forge = '*';
  else if (context.loader === 'neoforge') dependencies.neoforge = '*';

  const indexJson = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: String(versionId || '1.0.0').slice(0, 32),
    name: safeName,
    summary: String(summary || `Exported by VoxelHelm for ${context.loader || 'minecraft'} ${context.minecraftVersion || ''}`).slice(0, 240),
    files,
    dependencies,
  };

  const exportsDir = path.join(serverDir, 'exports');
  await fs.mkdir(exportsDir, { recursive: true });
  const mrpackPath = path.join(exportsDir, `${safeName}.mrpack`);
  const zipBuf = buildZipArchive([
    { name: 'modrinth.index.json', data: JSON.stringify(indexJson, null, 2) },
    { name: 'voxelhelm-export-manifest.json', data: JSON.stringify({ exportedAt: new Date().toISOString(), manualRefs }, null, 2) },
  ]);
  const tmp = path.join(exportsDir, `.${safeName}.${randomUUID()}.tmp`);
  await fs.writeFile(tmp, zipBuf);
  await fs.rename(tmp, mrpackPath);
  return { path: mrpackPath, fileCount: files.length, manualRefCount: manualRefs.length, format: 'mrpack' };
}
