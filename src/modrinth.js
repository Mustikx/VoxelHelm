export async function compatibleVersions(project,loader,minecraft,fetcher=fetch){
 if(!/^[A-Za-z0-9_-]{1,100}$/.test(project)||!/^(fabric|quilt|forge|neoforge|paper|spigot|bukkit)$/.test(loader)||!/^[A-Za-z0-9._-]{1,40}$/.test(minecraft))throw Error('Invalid project, loader or Minecraft version');
 const url=new URL('https://api.modrinth.com/v2/project/'+encodeURIComponent(project)+'/version');url.searchParams.set('loaders',JSON.stringify([loader]));url.searchParams.set('game_versions',JSON.stringify([minecraft]));
 const r=await fetcher(url,{headers:{'User-Agent':'MineServerToolkit/1.0.0'},signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('Modrinth HTTP '+r.status);let v=await r.json();if(!Array.isArray(v))throw Error('Invalid Modrinth response');return v.filter(x=>Array.isArray(x.loaders)&&x.loaders.includes(loader)&&Array.isArray(x.game_versions)&&x.game_versions.includes(minecraft)).slice(0,20).map(x=>({version:x.version_number,projectUrl:'https://modrinth.com/project/'+encodeURIComponent(project)+'/version/'+encodeURIComponent(x.id),loader,minecraft}));
}

export async function versionByHash(hash, fetcher = fetch) {
  if (typeof hash !== 'string' || !/^[0-9a-f]{128}$/.test(hash)) throw Error('Invalid SHA-512');
  const response = await fetcher('https://api.modrinth.com/v2/version_file/'+hash+'?algorithm=sha512',
    {headers:{'User-Agent':'MineServerToolkit/1.0.0'},signal:AbortSignal.timeout(10000)});
  if (response.status === 404) return null;
  if (!response.ok) throw Error('Modrinth HTTP '+response.status);
  const version = await response.json();
  if (!version.files?.some(file=>file.hashes?.sha512 === hash)) return null;
  return {project:version.project_id, version:version.version_number, loaders:version.loaders, minecraft:version.game_versions};
}
