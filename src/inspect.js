import { promises as fs } from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { analyzeLog } from './core.js';
import {mavenRange,fabricRange} from './ranges.js';
import {detectEnvironment} from './environment.js';
import {readModJar} from './archive.js';

// Reads only small root metadata from a JAR; never extracts archive paths.
export async function jarMetadata(file) {
 const stat=await fs.lstat(file); if(!stat.isFile()||stat.isSymbolicLink()) throw Error('Expected a regular JAR file'); if(stat.size>256*1024*1024) throw Error('JAR exceeds 256 MiB');
 const b=await fs.readFile(file); let end=-1;
 for(let i=b.length-22;i>=Math.max(0,b.length-65557);i--) if(b.readUInt32LE(i)===0x06054b50 && i+22+b.readUInt16LE(i+20)===b.length){end=i;break}
 if(end<0) throw Error('Invalid ZIP directory');
 let pos=b.readUInt32LE(end+16), count=b.readUInt16LE(end+10);
 if(count===65535 || pos===0xffffffff) throw Error('ZIP64 is not supported');
 for(let i=0;i<count;i++){
  if(pos+46>b.length || b.readUInt32LE(pos)!==0x02014b50) throw Error('Invalid ZIP entry');
  const method=b.readUInt16LE(pos+10), compressed=b.readUInt32LE(pos+20), size=b.readUInt32LE(pos+24), nl=b.readUInt16LE(pos+28), ex=b.readUInt16LE(pos+30), comment=b.readUInt16LE(pos+32), off=b.readUInt32LE(pos+42);
  if(pos+46+nl+ex+comment>b.length) throw Error('Invalid ZIP entry length');
  const name=b.subarray(pos+46,pos+46+nl).toString('utf8');
  if(name==='fabric.mod.json'){
   if(size>1024*1024 || compressed>1024*1024 || off+30>b.length || b.readUInt32LE(off)!==0x04034b50) throw Error('Invalid or oversized metadata');
   const start=off+30+b.readUInt16LE(off+26)+b.readUInt16LE(off+28); if(start+compressed>b.length) throw Error('Truncated metadata');
   const raw=b.subarray(start,start+compressed); const data=method===0?raw:method===8?inflateRawSync(raw,{maxOutputLength:1024*1024}):null;
   if(!data || data.length!==size) throw Error('Unsupported or invalid ZIP compression');
   const meta=JSON.parse(data.toString('utf8')); if(typeof meta.id!=='string'||typeof meta.version!=='string') throw Error('Invalid Fabric metadata'); return meta;
  }
  pos+=46+nl+ex+comment;
 }
 return null;
}
export async function inspectServer(dir, { offline = false } = {}){
 const dirStat=await fs.lstat(dir);
 if(dirStat.isSymbolicLink()||!dirStat.isDirectory()) throw new Error('Symlinks are not supported: '+dir);
 const entries=await fs.readdir(dir,{withFileTypes:true}); const jars=entries.filter(e=>e.isFile()&&e.name.toLowerCase().endsWith('.jar')).map(e=>e.name);
 const lower=jars.join(' ').toLowerCase();const type=/neoforge/.test(lower)?'NeoForge':/quilt/.test(lower)?'Quilt':/fabric/.test(lower)?'Fabric':/purpur/.test(lower)?'Purpur':/paper/.test(lower)?'Paper':/forge/.test(lower)?'Forge':jars.length?'Vanilla or unknown':'Unknown';
 const items=[];for(const folder of ['mods','plugins']){const folderPath=path.join(dir,folder);let folderStat;try{folderStat=await fs.lstat(folderPath)}catch(e){if(e.code==='ENOENT')continue;throw e}if(folderStat.isSymbolicLink()||!folderStat.isDirectory())continue;const list=await fs.readdir(folderPath,{withFileTypes:true});
  for(const entry of list.filter(e=>e.isFile()&&e.name.toLowerCase().endsWith('.jar'))){try{let metas=await readModJar(path.join(dir,folder,entry.name));if(!metas.length)items.push({folder,file:entry.name,meta:null,error:'No supported metadata'});else for(const meta of metas)items.push({folder,file:entry.name,meta,error:null})}catch(e){items.push({folder,file:entry.name,meta:null,error:e.message})}}
 }
 const fabric=items.filter(x=>x.meta?.loader==='fabric');const findings=checkMods(fabric);const plugins=items.filter(x=>['paper','bukkit'].includes(x.meta?.loader));let names=new Set(plugins.flatMap(x=>[x.meta.id,...x.meta.provides]));
 for(const item of plugins){let req=[...item.meta.dependsPlugins];for(const group of Object.values(item.meta.paperDependencies))if(group&&typeof group==='object')for(const [name,v] of Object.entries(group))if(v?.required!==false)req.push(name);for(const id of req)if(typeof id==='string'&&!names.has(id))findings.push({kind:'potential-missing-plugin',severity:'possible',mod:item.meta.id,dependency:id,reason:'Required plugin is not listed; runtime environment and other providers are not inspected.'})}
 const other=items.filter(x=>['forge','neoforge','quilt'].includes(x.meta?.loader));
 const reserved=new Set(['minecraft','java','forge','neoforge','quilt_loader','fabricloader']);
 for(const item of other){const meta=item.meta;findings.push({kind:'metadata-partial',severity:'info',mod:meta.id,reason:meta.loader+' metadata read; version ranges, built-in components and nested dependencies are not fully evaluated.'});
 for(const dep of Array.isArray(meta.rawDepends)?meta.rawDepends:[]){let id=typeof dep==='string'?dep:dep?.modId||dep?.id;let required=meta.loader==='quilt'?typeof dep==='string'||(dep&&typeof dep==='object'&&!dep.optional):meta.loader==='forge'?dep?.mandatory===true:dep?.type==='required';const candidates=items.filter(x=>x.meta?.id===id && (x.meta.loader===meta.loader || (meta.loader==='quilt'&&x.meta.loader==='fabric')) && x.meta.environment!=='client');
 if(required&&typeof id==='string'&&!reserved.has(id)&&dep?.side!=='CLIENT'&&candidates.length && candidates.every(x=>(meta.loader==='quilt'?numericRange(x.meta.version,dep.versions??'*'):mavenRange(x.meta.version,dep.versionRange??''))===false))
 findings.push({kind:'version-mismatch',severity:'possible',mod:meta.id,dependency:id,range:dep.versionRange??dep.versions,reason:'Every observed candidate fails the supported version predicate.'});
 if(required&&typeof id==='string'&&!reserved.has(id)&&!candidates.length&&dep?.side!=='CLIENT')findings.push({kind:'potential-missing',severity:'possible',mod:meta.id,dependency:id,reason:'Declared required dependency not found in readable top-level metadata; loader resolution and nested candidates are not fully inspected.'})}}
 for(const item of fabric)if(!serverEligible(item))findings.push({kind:'client-only',severity:'info',mod:item.meta.id,reason:'This Fabric mod or a containing mod is client-only.'});
 if (fabric.length) {
  const override = await fs.lstat(path.join(dir,'config','fabric_loader_dependencies.json')).catch(error=>{
   if (error.code==='ENOENT'||error.code==='ENOTDIR') return null;
   return { inaccessible:true };
  });
  if (override) findings.push({kind:'dependency-overrides',severity:'info',reason:'Fabric dependency overrides may change the declared requirements in this report.'});
 }
 findings.push(...items.filter(x=>x.error).map(x=>({kind:'unreadable',severity:'info',file:x.file,reason:x.error})));
 const environment=offline?{evidence:[],conflicts:[],note:'Environment detection disabled for offline inspection.'}:await detectEnvironment(dir);
 for(const mod of fabric.filter(serverEligible)) {
  for(const [dependency,requirement] of Object.entries(mod.meta.depends||{})) {
   if(!['minecraft','java','fabricloader'].includes(dependency)) continue;
   const field=dependency==='fabricloader'?'loader':dependency;
   const evidence=environment.evidence.filter(item=>item.field===field && item.value);
   const values=[...new Set(evidence.map(item=>field==='loader'?(/^Fabric (.+)$/i.exec(item.value)?.[1]||null):field==='java'?item.value.replace(/^1\.(\d+).*$/,'$1').replace(/^(\d+).*$/,'$1'):item.value).filter(Boolean))];
   if(values.length!==1) {findings.push({kind:'environment-unknown',severity:'info',mod:mod.meta.id,dependency,range:requirement,reason:'The required environment version is unavailable or contradictory.',evidence});continue;}
   const result=matchesVersion(values[0],requirement);
   if(result===false)findings.push({kind:'environment-version-mismatch',severity:'possible',mod:mod.meta.id,dependency,range:requirement,version:values[0],reason:'Observed version does not satisfy the Fabric predicate. Log evidence may refer to a previous run.',evidence});
   else if(result===null)findings.push({kind:'environment-unknown',severity:'info',mod:mod.meta.id,dependency,range:requirement,version:values[0],reason:'This version expression cannot be evaluated reliably.',evidence});
  }
 }
 return {type,jars,items,environment,findings:findings.map(f=>({...f,severity:f.severity||'possible',reason:f.reason||'Metadata indicates a potential conflict; runtime resolution may differ.'}))};
}
export const matchesVersion = fabricRange;

