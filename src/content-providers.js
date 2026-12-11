import { readBoundedJson } from './modrinth.js';

const USER_AGENT = 'VoxelHelm/1.0.2 (local-server-manager)';
const MODRINTH_API = 'https://api.modrinth.com/v2';
const CURSEFORGE_API = 'https://api.curseforge.com/v1';

// CurseForge Minecraft Game ID = 432
const CF_GAME_ID = 432;

// CurseForge Class IDs for Minecraft
export const CURSEFORGE_CLASS_IDS = {
  mod: 6,
  modpack: 4471,
  resourcepack: 12,
  world: 17,
  datapack: 6945,
  plugin: 5, // Bukkit/Spigot plugins
};

export const MODRINTH_PROJECT_TYPES = {
  mod: 'mod',
  plugin: 'plugin',
  datapack: 'datapack',
  modpack: 'modpack',
  resourcepack: 'resourcepack',
  world: 'modpack', // Modrinth does not have a dedicated 'world' project_type; worlds are distributed via CurseForge or datapacks/modpacks
};

// CurseForge modLoaderType enum: 0=Any, 1=Forge, 2=Cauldron, 3=LiteLoader, 4=Fabric, 5=Quilt, 6=NeoForge
export const CURSEFORGE_LOADER_IDS = {
  forge: 1,
  fabric: 4,
  quilt: 5,
  neoforge: 6,
};

export const CONTENT_TYPES = ['mod', 'plugin', 'datapack', 'modpack', 'resourcepack', 'world'];

export const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'cdn.modrinth.com',
  'edge.forgecdn.net',
  'mediafilez.forgecdn.net',
]);

// TTL cache (in-memory, bounded size)
const CACHE_TTL_MS = 3 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const responseCache = new Map();

export function clearProviderCache() {
  responseCache.clear();
}

function getCached(key) {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    responseCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(key, value) {
  if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey !== undefined) responseCache.delete(oldestKey);
  }
  responseCache.set(key, { at: Date.now(), value });
}

function combineSignals(userSignal, timeoutMs = 12_000) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!userSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([userSignal, timeoutSignal]);
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(userSignal.reason);
  if (userSignal.aborted) ctrl.abort(userSignal.reason);
  else userSignal.addEventListener('abort', onAbort, { once: true });
  timeoutSignal.addEventListener('abort', () => ctrl.abort(timeoutSignal.reason), { once: true });
  return ctrl.signal;
}

async function fetchJsonWithRetry(url, options = {}, fetcher = fetch, { maxRetries = 2, signal, cacheKey } = {}) {
  if (cacheKey) {
    const cached = getCached(cacheKey);
    if (cached !== null) return cached;
  }

  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      throw new DOMException('Request aborted', 'AbortError');
    }
    try {
      const response = await fetcher(url, {
        ...options,
        redirect: 'error',
        signal: combineSignals(signal, 12_000),
      });

      if (response.status === 429 || (response.status >= 500 && response.status <= 504)) {
        await response.body?.cancel?.().catch(() => {});
        if (attempt < maxRetries) {
          const delayMs = Math.min(2000, 350 * (attempt + 1));
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        throw Error(`Provider HTTP ${response.status}`);
      }

      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        const err = Error(`Provider HTTP ${response.status}`);
        err.status = response.status;
        throw err;
      }

      const data = await readBoundedJson(response, 4 * 1024 * 1024);
      if (cacheKey) setCached(cacheKey, data);
      return data;
    } catch (error) {
      lastError = error;
      if (error?.name === 'AbortError' || signal?.aborted) throw error;
      if (error?.status && error.status < 500 && error.status !== 429) throw error;
      if (attempt >= maxRetries) throw lastError;
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    }
  }
  throw lastError;
}

function mapModrinthSort(sort) {
  switch (sort) {
    case 'downloads':
    case 'popularity':
      return 'downloads';
    case 'newest':
      return 'newest';
    case 'updated':
      return 'updated';
    case 'follows':
      return 'follows';
    default:
      return 'relevance';
  }
}

function mapCurseForgeSort(sort) {
  // 1=Featured, 2=Popularity, 3=LastUpdated, 4=Name, 5=Author, 6=TotalDownloads
  switch (sort) {
    case 'downloads':
      return 6;
    case 'popularity':
      return 2;
    case 'updated':
    case 'newest':
      return 3;
    default:
      return 2;
  }
}

