import { createReadStream } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

export function redact(text) {
 return String(text).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b(?::\d{1,5})?/g,'[IP]')
  .replace(/\b(?:password|passwd|token|secret|api[_-]?key|access[_-]?key)\s*[:=]\s*[^\s,;]+/gi,m=>m.replace(/([:=]\s*).*/, '$1[REDACTED]'))
  .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi,'Bearer [REDACTED]');
}
const rules=[
 ['java-version',/UnsupportedClassVersionError|class file version .*only recognizes/i,'high','The Java runtime cannot load this class.','Check the Java version required by the named server or mod and install that version.'],
 ['memory',/OutOfMemoryError|Java heap space/i,'high','Java exhausted a memory pool.','Inspect heap usage and available RAM before adjusting memory; inspect the full stack trace.'],
 ['missing-dependency',/requires (?:version .* of )?[^ ]+.*(?:missing|not found)|Missing or unsupported mandatory dependencies|Mod resolution encountered an incompatible mod set/i,'medium','The loader reports a dependency problem.','Read the loader details and install matching dependencies for the same Minecraft and loader versions.'],
 ['mixin',/Mixin apply failed|MixinTransformerError|MixinApplyError/i,'high','A mixin failed while loading a mod.','Find the first named mod and cause in the full report; check its loader and Minecraft compatibility.'],
 ['duplicate',/Duplicate mod(s)? (?:found|detected)|Found a duplicate mod/i,'high','The loader reports duplicate mod IDs.','Compare the listed files and versions. Move duplicates only after making a backup.'],
 ['port',/FAILED TO BIND TO PORT|Address already in use/i,'high','The configured port is unavailable.','Check whether another server is using the port.'],
 ['disk',/No space left on device|There is not enough space on the disk/i,'high','The operating system reports insufficient disk space.','Free space and verify the world and backup before restarting.'],
 ['watchdog',/A single server tick took|Watchdog detected/i,'medium','The server watchdog reported a stalled tick.','Inspect the thread dump and profile the implicated plugin, mod or world operation.'],
 ['plugin',/Could not load .*plugin|Failed to load plugin/i,'medium','A plugin failed to load.','Inspect the following exception and check the plugin requirements.'],
 ['lag',/Can.t keep up!|Can.t keep up, /i,'medium','The server reports it is falling behind.','Profile tick times and investigate world generation, entities, mods and plugins.']
];
export async function diagnoseFile(file) {
 const found=new Map(); let lineNo=0; const started=performance.now();
 const stream=createReadStream(file,{highWaterMark:64*1024});
 const decoder=new StringDecoder('utf8'); let pending='',dropping=false;
 function processLine(line) {
  lineNo++;
  for(const [code,re,confidence,cause,solution] of rules){
   if(!re.test(line))continue;
   let entry=found.get(code);
   if(!entry){entry={code,confidence,cause,solution,evidence:[]};found.set(code,entry)}
   if(entry.evidence.length<3)entry.evidence.push({line:lineNo,text:redact(line.slice(0,2000))});
  }
 }
 function consume(text){
  for(const char of text){
   if(char==='\n'){if(!dropping)processLine(pending.replace(/\r$/, ''));else lineNo++;pending='';dropping=false;}
   else if(!dropping){if(pending.length<65536)pending+=char;else{pending='';dropping=true;}}
  }
 }
 for await(const chunk of stream)consume(decoder.write(chunk));
 consume(decoder.end());if(pending||dropping){if(dropping)lineNo++;else processLine(pending)}
 return {findings:[...found.values()],lines:lineNo,elapsedMs:Math.round(performance.now()-started)};
}
