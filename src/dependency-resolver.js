import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { requirePermission } from './authorization.js';
import { inspectServer, matchesVersion } from './inspect.js';
import { readBoundedJson } from './modrinth.js';
import { mavenRange } from './ranges.js';
import { createModrinthCandidates } from './modrinth-candidates.js';
import { createDependencyRepair } from './dependency-repair.js';

const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const SHA512_PATTERN = /^[a-f0-9]{128}$/;
const ALLOWED_CDN_HOSTS = new Set(['cdn.modrinth.com', 'edge.forgecdn.net', 'mediafilez.forgecdn.net']);
const MAX_CANDIDATE_BYTES = 64 * 1024 * 1024;
const safeName = (name) =>
  typeof name === 'string' &&
  name.length > 0 &&
  name.length <= 180 &&
  name !== '.' &&
  name !== '..' &&
  !/[<>:"/\\|?*\x00-\x1f]/.test(name) &&
  !/[. ]$/.test(name) &&
  !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);

async function readBoundedBytes(res, maxBytes, signal) {
  const cl = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(cl) && cl > maxBytes) fail('LIMIT_EXCEEDED', 'Candidate exceeds 64 MiB limit');
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        checkAbort(signal);
        const { done, value } = await reader.read();
        if (done) break;
        const part = Buffer.from(value);
        total += part.length;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          fail('LIMIT_EXCEEDED', 'Candidate exceeds 64 MiB limit');
        }
        chunks.push(part);
      }
      return Buffer.concat(chunks);
    } finally {
      reader.releaseLock?.();
    }
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) fail('LIMIT_EXCEEDED', 'Candidate exceeds 64 MiB limit');
  return buf;
}

function checkAbort(signal) {
  if (signal?.aborted) fail('CANCELLED', 'Dependency resolution cancelled');
}

function satisfiesRange(loader, version, range) {
  if (!range || range === '*') return true;
  if (loader === 'forge' || loader === 'neoforge') {
    const res = mavenRange(version, range);
    return res === true;
  }
  const res = matchesVersion(version, range);
  return res === true;
}

export function extractDependencyGraph(inspection) {
  const mods = [];
  const dependencies = {};
  const idSet = new Set();

  for (const item of inspection?.items || []) {
    if (!item?.meta?.id || item.error) continue;
    const id = item.meta.id;
    if (!idSet.has(id)) {
      idSet.add(id);
      mods.push(id);
    }
  }

  for (const item of inspection?.items || []) {
    if (!item?.meta?.id || item.error) continue;
    const id = item.meta.id;
    const reqs = [];
    if (item.meta.depends && typeof item.meta.depends === 'object') {
      for (const depId of Object.keys(item.meta.depends)) {
        if (idSet.has(depId) && depId !== id) reqs.push(depId);
      }
    }
    if (Array.isArray(item.meta.rawDepends)) {
      for (const dep of item.meta.rawDepends) {
        const depId = typeof dep === 'string' ? dep : dep?.modId || dep?.id;
        const mandatory = item.meta.loader === 'forge' ? dep?.mandatory === true : dep?.type === 'required';
        if (mandatory && depId && idSet.has(depId) && depId !== id) reqs.push(depId);
      }
    }
    dependencies[id] = [...new Set([...(dependencies[id] || []), ...reqs])];
  }

  return { mods, dependencies };
}

export async function diagnoseDependenciesOffline(cloneRoot) {
  if (typeof cloneRoot !== 'string' || !path.isAbsolute(cloneRoot)) {
    fail('INVALID_ARGUMENT', 'Absolute clone directory required');
  }
  const inspection = await inspectServer(cloneRoot, { offline: true });
  const findings = inspection.findings || [];

  const missing = findings.filter((f) => f.kind === 'potential-missing' || f.kind === 'potential-missing-plugin');
  const incompatible = findings.filter((f) =>
    ['version-mismatch', 'potential-breaks', 'potential-conflicts', 'duplicate', 'environment-version-mismatch'].includes(f.kind)
  );
  const uncertain = findings.filter((f) =>
    ['dependency-unknown', 'metadata-partial', 'unreadable', 'environment-unknown'].includes(f.kind)
  );

  const detectedLoader =
    inspection.type && inspection.type !== 'Unknown' && inspection.type !== 'Vanilla or unknown'
      ? inspection.type.toLowerCase()
      : inspection.items.find((i) => i.meta?.loader)?.meta?.loader || '';

  return {
    loader: detectedLoader,
    items: inspection.items,
    missing,
    incompatible,
    uncertain,
    findings,
    graph: extractDependencyGraph(inspection),
  };
}