export function isClientOnlyModrinth(hitOrProject) {
  if (!hitOrProject || typeof hitOrProject !== 'object') return false;
  const serverSide = String(hitOrProject.server_side || '').toLowerCase();
  const clientSide = String(hitOrProject.client_side || '').toLowerCase();
  if (serverSide === 'unsupported') return true;
  if (clientSide === 'required' && serverSide === 'unsupported') return true;
  return false;
}

export async function searchModrinthContent(
  { query = '', contentType = 'mod', loader = '', minecraftVersion = '', category = '', sort = 'relevance', offset = 0, limit = 20, excludeClientOnly = true } = {},
  { fetcher = fetch, signal } = {}
) {
  if (contentType === 'world') {
    return { provider: 'modrinth', hits: [], total: 0, note: 'Modrinth does not host standalone world archives.' };
  }

  const facets = [];
  const projectType = MODRINTH_PROJECT_TYPES[contentType] || 'mod';
  facets.push([`project_type:${projectType}`]);

  if (loader && ['fabric', 'quilt', 'forge', 'neoforge', 'paper', 'purpur', 'spigot', 'bukkit', 'folia', 'velocity', 'bungeecord'].includes(loader.toLowerCase())) {
    facets.push([`categories:${loader.toLowerCase()}`]);
  }
  if (minecraftVersion) {
    facets.push([`versions:${minecraftVersion}`]);
  }
  if (category) {
    facets.push([`categories:${category.toLowerCase()}`]);
  }
  if (excludeClientOnly && (contentType === 'mod' || contentType === 'modpack')) {
    facets.push(['server_side:required', 'server_side:optional']);
  }

  const url = new URL(`${MODRINTH_API}/search`);
  if (query) url.searchParams.set('query', String(query).slice(0, 120));
  url.searchParams.set('facets', JSON.stringify(facets));
  url.searchParams.set('index', mapModrinthSort(sort));
  url.searchParams.set('offset', String(Math.max(0, Number(offset) || 0)));
  url.searchParams.set('limit', String(Math.min(50, Math.max(1, Number(limit) || 20))));

  const data = await fetchJsonWithRetry(
    url.toString(),
    { headers: { 'User-Agent': USER_AGENT } },
    fetcher,
    { signal, cacheKey: `mr:search:${url.search}` }
  );

  const hits = (Array.isArray(data?.hits) ? data.hits : [])
    .filter((hit) => !(excludeClientOnly && isClientOnlyModrinth(hit)))
    .map((hit) => ({
      provider: 'modrinth',
      id: hit.project_id,
      slug: hit.slug,
      title: hit.title,
      description: hit.description || '',
      author: hit.author || '',
      contentType: hit.project_type || projectType,
      iconUrl: hit.icon_url || null,
      downloads: Number(hit.downloads) || 0,
      follows: Number(hit.follows) || 0,
      categories: Array.isArray(hit.categories) ? hit.categories : [],
      versions: Array.isArray(hit.versions) ? hit.versions : [],
      clientSide: hit.client_side || 'unknown',
      serverSide: hit.server_side || 'unknown',
      dateModified: hit.date_modified || null,
      websiteUrl: `https://modrinth.com/${encodeURIComponent(hit.project_type || 'mod')}/${encodeURIComponent(hit.slug || hit.project_id)}`,
    }));

  return {
    provider: 'modrinth',
    hits,
    total: Number(data?.total_hits) || hits.length,
  };
}

