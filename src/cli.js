#!/usr/bin/env node
import { analyzeFile,updateProperty,backup,restore,searchModrinth,runServer } from './core.js';
import { readFileSync } from 'node:fs';
import { diagnosis, technical } from './ui/translation.js';
import { stripControlChars } from './doctor.js';

const args = process.argv.slice(2);
const requested = args[0] === '--lang' ? args.splice(0,2)[1] : 'en';
const lang = ['en','tr','ru'].includes(requested) ? requested : 'en';
const [cmd,...a] = args;
const version = JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
const glossary = {
 en:['log','key','value','server-dir','new-backup-dir','backup-dir','new-target-dir','query','jar-filename','java-executable','Error'],
 tr:['günlük','ayar','değer','sunucu-klasörü','yeni-yedek-klasörü','yedek-klasörü','yeni-hedef-klasörü','sorgu','jar-dosyası','java-programı','Hata'],
 ru:['журнал','ключ','значение','папка-сервера','новая-папка-копии','папка-копии','новая-целевая-папка','запрос','имя-jar','программа-java','Ошибка'],
};
const [log,key,value,serverDir,newBackup,backupDir,target,query,jar,java,errorLabel] = glossary[lang];
const usage = `VoxelHelm ${version}
  voxelhelm [--lang en|tr|ru] analyze <${log}>
  voxelhelm [--lang en|tr|ru] set <server.properties> <${key}> <${value}>
  voxelhelm [--lang en|tr|ru] backup <${serverDir}> <${newBackup}>
  voxelhelm [--lang en|tr|ru] restore <${backupDir}> <${target}>
  voxelhelm [--lang en|tr|ru] modrinth <${query}>
  voxelhelm [--lang en|tr|ru] run <${serverDir}> <${jar}> [${java}]`;
const diagnosticCodes = {'out-of-memory':'memory','java-version':'java-version','server-overloaded':'lag',
  'port-in-use':'port','fabric-mod-resolution':'missing-dependency','plugin-load':'plugin'};
function reportError(error) {console.error(errorLabel+' · '+stripControlChars(technical(error.message,lang,error.code)));process.exitCode=1;}
try {
 let result;
 if(cmd==='analyze' && a.length===1) {
  result=await analyzeFile(a[0]);
  if(lang!=='en')result=result.map(item=>({...item,advice:diagnosis({code:diagnosticCodes[item.code],solution:item.advice},lang)[1]}));
 }
 else if(cmd==='set' && a.length===3) result={backup:await updateProperty(...a)};
 else if(cmd==='backup' && a.length===2) result={backup:await backup(...a)};
 else if(cmd==='restore' && a.length===2) result={restored:await restore(...a)};
 else if(cmd==='modrinth' && a.length===1) result=await searchModrinth(a[0]);
 else if(cmd==='run' && (a.length===2 || a.length===3)) { const child=runServer(...a); child.on('error',reportError); child.on('exit',(code,signal)=>{process.exitCode=code ?? (signal?1:0)}); }
 else if(!cmd || cmd==='help' || cmd==='--help') console.log(usage);
 else {console.error(usage);process.exitCode=2}
 if(result!==undefined) console.log(JSON.stringify(result,null,2));
} catch(e) {reportError(e)}


