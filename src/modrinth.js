const MAX_MODRINTH_BYTES = 2 * 1024 * 1024;

export async function readBoundedJson(response, maxBytes = MAX_MODRINTH_BYTES) {
  if (!response.body) return response.json();
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > maxBytes) {
      await response.body.cancel?.().catch(() => {});
      throw Error('Modrinth response exceeded size limit');
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function compatibleVersions(project, loader, minecraft, fetcher = fetch) {
  if (
    typeof project !== 'string' ||
    typeof loader !== 'string' ||
    typeof minecraft !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(project) ||
    !/^(fabric|quilt|forge|neoforge|paper|spigot|bukkit)$/.test(loader) ||
    !/^[A-Za-z0-9._-]{1,40}$/.test(minecraft)
  ) {
    throw Error('Invalid project, loader or Minecraft version');
  }
  const url = new URL('https://api.modrinth.com/v2/project/' + encodeURIComponent(project) + '/version');
  url.searchParams.set('loaders', JSON.stringify([loader]));
  url.searchParams.set('game_versions', JSON.stringify([minecraft]));
  const r = await fetcher(url, {
    headers: { 'User-Agent': 'VoxelHelm/1.0.1' },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) {
    await r.body?.cancel?.().catch(() => {});
    throw Error('Modrinth HTTP ' + r.status);
  }
  const v = await readBoundedJson(r);
  if (!Array.isArray(v)) throw Error('Invalid Modrinth response');
  return v
    .filter((x) => Array.isArray(x.loaders) && x.loaders.includes(loader) && Array.isArray(x.game_versions) && x.game_versions.includes(minecraft))
    .slice(0, 20)
    .map((x) => ({
      version: x.version_number,
      projectUrl: 'https://modrinth.com/project/' + encodeURIComponent(project) + '/version/' + encodeURIComponent(x.id),
      loader,
      minecraft,
    }));
}

export async function versionByHash(hash, fetcher = fetch) {
  if (typeof hash !== 'string' || !/^[0-9a-f]{128}$/.test(hash)) throw Error('Invalid SHA-512');
  const response = await fetcher('https://api.modrinth.com/v2/version_file/' + hash + '?algorithm=sha512', {
    headers: { 'User-Agent': 'VoxelHelm/1.0.1' },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404) {
    await response.body?.cancel?.().catch(() => {});
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw Error('Modrinth HTTP ' + response.status);
  }
  const version = await readBoundedJson(response);
  if (!version.files?.some((file) => file.hashes?.sha512 === hash)) return null;
  return { project: version.project_id, version: version.version_number, loaders: version.loaders, minecraft: version.game_versions };
}