export async function searchCurseForgeContent(
  { query = '', contentType = 'mod', loader = '', minecraftVersion = '', category = '', sort = 'popularity', offset = 0, limit = 20, apiKey = '' } = {},
  { fetcher = fetch, signal } = {}
) {
  if (!apiKey || typeof apiKey !== 'string' || !apiKey.trim()) {
    return {
      provider: 'curseforge',
      hits: [],
      total: 0,
      apiKeyRequired: true,
      error: 'CurseForge API key is not configured. Add your own key in Settings to search CurseForge.',
    };
  }

  const url = new URL(`${CURSEFORGE_API}/mods/search`);
  url.searchParams.set('gameId', String(CF_GAME_ID));
  url.searchParams.set('classId', String(CURSEFORGE_CLASS_IDS[contentType] || CURSEFORGE_CLASS_IDS.mod));
  if (query) url.searchParams.set('searchFilter', String(query).slice(0, 120));
  if (minecraftVersion) url.searchParams.set('gameVersion', minecraftVersion);
  const loaderId = CURSEFORGE_LOADER_IDS[String(loader || '').toLowerCase()];
  if (loaderId && (contentType === 'mod' || contentType === 'modpack')) {
    url.searchParams.set('modLoaderType', String(loaderId));
  }
  if (category && /^\d+$/.test(String(category))) {
    url.searchParams.set('categoryId', String(category));
  }
  url.searchParams.set('sortField', String(mapCurseForgeSort(sort)));
  url.searchParams.set('sortOrder', 'desc');
  url.searchParams.set('index', String(Math.max(0, Number(offset) || 0)));
  url.searchParams.set('pageSize', String(Math.min(50, Math.max(1, Number(limit) || 20))));

  const data = await fetchJsonWithRetry(
    url.toString(),
    {
      headers: {
        'User-Agent': USER_AGENT,
        'x-api-key': apiKey.trim(),
        Accept: 'application/json',
      },
    },
    fetcher,
    { signal, cacheKey: `cf:search:${url.search}` }
  );

  const hits = (Array.isArray(data?.data) ? data.data : []).map((mod) => ({
    provider: 'curseforge',
    id: String(mod.id),
    slug: mod.slug || String(mod.id),
    title: mod.name || String(mod.id),
    description: mod.summary || '',
    author: Array.isArray(mod.authors) && mod.authors[0]?.name ? mod.authors[0].name : '',
    contentType,
    iconUrl: mod.logo?.thumbnailUrl || mod.logo?.url || null,
    downloads: Number(mod.downloadCount) || 0,
    follows: Number(mod.thumbsUpCount) || 0,
    categories: Array.isArray(mod.categories) ? mod.categories.map((c) => c.name || c.slug).filter(Boolean) : [],
    versions: Array.isArray(mod.latestFilesIndexes) ? [...new Set(mod.latestFilesIndexes.map((f) => f.gameVersion).filter(Boolean))] : [],
    clientSide: 'unknown',
    serverSide: 'unknown',
    allowModDistribution: mod.allowModDistribution !== false,
    dateModified: mod.dateModified || null,
    websiteUrl: mod.links?.websiteUrl || `https://www.curseforge.com/minecraft/mc-mods/${encodeURIComponent(mod.slug || mod.id)}`,
  }));

  return {
    provider: 'curseforge',
    hits,
    total: Number(data?.pagination?.totalCount) || hits.length,
    apiKeyRequired: false,
  };
}

export async function unifiedSearch(params = {}, opts = {}) {
  const provider = params.provider || 'all';
  const tasks = [];

  if (provider === 'all' || provider === 'modrinth') {
    tasks.push(
      searchModrinthContent(params, opts).catch((err) => ({
        provider: 'modrinth',
        hits: [],
        total: 0,
        error: err.message,
      }))
    );
  }
  if (provider === 'all' || provider === 'curseforge') {
    tasks.push(
      searchCurseForgeContent(params, opts).catch((err) => ({
        provider: 'curseforge',
        hits: [],
        total: 0,
        error: err.message,
      }))
    );
  }

  const results = await Promise.all(tasks);
  const modrinth = results.find((r) => r.provider === 'modrinth') || null;
  const curseforge = results.find((r) => r.provider === 'curseforge') || null;

  let combined = [];
  if (modrinth?.hits) combined.push(...modrinth.hits);
  if (curseforge?.hits) combined.push(...curseforge.hits);

  if (params.sort === 'downloads' || params.sort === 'popularity') {
    combined.sort((a, b) => b.downloads - a.downloads);
  } else if (params.sort === 'updated' || params.sort === 'newest') {
    combined.sort((a, b) => new Date(b.dateModified || 0).getTime() - new Date(a.dateModified || 0).getTime());
  }

  return {
    combined,
    providers: { modrinth, curseforge },
  };
}

export async function getModrinthProjectDetails(idOrSlug, { fetcher = fetch, signal } = {}) {
  if (!idOrSlug || !/^[A-Za-z0-9_-]{1,100}$/.test(String(idOrSlug))) {
    throw Error('Invalid Modrinth project identifier');
  }
  const project = await fetchJsonWithRetry(
    `${MODRINTH_API}/project/${encodeURIComponent(idOrSlug)}`,
    { headers: { 'User-Agent': USER_AGENT } },
    fetcher,
    { signal, cacheKey: `mr:project:${idOrSlug}` }
  );

  return {
    provider: 'modrinth',
    id: project.id,
    slug: project.slug,
    title: project.title,
    description: project.description || '',
    body: project.body || '',
    iconUrl: project.icon_url || null,
    screenshots: Array.isArray(project.gallery)
      ? project.gallery.map((g) => ({ url: g.url, title: g.title || '', description: g.description || '' }))
      : [],
    categories: Array.isArray(project.categories) ? project.categories : [],
    clientSide: project.client_side || 'unknown',
    serverSide: project.server_side || 'unknown',
    downloads: Number(project.downloads) || 0,
    websiteUrl: `https://modrinth.com/${encodeURIComponent(project.project_type || 'mod')}/${encodeURIComponent(project.slug || project.id)}`,
    license: project.license?.id || project.license?.name || null,
  };
}