export function createDependencyResolver({ resolveRoots, resolvePrincipal, fetcher = fetch } = {}) {
  if (typeof resolveRoots !== 'function' || typeof resolvePrincipal !== 'function' || typeof fetcher !== 'function') {
    fail('INVALID_ARGUMENT', 'Trusted resolvers and fetcher are required');
  }

  const modrinth = createModrinthCandidates({ fetcher });

  async function fetchJson(url, headers = {}, signal) {
    checkAbort(signal);
    const response = await fetcher(url, {
      headers: { 'User-Agent': 'VoxelHelm/2.0.0', ...headers },
      credentials: 'omit',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000),
    });
    if (!response.ok || response.redirected) {
      await response.body?.cancel?.().catch(() => {});
      fail('DOWNLOAD_FAILED', `Provider HTTP ${response.status}`);
    }
    return readBoundedJson(response);
  }

  async function resolveFromModrinth({ dependency, loader, minecraft, ranges, signal }) {
    if (!ID_PATTERN.test(dependency)) fail('INVALID_ARGUMENT', 'Invalid dependency identifier');
    const searchUrl = new URL('https://api.modrinth.com/v2/search');
    searchUrl.searchParams.set('query', dependency);
    searchUrl.searchParams.set('limit', '10');
    searchUrl.searchParams.set('facets', JSON.stringify([['project_type:mod'], ...(loader ? [[`categories:${loader}`]] : []), ...(minecraft ? [[`versions:${minecraft}`]] : [])]));
    const searchData = await fetchJson(searchUrl.toString(), {}, signal);
    const hits = Array.isArray(searchData?.hits) ? searchData.hits : [];
    const candidates = hits.filter((h) => h.server_side !== 'unsupported');
    if (candidates.length === 0) return { status: 'unresolved', provider: 'modrinth', reason: 'no compatible server project found' };

    const exact = candidates.find((h) => h.slug?.toLowerCase() === dependency.toLowerCase() || h.slug?.toLowerCase() === dependency.replace(/_/g, '-').toLowerCase()) || candidates[0];
    const verUrl = new URL(`https://api.modrinth.com/v2/project/${encodeURIComponent(exact.project_id)}/version`);
    if (loader) verUrl.searchParams.set('loaders', JSON.stringify([loader]));
    if (minecraft) verUrl.searchParams.set('game_versions', JSON.stringify([minecraft]));
    const versions = await fetchJson(verUrl.toString(), {}, signal);
    if (!Array.isArray(versions)) fail('INVALID_RESPONSE', 'Invalid Modrinth version response');

    for (const ver of versions) {
      if (ver.status && ver.status !== 'listed') continue;
      if (loader && (!Array.isArray(ver.loaders) || !ver.loaders.includes(loader))) continue;
      if (minecraft && (!Array.isArray(ver.game_versions) || !ver.game_versions.includes(minecraft))) continue;
      const versionNumber = String(ver.version_number || '');
      if (ranges.length > 0 && !ranges.every((r) => satisfiesRange(loader, versionNumber, r))) continue;
      const file = (Array.isArray(ver.files) ? ver.files : []).find((f) => f.primary) || ver.files?.[0];
      if (!file?.url || !SHA512_PATTERN.test(file.hashes?.sha512 || '')) continue;
      let parsedUrl;
      try {
        parsedUrl = new URL(file.url);
      } catch {
        continue;
      }
      if (parsedUrl.protocol !== 'https:' || !ALLOWED_CDN_HOSTS.has(parsedUrl.hostname.toLowerCase())) continue;

      return {
        status: 'resolved',
        provider: 'modrinth',
        projectId: exact.project_id,
        slug: exact.slug,
        versionId: ver.id,
        versionNumber,
        filename: path.basename(file.filename),
        sha512: file.hashes.sha512,
        size: Number(file.size) || 0,
        url: parsedUrl.href,
      };
    }

    return { status: 'incompatible', provider: 'modrinth', reason: 'no listed release satisfies loader, Minecraft version, and dependency range' };
  }

  async function resolveFromCurseForge({ dependency, loader, minecraft, apiKey, signal }) {
    if (!apiKey || typeof apiKey !== 'string' || !apiKey.trim()) {
      return { status: 'blocked', provider: 'curseforge', reason: 'CurseForge API key required' };
    }
    const loaderIds = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
    const url = new URL('https://api.curseforge.com/v1/mods/search');
    url.searchParams.set('gameId', '432');
    url.searchParams.set('classId', '6');
    url.searchParams.set('searchFilter', dependency);
    if (minecraft) url.searchParams.set('gameVersion', minecraft);
    if (loaderIds[loader]) url.searchParams.set('modLoaderType', String(loaderIds[loader]));
    url.searchParams.set('pageSize', '5');

    const data = await fetchJson(url.toString(), { 'x-api-key': apiKey.trim(), Accept: 'application/json' }, signal);
    const mod = Array.isArray(data?.data) ? data.data[0] : null;
    if (!mod) return { status: 'unresolved', provider: 'curseforge', reason: 'no matching CurseForge project' };

    const filesUrl = new URL(`https://api.curseforge.com/v1/mods/${mod.id}/files`);
    if (minecraft) filesUrl.searchParams.set('gameVersion', minecraft);
    if (loaderIds[loader]) filesUrl.searchParams.set('modLoaderType', String(loaderIds[loader]));
    const filesRes = await fetchJson(filesUrl.toString(), { 'x-api-key': apiKey.trim(), Accept: 'application/json' }, signal);
    const file = Array.isArray(filesRes?.data) ? filesRes.data[0] : null;
    if (!file) return { status: 'incompatible', provider: 'curseforge', reason: 'no compatible CurseForge file' };
    if (!file.downloadUrl || mod.allowModDistribution === false) {
      return {
        status: 'manual_required',
        provider: 'curseforge',
        projectId: String(mod.id),
        fileId: String(file.id),
        manualDownloadUrl: mod.links?.websiteUrl || `https://www.curseforge.com/minecraft/mc-mods/${mod.slug || mod.id}`,
        reason: 'Author disabled third-party distribution on CurseForge',
      };
    }
    const sha1 = Array.isArray(file.hashes) ? file.hashes.find((h) => h.algo === 1)?.value : null;
    let parsedUrl;
    try {
      parsedUrl = new URL(file.downloadUrl);
    } catch {
      return { status: 'incompatible', provider: 'curseforge', reason: 'invalid download URL' };
    }
    if (parsedUrl.protocol !== 'https:' || !ALLOWED_CDN_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
      return { status: 'incompatible', provider: 'curseforge', reason: 'untrusted CDN host' };
    }

    return {
      status: 'resolved',
      provider: 'curseforge',
      projectId: String(mod.id),
      slug: mod.slug || String(mod.id),
      versionId: String(file.id),
      versionNumber: file.displayName || file.fileName,
      filename: path.basename(file.fileName),
      sha1: sha1 || null,
      size: Number(file.fileLength) || 0,
      url: parsedUrl.href,
    };
  }

  return {
    async analyzeAndResolve({
      principal,
      serverId,
      cloneName,
      minecraft,
      allowNetwork = false,
      providers = ['modrinth'],
      curseforgeApiKey = '',
      signal,
    } = {}) {
      if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*') fail('INVALID_ARGUMENT', 'Invalid serverId');
      if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' || !safeName(cloneName)) {
        fail('INVALID_ARGUMENT', 'Invalid serverId or cloneName');
      }
      requirePermission(principal, 'sandbox.run', serverId);
      const roots = await resolveRoots(serverId);
      const cloneRoot = path.join(await fs.realpath(roots.sandboxRoot), cloneName);
      const diagnosis = await diagnoseDependenciesOffline(cloneRoot);

      if (diagnosis.incompatible.length > 0) {
        return {
          status: 'blocked_conflicts',
          diagnosis,
          resolutions: [],
          reason: 'Incompatible or conflicting dependencies detected; resolve conflicts before adding dependencies',
        };
      }

      if (diagnosis.missing.length === 0) {
        return { status: 'clean', diagnosis, resolutions: [] };
      }

      if (allowNetwork !== true) {
        fail('CONSENT_REQUIRED', 'Confirm network access to resolve missing dependencies from providers');
      }

      const grouped = new Map();
      for (const f of diagnosis.missing) {
        const depId = f.dependency;
        if (!grouped.has(depId)) grouped.set(depId, []);
        if (f.range) grouped.get(depId).push(f.range);
      }

      const resolutions = [];
      for (const [dependency, ranges] of grouped.entries()) {
        checkAbort(signal);
        let outcome = null;
        for (const provider of providers) {
          if (provider === 'modrinth') {
            outcome = await resolveFromModrinth({ dependency, loader: diagnosis.loader, minecraft, ranges, signal });
            if (outcome.status === 'resolved') break;
          } else if (provider === 'curseforge') {
            outcome = await resolveFromCurseForge({ dependency, loader: diagnosis.loader, minecraft, apiKey: curseforgeApiKey, signal });
            if (outcome.status === 'resolved' || outcome.status === 'manual_required') break;
          }
        }
        resolutions.push({ dependency, ranges, ...outcome });
      }

      const allResolved = resolutions.every((r) => r.status === 'resolved');
      return {
        status: allResolved ? 'resolved' : 'incomplete',
        diagnosis,
        resolutions,
      };
    },

    async downloadAndRepairRevision({
      principal,
      serverId,
      cloneName,
      revisionName,
      minecraft,
      resolution,
      allowNetwork = false,
      confirmed = false,
      signal,
      onProgress = () => {},
    } = {}) {
      if (allowNetwork !== true || confirmed !== true) fail('CONSENT_REQUIRED', 'Confirm candidate download and repair');
      if (!safeName(cloneName) || !safeName(revisionName)) fail('INVALID_ARGUMENT', 'Invalid cloneName or revisionName');
      if (!resolution || resolution.status !== 'resolved') fail('INCOMPATIBLE_CANDIDATE', 'Only resolved compatible candidates can be repaired');
      if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' || !safeName(cloneName)) {
        fail('INVALID_ARGUMENT', 'Invalid serverId or cloneName');
      }
      requirePermission(principal, 'sandbox.run', serverId);

      const roots = await resolveRoots(serverId);
      const candidateRoot = await fs.realpath(roots.candidateRoot);
      const candidateName = `${resolution.dependency}-${randomUUID().slice(0, 8)}.jar`;

      if (resolution.provider === 'modrinth' && resolution.sha512) {
        await modrinth.download(
          {
            projectId: resolution.projectId,
            versionId: resolution.versionId,
            minecraft,
            expectedSha512: resolution.sha512,
            candidateName,
            allowNetwork: true,
            confirmed: true,
            candidateRoot,
          },
          {
            signal,
            onProgress,
            authorize: async () => {
              const current = await resolvePrincipal(principal.id);
              if (!current || current.id !== principal.id) fail('FORBIDDEN', 'Permission denied');
              requirePermission(current, 'sandbox.run', serverId);
            },
          }
        );
      } else {
        let parsedUrl;
        try {
          parsedUrl = new URL(String(resolution.url || ''));
        } catch {
          fail('INVALID_ARGUMENT', 'Invalid candidate download URL');
        }
        if (parsedUrl.protocol !== 'https:' || !parsedUrl.hostname) {
          fail('INVALID_ARGUMENT', 'Candidate download requires HTTPS URL');
        }
        // Verified hash-checked download for CurseForge or secondary CDN
        const res = await fetcher(parsedUrl.href, { headers: { 'User-Agent': 'VoxelHelm/2.0.0' }, redirect: 'error', signal });
        if (!res.ok) fail('DOWNLOAD_FAILED', `Download HTTP ${res.status}`);
        const buf = await readBoundedBytes(res, MAX_CANDIDATE_BYTES, signal);
        if (resolution.sha512) {
          if (createHash('sha512').update(buf).digest('hex') !== resolution.sha512.toLowerCase()) fail('HASH_MISMATCH', 'SHA-512 mismatch');
        } else if (resolution.sha1) {
          if (createHash('sha1').update(buf).digest('hex') !== resolution.sha1.toLowerCase()) fail('HASH_MISMATCH', 'SHA-1 mismatch');
        } else {
          fail('INVALID_RESPONSE', 'Missing cryptographic hash for candidate verification');
        }
        await fs.writeFile(path.join(candidateRoot, candidateName), buf, { flag: 'wx', mode: 0o600, flush: true });
      }

      const repair = createDependencyRepair({ resolveRoots, resolvePrincipal });
      return repair(
        {
          principal,
          serverId,
          cloneName,
          revisionName,
          candidateName,
          dependency: resolution.dependency,
        },
        { signal, onProgress }
      );
    },
  };
}
