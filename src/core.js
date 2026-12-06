import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { readBoundedJson } from './modrinth.js';
export {
  BACKUP_MANIFEST_FILE,
  BACKUP_FORMAT_VERSION,
  verifyCopy,
  backup,
  verifyBackup,
  restore,
  listBackups,
} from './backup.js';
export {
  PROPERTY_SCHEMA,
  readPropertyFile,
  replacePropertyFile,
  findSimpleProperty,
  validatePropertyValue,
  updateProperty,
} from './properties.js';

export function analyzeLog(text) {
  const rules = [
    [/OutOfMemoryError|Java heap space/i, 'out-of-memory', 'Java heap exhausted; inspect memory usage and available system RAM before changing heap settings.'],
    [/UnsupportedClassVersionError/i, 'java-version', 'The Java runtime is too old for a class in this server. Check the server and mod Java requirements.'],
    [/Can't keep up!|Can.t keep up!/i, 'server-overloaded', 'The server is falling behind; profile tick time and investigate slow plugins, mods, entities and world generation.'],
    [/Address already in use|FAILED TO BIND TO PORT/i, 'port-in-use', 'The server port is already in use; check for another process or server instance.'],
    [/You need to agree to the EULA|Failed to load eula\.txt|Go to eula\.txt for more info/i, 'eula', 'The Minecraft EULA has not been accepted; review the Mojang EULA and accept eula.txt manually if you agree.'],
    [/Mod resolution encountered an incompatible mod set|Incompatible mod set/i, 'fabric-mod-resolution', 'Fabric reported incompatible mods; inspect the full report for exact dependencies and versions.'],
    [/Failed to load plugin|Could not load .*plugin/i, 'plugin-load', 'A plugin failed to load; inspect the surrounding log and its compatibility requirements.']
  ];
  return rules.filter(([pattern]) => pattern.test(text)).map(([,code,advice])=>({code,advice}));
}
export async function analyzeFile(file) { const st=await fs.lstat(file); if(!st.isFile()||st.isSymbolicLink()) throw Error('Expected a regular log file'); if(st.size>25*1024*1024) throw Error('Log exceeds 25 MiB; select a smaller excerpt.'); return analyzeLog(await fs.readFile(file,'utf8')); }
export async function searchModrinth(query, fetcher=fetch) {
  const url=new URL('https://api.modrinth.com/v2/search'); url.searchParams.set('query',query); url.searchParams.set('limit','10');
  const response=await fetcher(url,{headers:{'User-Agent':'VoxelHelm/1.0.1 (local CLI)'},redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!response.ok){await response.body?.cancel?.().catch(()=>{});throw Error('Modrinth HTTP '+response.status);}
  const data=await readBoundedJson(response); return (Array.isArray(data?.hits)?data.hits:[]).map(({slug,title,project_type,description})=>({slug,title,project_type,description}));
}
export function runServer(dir,jar,java='java') {
  if(path.basename(jar)!==jar || !jar.toLowerCase().endsWith('.jar')) throw Error('JAR must be a filename in the server directory');
  return spawn(java,['-jar',jar,'nogui'],{cwd:dir,stdio:'inherit',shell:false});
}