export async function getModrinthProjectVersions(idOrSlug, { loader = '', minecraftVersion = '' } = {}, { fetcher = fetch, signal } = {}) {
  if (!idOrSlug || !/^[A-Za-z0-9_-]{1,100}$/.test(String(idOrSlug))) {
    throw Error('Invalid Modrinth project identifier');
  }
  const url = new URL(`${MODRINTH_API}/project/${encodeURIComponent(idOrSlug)}/version`);
  if (loader) url.searchParams.set('loaders', JSON.stringify([loader.toLowerCase()]));
  if (minecraftVersion) url.searchParams.set('game_versions', JSON.stringify([minecraftVersion]));

  const versions = await fetchJsonWithRetry(
    url.toString(),
    { headers: { 'User-Agent': USER_AGENT } },
    fetcher,
    { signal, cacheKey: `mr:versions:${idOrSlug}:${loader}:${minecraftVersion}` }
  );

  if (!Array.isArray(versions)) throw Error('Invalid Modrinth versions response');
  return versions.map((v) => {
    const primaryFile = (Array.isArray(v.files) ? v.files : []).find((f) => f.primary) || v.files?.[0] || null;
    return {
      provider: 'modrinth',
      versionId: v.id,
      projectId: v.project_id,
      versionNumber: v.version_number,
      name: v.name || v.version_number,
      versionType: v.version_type || 'release',
      changelog: v.changelog || '',
      datePublished: v.date_published || null,
      loaders: Array.isArray(v.loaders) ? v.loaders : [],
      gameVersions: Array.isArray(v.game_versions) ? v.game_versions : [],
      dependencies: Array.isArray(v.dependencies)
        ? v.dependencies.map((d) => ({
            projectId: d.project_id || null,
            versionId: d.version_id || null,
            type: d.dependency_type || 'required', // required | optional | incompatible | embedded
          }))
        : [],
      file: primaryFile
        ? {
            filename: primaryFile.filename,
            url: primaryFile.url,
            size: Number(primaryFile.size) || 0,
            hashes: {
              sha512: primaryFile.hashes?.sha512 || null,
              sha1: primaryFile.hashes?.sha1 || null,
            },
          }
        : null,
      manualDownloadOnly: false,
    };
  });
}

export async function getCurseForgeProjectDetails(modId, { apiKey = '', fetcher = fetch, signal } = {}) {
  if (!apiKey || !String(apiKey).trim()) {
    throw Error('CurseForge API key is required');
  }
  if (!/^\d+$/.test(String(modId))) throw Error('Invalid CurseForge project ID');

  const headers = { 'User-Agent': USER_AGENT, 'x-api-key': apiKey.trim(), Accept: 'application/json' };
  const [modRes, descRes] = await Promise.all([
    fetchJsonWithRetry(`${CURSEFORGE_API}/mods/${modId}`, { headers }, fetcher, { signal, cacheKey: `cf:mod:${modId}` }),
    fetchJsonWithRetry(`${CURSEFORGE_API}/mods/${modId}/description`, { headers }, fetcher, { signal, cacheKey: `cf:desc:${modId}` }).catch(() => ({ data: '' })),
  ]);

  const mod = modRes?.data;
  if (!mod) throw Error('CurseForge project not found');

  return {
    provider: 'curseforge',
    id: String(mod.id),
    slug: mod.slug || String(mod.id),
    title: mod.name || String(mod.id),
    description: mod.summary || '',
    body: typeof descRes?.data === 'string' ? descRes.data : '',
    iconUrl: mod.logo?.url || mod.logo?.thumbnailUrl || null,
    screenshots: Array.isArray(mod.screenshots)
      ? mod.screenshots.map((s) => ({ url: s.url, title: s.title || '', description: s.description || '' }))
      : [],
    categories: Array.isArray(mod.categories) ? mod.categories.map((c) => c.name).filter(Boolean) : [],
    clientSide: 'unknown',
    serverSide: 'unknown',
    allowModDistribution: mod.allowModDistribution !== false,
    downloads: Number(mod.downloadCount) || 0,
    websiteUrl: mod.links?.websiteUrl || `https://www.curseforge.com/minecraft/mc-mods/${encodeURIComponent(mod.slug || mod.id)}`,
  };
}

