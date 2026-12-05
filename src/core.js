import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

import { readBoundedJson } from './modrinth.js';
export function analyzeLog(text) {
  const rules = [
    [/OutOfMemoryError|Java heap space/i, 'out-of-memory', 'Java heap exhausted; inspect memory usage and available system RAM before changing heap settings.'],
    [/UnsupportedClassVersionError/i, 'java-version', 'The Java runtime is too old for a class in this server. Check the server and mod Java requirements.'],
    [/Can't keep up!|Can.t keep up!/i, 'server-overloaded', 'The server is falling behind; profile tick time and investigate slow plugins, mods, entities and world generation.'],
    [/Address already in use|FAILED TO BIND TO PORT/i, 'port-in-use', 'The server port is already in use; check for another process or server instance.'],
    [/Mod resolution encountered an incompatible mod set|Incompatible mod set/i, 'fabric-mod-resolution', 'Fabric reported incompatible mods; inspect the full report for exact dependencies and versions.'],
    [/Failed to load plugin|Could not load .*plugin/i, 'plugin-load', 'A plugin failed to load; inspect the surrounding log and its compatibility requirements.']
  ];
  return rules.filter(([pattern]) => pattern.test(text)).map(([,code,advice])=>({code,advice}));
}
export async function analyzeFile(file) { const st=await fs.lstat(file); if(!st.isFile()||st.isSymbolicLink()) throw Error('Expected a regular log file'); if(st.size>25*1024*1024) throw Error('Log exceeds 25 MiB; select a smaller excerpt.'); return analyzeLog(await fs.readFile(file,'utf8')); }
export async function readPropertyFile(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Expected a regular file, not a symlink');
  if (stat.size > 2 * 1024 * 1024) throw Error('Property file exceeds 2 MiB');
  return { stat, contents: await fs.readFile(file) };
}

export async function replacePropertyFile(file, original, replacement, recordChange) {
  const current = await readPropertyFile(file);
  if (!current.contents.equals(original)) throw Error('Property file changed during edit; edit cancelled');
  const backup = file+'.vh-backup-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID();
  await fs.copyFile(file, backup, fs.constants.COPYFILE_EXCL);
  if (!(await readPropertyFile(backup)).contents.equals(original)) throw Error('Property file changed while backup was created; edit cancelled');
  const temp = path.join(path.dirname(file),'.vh-'+randomUUID()+'.tmp');
  try {
    await fs.writeFile(temp, replacement, {flag:'wx',mode:current.stat.mode,flush:true});
    if (recordChange) await recordChange({ backup, original, replacement });
    if (!(await readPropertyFile(file)).contents.equals(original)) throw Error('Property file changed during edit; edit cancelled');
    await fs.rename(temp,file);
  } catch (error) {
    await fs.rm(temp,{force:true});
    throw error;
  }
  return backup;
}

const continuesProperty = /(?<!\\)(?:\\\\)*\\$/;

export function findSimpleProperty(text, key) {
  const rows = text.split(/(\r\n|\n|\r)/);
  const name = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const definition = new RegExp('^[ \t\f]*'+name+'(?=[ \t\f=:]|$)');
  const simple = new RegExp('^([ \t\f]*'+name+'[ \t\f]*[=:][ \t\f]*)(.*)$');
  let property = null;
  for (let index = 0; index < rows.length; index += 2) {
    const line = rows[index];
    if (/^[ \t\f]*[#!]/.test(line)) continue;
    // A continuation or escaped key can hide another active definition.
    if (continuesProperty.test(line) || /\\/.test(line.split(/[=:]/, 1)[0])) return null;
    if (!definition.test(line)) continue;
    const match = simple.exec(line);
    if (!match || property) return null;
    property = { index, prefix:match[1], value:match[2] };
  }
  return property;
}

const BOOLEAN_PROPERTIES = new Set([
  'pvp',
  'online-mode',
  'allow-flight',
  'allow-nether',
  'enable-command-block',
  'spawn-monsters',
  'spawn-animals',
  'spawn-npcs',
  'white-list',
  'enforce-whitelist',
  'hardcore',
  'force-gamemode',
  'generate-structures',
  'sync-chunk-writes',
  'prevent-proxy-connections',
  'hide-online-players',
  'enable-status',
  'enable-jmx-monitoring',
  'enable-rcon',
  'enable-query',
  'accepts-transfers',
  'broadcast-console-to-ops',
  'broadcast-rcon-to-ops',
  'enforce-secure-profile',
  'log-ips',
  'require-resource-pack',
  'snooper-enabled',
  'use-native-transport',
]);

const ENUM_PROPERTIES = {
  difficulty: new Set(['peaceful', 'easy', 'normal', 'hard', '0', '1', '2', '3']),
  gamemode: new Set(['survival', 'creative', 'adventure', 'spectator', '0', '1', '2', '3']),
};

const INT_PROPERTIES = {
  'view-distance': [2, 32],
  'simulation-distance': [3, 32],
  'max-players': [0, 100000],
  'server-port': [1, 65535],
  'rcon.port': [1, 65535],
  'query.port': [1, 65535],
  'spawn-protection': [0, 1000],
  'max-tick-time': [-1, 600000],
  'player-idle-timeout': [0, 10000],
  'rate-limit': [0, 10000],
  'network-compression-threshold': [-1, 65536],
  'entity-broadcast-range-percentage': [10, 1000],
  'max-world-size': [1, 29999984],
  'op-permission-level': [0, 4],
  'function-permission-level': [1, 4],
};

export function validatePropertyValue(key, value) {
  if (BOOLEAN_PROPERTIES.has(key)) {
    if (value !== 'true' && value !== 'false') throw Error('Invalid boolean property value');
  } else if (Object.hasOwn(ENUM_PROPERTIES, key)) {
    if (!ENUM_PROPERTIES[key].has(value)) throw Error('Invalid choice property value');
  } else if (Object.hasOwn(INT_PROPERTIES, key)) {
    const [min, max] = INT_PROPERTIES[key];
    if (!/^-?\d+$/.test(value)) throw Error('Invalid integer property value');
    const num = Number(value);
    if (!Number.isSafeInteger(num) || num < min || num > max) {
      throw Error('Integer property value is outside supported range');
    }
  }
}

export async function updateProperty(file,key,value,recordChange) {
  if (!/^[A-Za-z0-9_.-]+$/.test(key) || typeof value !== 'string' || value.length > 4096 || /[\0\r\n]/.test(value) || continuesProperty.test(value)) throw Error('Invalid property key or value');
  const { contents } = await readPropertyFile(file);
  const original = contents.toString('utf8');
  if (!Buffer.from(original).equals(contents)) throw Error('Expected valid UTF-8 in the property file');
  const property = findSimpleProperty(original, key);
  if (!property) throw Error('Property must exist exactly once in a simple key=value form');
  const rows = original.split(/(\r\n|\n|\r)/);
  rows[property.index] = property.prefix + value;
  return replacePropertyFile(file,contents,Buffer.from(rows.join('')),recordChange);
}
async function checkTree(dir) { for(const ent of await fs.readdir(dir,{withFileTypes:true})) { const p=path.join(dir,ent.name); if(ent.isSymbolicLink()) throw Error('Symlinks are not supported: '+p); if(ent.isDirectory()) await checkTree(p); else if(!ent.isFile()) throw Error('Special files are not supported: '+p); } }
async function inventory(root,relative='',out=new Map()) {
  for (const ent of await fs.readdir(path.join(root,relative),{withFileTypes:true})) {
    const name=path.join(relative,ent.name), full=path.join(root,name);
    if(ent.isSymbolicLink()) throw Error('Symlinks are not supported: '+full);
    if(ent.isDirectory()){out.set(name,'directory');await inventory(root,name,out)}
    else if(ent.isFile()) {const hash=createHash('sha256');for await(const chunk of createReadStream(full))hash.update(chunk);out.set(name,hash.digest('hex'))}
    else throw Error('Special files are not supported: '+full);
  }
  return out;
}
export async function verifyCopy(source,destination) {
  const a=await inventory(source), b=await inventory(destination);
  if(a.size!==b.size || [...a].some(([name,hash])=>b.get(name)!==hash)) throw Error('Backup verification failed: contents differ');
  return {files:[...a.values()].filter(x=>x!=='directory').length,algorithm:'SHA-256'};
}
export async function backup(source,destination) {
  const srcLstat = await fs.lstat(source);
  if (srcLstat.isSymbolicLink() || !srcLstat.isDirectory()) throw Error('Symlinks are not supported: '+source);
  const src=await fs.realpath(source), dest=path.resolve(destination), parent=await fs.realpath(path.dirname(dest));
  const actual=path.join(parent,path.basename(dest)); const rel=path.relative(src,actual);
  if(!rel || (!rel.startsWith('..'+path.sep) && rel!=='..' && !path.isAbsolute(rel))) throw Error('Backup destination must be outside the source');
  await checkTree(src); await fs.mkdir(actual); // exclusive: never overwrite
  try { for (const name of await fs.readdir(src)) await fs.cp(path.join(src,name),path.join(actual,name),{recursive:true,errorOnExist:true,force:false}); await verifyCopy(src,actual); } catch(e) { await fs.rm(actual,{recursive:true,force:true}).catch(()=>{}); throw Error('Backup incomplete at '+actual+': '+e.message); }
  return actual;
}
export async function restore(snapshot,destination) { return backup(snapshot,destination); }
export async function searchModrinth(query, fetcher=fetch) {
  const url=new URL('https://api.modrinth.com/v2/search'); url.searchParams.set('query',query); url.searchParams.set('limit','10');
  const response=await fetcher(url,{headers:{'User-Agent':'VoxelHelm/1.0.0 (local CLI)'},redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!response.ok){await response.body?.cancel?.().catch(()=>{});throw Error('Modrinth HTTP '+response.status);}
  const data=await readBoundedJson(response); return (Array.isArray(data?.hits)?data.hits:[]).map(({slug,title,project_type,description})=>({slug,title,project_type,description}));
}
export function runServer(dir,jar,java='java') {
  if(path.basename(jar)!==jar || !jar.toLowerCase().endsWith('.jar')) throw Error('JAR must be a filename in the server directory');
  return spawn(java,['-jar',jar,'nogui'],{cwd:dir,stdio:'inherit',shell:false});
}