// Quilt evaluation remains limited to numeric release predicates.
function numericRange(version,range){
 if(typeof version!=='string'||!/^\d+(?:\.\d+)*$/.test(version)) return null;
 const list=Array.isArray(range)?range:[range];let unknown=false;
 for(const item of list){if(typeof item!=='string'){unknown=true;continue}if(item.trim()==='*')return true;
 let terms=item.trim().split(/\s+/);let match=true,known=true;
 for(const term of terms){let m=term.match(/^(>=|<=|>|<|=)?(\d+(?:\.\d+)*)$/);if(!m){known=false;break}
 let a=version.split('.').map(Number),b=m[2].split('.').map(Number),c=0;for(let i=0;i<Math.max(a.length,b.length);i++){if((a[i]||0)!==(b[i]||0)){c=(a[i]||0)>(b[i]||0)?1:-1;break}}
 let op=m[1]||'=';if(!(op==='='?c===0:op==='>'?c>0:op==='>='?c>=0:op==='<'?c<0:c<=0))match=false;
 }if(known&&match)return true;if(!known)unknown=true;
 }return unknown?null:false;
}
const serverEligible = ({meta}) => meta.environment !== 'client' && !meta.parentClientOnly;

export function checkMods(items) {
 const mods = items.filter(item=>item.meta && serverEligible(item));
 const providers = new Map(), primary = new Set(), findings = [];
 for (const {meta, file} of mods) {
  if (primary.has(meta.id)) findings.push({
   kind:'duplicate', severity:'possible', mod:meta.id, detail:file,
   reason:'Multiple declarations found; nested candidates and loader selection may affect the result.',
  });
  primary.add(meta.id);
  for (const id of new Set([meta.id,...(meta.provides||[])])) {
   if (typeof id !== 'string') continue;
   if (!providers.has(id)) providers.set(id,[]);
   providers.get(id).push(meta.version);
  }
 }
 for (const {meta} of mods) {
  for (const field of ['depends','recommends','breaks','conflicts']) {
   for (const [id,range] of Object.entries(meta[field]||{})) {
    if (['minecraft','java','fabricloader'].includes(id)) continue;
    const context = {mod:meta.id,dependency:id,range};
    const versions = providers.get(id) || [];
    const results = versions.map(version=>matchesVersion(version,range));
    if (field==='breaks'||field==='conflicts') {
     const match = results.findIndex(result=>result!==false);
     if (match>=0) findings.push({...context,kind:'potential-'+field,version:versions[match],reason:'A declared conflict may match an observed provider.'});
    } else if (versions.length===0) {
     findings.push({...context,kind:field==='depends'?'potential-missing':'recommended-missing',severity:field==='depends'?'possible':'info',reason:'No eligible provider was observed.'});
    } else if (!results.includes(true)) {
     const unknown = results.includes(null);
     const kind = unknown?'dependency-unknown':field==='depends'?'version-mismatch':'recommended-version-mismatch';
     findings.push({...context,kind,versions,version:versions.join(', '),severity:unknown||field==='recommends'?'info':'possible',
      reason:unknown?'At least one provider version or range could not be compared.':'Every eligible provider fails the declared version range.'});
    }
   }
  }
 }
 return findings;
}
export function extendedAnalysis(text){const findings=analyzeLog(text); const rules=[
 [/NoClassDefFoundError|ClassNotFoundException/i,'missing-class','A class is missing. Check the complete stack trace and matching mod/plugin dependencies.'],
 [/Mixin apply failed|MixinTransformerError/i,'mixin-failure','A mod mixin failed. Check the named mod, loader, and Minecraft versions; inspect the full report.'],
 [/No space left on device|There is not enough space on the disk/i,'disk-full','Free disk space before restarting or saving the world.'],
 [/Failed to verify username|Authentication servers are down/i,'authentication','Authentication failed. Check network connectivity and Minecraft authentication service status.'],
 [/Failed to load properties|Invalid.*server.properties/i,'configuration','Check server.properties syntax and restore a known-good backup if needed.'],
 [/Watchdog|A single server tick took/i,'watchdog','A tick stalled. Inspect the thread dump and profile the named plugin or mod.']];
 for(const [pattern,code,advice] of rules) if(pattern.test(text)) findings.push({code,advice});return findings;}