export async function getCurseForgeProjectFiles(modId, { loader = '', minecraftVersion = '', apiKey = '' } = {}, { fetcher = fetch, signal } = {}) {
  if (!apiKey || !String(apiKey).trim()) {
    throw Error('CurseForge API key is required');
  }
  if (!/^\d+$/.test(String(modId))) throw Error('Invalid CurseForge project ID');

  const url = new URL(`${CURSEFORGE_API}/mods/${modId}/files`);
  if (minecraftVersion) url.searchParams.set('gameVersion', minecraftVersion);
  const loaderId = CURSEFORGE_LOADER_IDS[String(loader || '').toLowerCase()];
  if (loaderId) url.searchParams.set('modLoaderType', String(loaderId));
  url.searchParams.set('pageSize', '25');

  const res = await fetchJsonWithRetry(
    url.toString(),
    { headers: { 'User-Agent': USER_AGENT, 'x-api-key': apiKey.trim(), Accept: 'application/json' } },
    fetcher,
    { signal, cacheKey: `cf:files:${modId}:${loader}:${minecraftVersion}` }
  );

  const files = Array.isArray(res?.data) ? res.data : [];
  return files.map((f) => {
    const sha1 = Array.isArray(f.hashes) ? f.hashes.find((h) => h.algo === 1)?.value || null : null;
    const md5 = Array.isArray(f.hashes) ? f.hashes.find((h) => h.algo === 2)?.value || null : null;
    const releaseMap = { 1: 'release', 2: 'beta', 3: 'alpha' };
    const depTypeMap = { 1: 'embedded', 2: 'optional', 3: 'required', 4: 'tool', 5: 'incompatible', 6: 'include' };

    return {
      provider: 'curseforge',
      versionId: String(f.id),
      projectId: String(modId),
      versionNumber: f.displayName || f.fileName,
      name: f.displayName || f.fileName,
      versionType: releaseMap[f.releaseType] || 'release',
      changelog: '',
      datePublished: f.fileDate || null,
      loaders: loader ? [loader] : [],
      gameVersions: Array.isArray(f.gameVersions) ? f.gameVersions : [],
      dependencies: Array.isArray(f.dependencies)
        ? f.dependencies.map((d) => ({
            projectId: String(d.modId),
            versionId: null,
            type: depTypeMap[d.relationType] || 'optional',
          }))
        : [],
      file: f.downloadUrl
        ? {
            filename: f.fileName,
            url: f.downloadUrl,
            size: Number(f.fileLength) || 0,
            hashes: { sha1, md5 },
          }
        : null,
      manualDownloadOnly: !f.downloadUrl,
      manualDownloadUrl: `https://www.curseforge.com/minecraft/mc-mods/${encodeURIComponent(String(modId))}/files/${encodeURIComponent(String(f.id))}`,
    };
  });
}

export async function getCurseForgeFileChangelog(modId, fileId, { apiKey = '', fetcher = fetch, signal } = {}) {
  if (!apiKey || !String(apiKey).trim()) throw Error('CurseForge API key is required');
  if (!/^\d+$/.test(String(modId)) || !/^\d+$/.test(String(fileId))) throw Error('Invalid CurseForge IDs');
  const res = await fetchJsonWithRetry(
    `${CURSEFORGE_API}/mods/${modId}/files/${fileId}/changelog`,
    { headers: { 'User-Agent': USER_AGENT, 'x-api-key': apiKey.trim(), Accept: 'application/json' } },
    fetcher,
    { signal, cacheKey: `cf:changelog:${modId}:${fileId}` }
  );
  return typeof res?.data === 'string' ? res.data : '';
}

export function selectBestCompatibleVersion(versions, { loader = '', minecraftVersion = '' } = {}) {
  if (!Array.isArray(versions) || versions.length === 0) return null;
  const loaderLower = String(loader || '').toLowerCase();
  const typeWeight = { release: 3, beta: 2, alpha: 1 };

  const candidates = versions.filter((v) => {
    const loaderOk = !loaderLower || !v.loaders?.length || v.loaders.some((l) => l.toLowerCase() === loaderLower);
    const mcOk = !minecraftVersion || !v.gameVersions?.length || v.gameVersions.includes(minecraftVersion);
    return loaderOk && mcOk;
  });

  if (candidates.length === 0) return null;
  return candidates.sort((a, b) => {
    const tw = (typeWeight[b.versionType] || 0) - (typeWeight[a.versionType] || 0);
    if (tw !== 0) return tw;
    return new Date(b.datePublished || 0).getTime() - new Date(a.datePublished || 0).getTime();
  })[0];
}
