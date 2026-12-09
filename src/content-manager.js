import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { inspectServer } from './inspect.js';
import { readPropertyFile, findSimpleProperty, backup } from './core.js';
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

const MANIFEST_FILENAME = '.voxelhelm-content.json';
const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024; // 256 MiB
const MAX_DEP_DEPTH = 4;

export function assertSafeFilename(name) {
  if (typeof name !== 'string' || !name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
    throw Error('Unsafe content filename');
  }
  if (path.basename(name) !== name) {
    throw Error('Unsafe content filename');
  }
  return name;
}

export function resolveContentDirectory(serverDir, contentType, levelName = 'world') {
  const safeLevel = typeof levelName === 'string' && /^[A-Za-z0-9._ -]{1,64}$/.test(levelName) ? levelName : 'world';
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
  };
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

export async function resolveContentPlan(
  {
    serverDir,
    requests = [], // [{ provider, projectId, contentType, versionId? }]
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
  const visited = new Set();

  async function resolveItem(req, depth = 0, isDependency = false, parentTitle = null) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (depth > MAX_DEP_DEPTH) {
      warnings.push({ kind: 'max-depth', projectId: req.projectId, message: 'Dependency resolution depth limit reached.' });
      return;
    }

    const key = `${req.provider}:${req.projectId}`;
    if (visited.has(key)) return;
    visited.add(key);

    const existing = installedByProject.get(key);
    if (existing?.pinned && isDependency) {
      return;
    }

    let details;
    let versions;
    if (req.provider === 'modrinth') {
      details = await getModrinthProjectDetails(req.projectId, { fetcher, signal });
      if (isClientOnlyModrinth(details) && (req.contentType === 'mod' || req.contentType === 'modpack')) {
        warnings.push({
          kind: 'client-only-excluded',
          projectId: req.projectId,
          title: details.title,
          message: `${details.title} is client-only and was excluded for dedicated servers.`,
        });
        return;
      }
      versions = await getModrinthProjectVersions(
        req.projectId,
        { loader: req.contentType === 'mod' || req.contentType === 'plugin' ? context.loader : '', minecraftVersion: context.minecraftVersion },
        { fetcher, signal }
      );
      if (versions.length === 0 && (context.loader || context.minecraftVersion)) {
        versions = await getModrinthProjectVersions(req.projectId, {}, { fetcher, signal });
      }
    } else if (req.provider === 'curseforge') {
      details = await getCurseForgeProjectDetails(req.projectId, { apiKey: curseforgeApiKey, fetcher, signal });
      versions = await getCurseForgeProjectFiles(
        req.projectId,
        { loader: req.contentType === 'mod' ? context.loader : '', minecraftVersion: context.minecraftVersion, apiKey: curseforgeApiKey },
        { fetcher, signal }
      );
    } else {
      throw Error(`Unsupported provider: ${req.provider}`);
    }

    let chosen = req.versionId ? versions.find((v) => v.versionId === req.versionId) : null;
    if (!chosen) {
      chosen = selectBestCompatibleVersion(versions, {
        loader: req.contentType === 'mod' || req.contentType === 'plugin' ? context.loader : '',
        minecraftVersion: context.minecraftVersion,
      });
    }
    if (!chosen) {
      warnings.push({
        kind: 'no-compatible-version',
        projectId: req.projectId,
        title: details.title,
        message: `No compatible release found for ${details.title} (${context.loader || 'any'} / ${context.minecraftVersion || 'any'}).`,
      });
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
      return;
    }

    const safeName = assertSafeFilename(chosen.file.filename);
    const targetDir = resolveContentDirectory(serverDir, req.contentType || 'mod', context.levelName);
    const targetPath = path.join(targetDir, safeName);

    if (existing?.pinned && !req.force) {
      warnings.push({
        kind: 'pinned-skipped',
        projectId: req.projectId,
        title: details.title,
        message: `${details.title} is pinned to ${existing.versionNumber} and was skipped.`,
      });
      return;
    }

    if (!existing && installedFilesSet.has(safeName.toLowerCase())) {
      conflicts.push({
        kind: 'duplicate-file',
        projectId: req.projectId,
        title: details.title,
        filename: safeName,
        message: `${safeName} already exists in the server folder (manually installed or untracked).`,
      });
    }

    // Check incompatible dependencies
    for (const dep of chosen.dependencies || []) {
      if (dep.type === 'incompatible' && dep.projectId) {
        const incompatibleInstalled = installedByProject.get(`${req.provider}:${dep.projectId}`);
        if (incompatibleInstalled) {
          conflicts.push({
            kind: 'incompatible-dependency',
            projectId: req.projectId,
            title: details.title,
            conflictWith: incompatibleInstalled.title || dep.projectId,
            message: `${details.title} is incompatible with installed ${incompatibleInstalled.title || dep.projectId}.`,
          });
        }
      }
    }

    actions.push({
      action: existing ? (existing.versionId === chosen.versionId ? 'reinstall' : 'update') : 'install',
      isDependency,
      requiredBy: parentTitle,
      provider: req.provider,
      projectId: req.projectId,
      slug: details.slug,
      title: details.title,
      iconUrl: details.iconUrl,
      contentType: req.contentType || 'mod',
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

    // Recurse required dependencies
    for (const dep of chosen.dependencies || []) {
      if (dep.type === 'required' && dep.projectId) {
        await resolveItem(
          {
            provider: req.provider,
            projectId: dep.projectId,
            contentType: req.contentType || 'mod',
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
    context,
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
    headers: { 'User-Agent': 'VoxelHelm/2.0.0' },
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
    fetcher = fetch,
    signal,
    onProgress = () => {},
  } = {}
) {
  if (!serverDir || !plan || !Array.isArray(plan.actions)) {
    throw Error('Invalid content execution plan');
  }
  if (plan.actions.length === 0) {
    return { installed: [], backup: null, rolledBack: false };
  }

  let backupResult = null;
  if (createBackup && backupDestination) {
    onProgress({ phase: 'backup', current: 0, total: plan.actions.length, message: 'Creating pre-install backup...' });
    backupResult = await backup(serverDir, backupDestination);
  }

  const stagingDir = path.join(serverDir, `.voxelhelm-staging-${randomUUID()}`);
  await fs.mkdir(stagingDir, { recursive: true });

  const applied = [];
  const backupsForRollback = []; // { originalPath, backupPath }
  const manifest = await readContentManifest(serverDir);

  try {
    const total = plan.actions.length;
    for (let i = 0; i < total; i++) {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const item = plan.actions[i];
      onProgress({
        phase: 'downloading',
        current: i + 1,
        total,
        item: item.title,
        message: `Downloading ${item.title} (${item.versionNumber})...`,
      });

      const stagedFile = path.join(stagingDir, `${i}-${assertSafeFilename(item.filename)}`);
      await downloadAndVerify(item.url, stagedFile, item.hashes, { fetcher, signal });

      await fs.mkdir(item.targetDir, { recursive: true });

      // Backup previous file if updating or replacing
      if (item.previousFilename && item.previousFilename !== item.filename) {
        const oldPath = path.join(item.targetDir, assertSafeFilename(item.previousFilename));
        const oldExists = await fs.lstat(oldPath).then((s) => s.isFile()).catch(() => false);
        if (oldExists) {
          const rollbackPath = path.join(stagingDir, `rollback-prev-${i}-${item.previousFilename}`);
          await fs.rename(oldPath, rollbackPath);
          backupsForRollback.push({ originalPath: oldPath, backupPath: rollbackPath });
        }
      }

      const targetExists = await fs.lstat(item.targetPath).then((s) => s.isFile()).catch(() => false);
      if (targetExists) {
        const rollbackPath = path.join(stagingDir, `rollback-curr-${i}-${item.filename}`);
        await fs.rename(item.targetPath, rollbackPath);
        backupsForRollback.push({ originalPath: item.targetPath, backupPath: rollbackPath });
      }

      await fs.rename(stagedFile, item.targetPath);
      applied.push(item);

      // Update manifest entry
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
        filename: item.filename,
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
        filename: a.filename,
        contentType: a.contentType,
      })),
      backup: backupResult,
      rolledBack: false,
    };
  } catch (error) {
    // Transactional rollback
    for (const item of applied) {
      await fs.rm(item.targetPath, { force: true }).catch(() => {});
    }
    for (const b of backupsForRollback.reverse()) {
      await fs.rename(b.backupPath, b.originalPath).catch(() => {});
    }
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    const wrapped = Error(`Content operation failed and was rolled back: ${error.message}`);
    wrapped.cause = error;
    wrapped.rolledBack = true;
    throw wrapped;
  }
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

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      const isDisabled = name.endsWith('.disabled');
      const baseName = isDisabled ? name.slice(0, -'.disabled'.length) : name;
      if (!baseName.endsWith('.jar') && !baseName.endsWith('.zip')) continue;

      const meta = byFile.get(baseName.toLowerCase()) || byFile.get(name.toLowerCase()) || null;
      const stat = await fs.lstat(path.join(dir, name)).catch(() => null);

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

  return { context, items };
}

export async function toggleContentEnabled(serverDir, contentType, filename, enabled) {
  const context = await detectServerContext(serverDir);
  const dir = resolveContentDirectory(serverDir, contentType, context.levelName);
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
}

export async function removeContent(serverDir, contentType, filename, { confirmed = false } = {}) {
  if (confirmed !== true) throw Error('Explicit confirmation is required to remove content');
  const context = await detectServerContext(serverDir);
  const dir = resolveContentDirectory(serverDir, contentType, context.levelName);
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
  const dir = resolveContentDirectory(serverDir, contentType, context.levelName);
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
