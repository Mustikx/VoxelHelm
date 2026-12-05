import http from 'node:http'; import { promises as fs } from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { spawn,execFile } from 'node:child_process'; import { randomBytes } from 'node:crypto'; import { fileURLToPath } from 'node:url';
import { getProcessUsage } from './metrics.js';
import { createSparkSampler } from './spark.js';
import { createBackupSchedule } from './scheduler.js';
import { propertyTransactions } from './transactions.js';
import { tuningChange, repairDistances } from './tuning.js';
import { remoteOperation } from './remote.js';
import { aiAdvice } from './ai.js';
import { compatibleVersions,versionByHash } from './modrinth.js';
import { resolveJava } from './environment.js';
import { diagnoseFile,redact } from './doctor.js';
import { backup,restore,searchModrinth,updateProperty,readPropertyFile } from './core.js'; import { inspectServer,extendedAnalysis } from './inspect.js';
const here=path.dirname(fileURLToPath(import.meta.url)), token=randomBytes(24).toString('hex'); let selected=null, child=null, lines=[], started=null, stopping=false; let prev=os.cpus().map(c=>c.times);
function systemUsage(){const cpus=os.cpus();let idle=0,total=0;cpus.forEach((c,i)=>{let a=c.times,b=prev[i]||a;idle+=a.idle-b.idle;total+=Object.keys(a).reduce((s,k)=>s+a[k]-b[k],0)});prev=cpus.map(c=>c.times);return {cpu:total?Math.round(100*(1-idle/total)):0,ram:Math.round(100*(1-os.freemem()/os.totalmem()))};}
const spark = createSparkSampler();
const stateRoot = path.join(os.homedir(), '.mineserver-toolkit');
const schedule = createBackupSchedule(path.join(stateRoot, 'schedules'));
const transactions = () => propertyTransactions(path.join(stateRoot, 'transactions'), selected);
let pending=''; function append(x){pending+=String(x);const parts=pending.split(/\r?\n/);pending=parts.pop();if(pending.length>65536){parts.push(pending.slice(0,65536));pending=''}lines.push(...parts.map(redact));if(lines.length>1000)lines=lines.slice(-1000)}
let sparkPending = '';
function appendServerOutput(proc, chunk) {
 if (child !== proc) return;
 append(chunk);
 const rows = (sparkPending + chunk).split(/\r?\n/);
 sparkPending = rows.pop().slice(-8192);
 for (const row of rows) spark.consume(row);
}
function cleanName(n){if(typeof n!=='string'||path.basename(n)!==n||!n.toLowerCase().endsWith('.jar'))throw Error('Invalid JAR filename');return n}
async function writeServerCommand(process, command) {
 if (!process?.stdin?.writable) throw Error('Server is not running');
 await new Promise((resolve, reject) => {
  process.stdin.write(command + '\n', error => error ? reject(error) : resolve());
 });
}
let mutationInProgress = false;
let aiPending = false;
let interfaceLanguage = 'tr';
const remoteActions = ['remote-list','remote-upload','remote-download','remote-service'];
async function apiImpl(action,data){
 if(action==='language'){
  if(['tr','en','ru'].includes(data.language))interfaceLanguage=data.language;
  return {language:interfaceLanguage};
 }
 if(action==='select'){if(child)throw Error('Stop the managed server before switching folders');let d=data.path;if(typeof d!=='string'||!path.isAbsolute(d))throw Error('Choose an absolute folder path');d=await fs.realpath(d);if(!(await fs.stat(d)).isDirectory())throw Error('Not a directory');let result=await inspectServer(d);await schedule.select(d);if(selected!==d){spark.reset();lines=[];pending='';started=null}selected=d;return result}
 if(action==='choose'){if(process.platform!=='win32')throw Error('Folder chooser is available on Windows; enter the path on other systems');return new Promise((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-STA','-Command',"Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; if($d.ShowDialog() -eq 'OK') { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Console]::Write($d.SelectedPath) }"],{timeout:120000,encoding:'utf8',windowsHide:true},(e,out)=>e?reject(e):resolve({path:out}))) }
 if(action==='status'){const processAtStart=child;const processUsage=processAtStart?.pid?await getProcessUsage(processAtStart.pid):null;return {selected,running:!!child,started,lines:lines.slice(-250),usage:systemUsage(),processUsage:child===processAtStart?processUsage:null,tickMetrics:child?spark.read():null,backupSchedule:schedule.status(),backupDeferred:!!child&&!!schedule.due(),appMemory:process.memoryUsage().rss};}
 if(action==='match-hash')return versionByHash(data.hash);
 if(action==='versions')return compatibleVersions(data.project,data.loader,data.minecraft);
 if(action==='search')return searchModrinth(String(data.query||'').slice(0,100));
 if(action==='ai-advice'){
  if(aiPending)throw Error('An AI request is already in progress');
  aiPending=true;
  try{return await aiAdvice(data);}finally{aiPending=false;}
 }
 if(remoteActions.includes(action))return remoteOperation(action,data);
 if(!selected)throw Error('Select a server folder first');
 if(action==='inspect')return inspectServer(selected);
 if(action==='tuning-preview')return tuningChange(selected,spark.read());
 if(action==='tuning-apply'){
  if(child)throw Error('Stop the managed server before applying the recommendation');
  if(typeof data.ticket!=='string'||data.confirmed!==true)throw Error('Preview and confirm the recommendation');
  return tuningChange(selected,spark.read(),{approval:data.ticket,record:transactions().record});
 }
 if(action==='repair-preview')return repairDistances(selected);
 if(action==='repair-apply'){
  if(child)throw Error('Stop the managed server before repairing properties');
  if(typeof data.ticket!=='string'||data.confirmed!==true)throw Error('Preview and confirm the repair');
  return repairDistances(selected,{key:data.key,approval:data.ticket,record:transactions().record});
 }
 if(action==='schedule-save')return schedule.configure(data);
 if(action==='schedule-disable'){await schedule.disable();return {ok:true};}
 if(action==='property-history')return transactions().history();
 if(action==='properties-read'){
  const file=path.join(selected,'server.properties');
  try{
   const {contents}=await readPropertyFile(file);
   const entries=[];
   for(const raw of contents.toString('utf8').split(/\r\n|\n|\r/)){
    const line=raw.trimStart();
    if(!line||line[0]==='#'||line[0]==='!'||/(?<!\\)(?:\\\\)*\\$/.test(raw))continue;
    const match=/^([^=: \t\f]+)[ \t\f]*[=:][ \t\f]*(.*)$/.exec(line);
    if(match)entries.push({key:match[1],value:match[2]});
   }
   return {exists:true,entries};
  }catch(error){
   if(error.code==='ENOENT')return {exists:false,entries:[]};
   throw error;
  }
 }
 if(action==='property-undo'){
  if (child) throw Error('Stop the managed server before undoing a change');
  if (data.confirmed !== true) throw Error('Confirm the rollback first');
  return { backup: await transactions().undo(data.id) };
 }
 if(action==='property'){
  if(child)throw Error('Stop the managed server before editing properties');
  const key = String(data.key||'');
  return {backup:await updateProperty(path.join(selected,'server.properties'),key,String(data.value??''),transactions().record(key))};
 }
 if(action==='analyze'){let p=path.join(selected,'logs','latest.log');return diagnoseFile(p)}
 if(action==='analyze-file'){if(typeof data.path!=='string'||!path.isAbsolute(data.path))throw Error('Enter an absolute log or crash report path');return diagnoseFile(data.path)}
 if(action==='start'){if(child)throw Error('Server is already running');let jar=cleanName(data.jar);let st=await fs.lstat(path.join(selected,jar));if(!st.isFile()||st.isSymbolicLink())throw Error('JAR must be a regular file');let java=await resolveJava();if(!java||/\.(?:cmd|bat)$/i.test(java))throw Error('Java executable not found');let proc=spawn(java,['-jar',jar,'nogui'],{cwd:selected,stdio:['pipe','pipe','pipe'],shell:false}); child=proc;started=new Date().toISOString();stopping=false;spark.reset();sparkPending='';proc.stdout.on('data',chunk=>appendServerOutput(proc,chunk));proc.stderr.on('data',append);proc.stdin.on('error',e=>append('Console input error: '+e.message+'\n'));proc.on('error',e=>{append('Launch error: '+e.message+'\n');if(child===proc)child=null});proc.on('exit',(code,signal)=>{append('Server exited: '+code+' '+(signal||'')+'\n');if(!stopping)append('Unexpected server exit.\n');if(child===proc)child=null});return {ok:true}}
 if(action==='spark-measure'){
  if(!child || stopping) throw Error('Start the managed server before measuring ticks');
  spark.request();
  try {await writeServerCommand(child,'spark tps');}
  catch(error) {spark.reset();throw error;}
  return {ok:true};
 }
 if(action==='restart'){if(!child||!child.stdin.writable)throw Error('Server is not running');const jar=cleanName(data.jar);const previous=child;stopping=true;const exited=new Promise(resolve=>previous.once('exit',resolve));await writeServerCommand(previous,'stop');let timer;await Promise.race([exited,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Server did not stop within 60 seconds; restart cancelled')),60000)})]).finally(()=>clearTimeout(timer));return apiImpl('start',{jar});}
 if(action==='command'){if(!child||!child.stdin.writable)throw Error('Server is not running');let cmd=String(data.command||'');if(!cmd||/[\r\n]/.test(cmd)||cmd.length>1000)throw Error('Invalid command');await writeServerCommand(child,cmd);if(cmd.trim()==='stop')stopping=true;return {ok:true}}
 if(action==='stop'){if(!child||!child.stdin.writable)throw Error('Server is not running');await writeServerCommand(child,'stop');stopping=true;return {ok:true}}
 if(action==='backup'||action==='restore'){if(action==='restore' && (typeof data.source!=='string'||!path.isAbsolute(data.source)))throw Error('Enter an absolute backup source');if(child)throw Error('Stop the managed server before copying');if(typeof data.destination!=='string'||!path.isAbsolute(data.destination))throw Error('Enter an absolute new destination path');return {path:action==='backup'?await backup(selected,data.destination):await restore(data.source,data.destination)}}
 throw Error('Unknown action');
}
async function api(action,data) {
 const exclusive = ['select','start','restart','stop','backup','restore','property','property-undo','schedule-save','schedule-disable','tuning-apply','repair-apply',...remoteActions].includes(action);
 if (!exclusive) return apiImpl(action,data);
 if (mutationInProgress) throw Error('Another server operation is in progress');
 mutationInProgress = true;
 try { return await apiImpl(action,data); } finally { mutationInProgress = false; }
}
const scheduleTimer = setInterval(async () => {
 if (!selected || child || mutationInProgress || !schedule.due()) return;
 mutationInProgress = true;
 try { await schedule.run(); }
 catch (error) { console.error('Could not persist backup schedule:', error.message); }
 finally { mutationInProgress = false; }
}, 1000);
scheduleTimer.unref();
export const hasRunningServer=()=>!!child || mutationInProgress;
export const getInterfaceLanguage=()=>interfaceLanguage;
export { token };
export const server=http.createServer(async(req,res)=>{res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");res.setHeader('Cache-Control','no-store');try{
 const u=new URL(req.url,'http://127.0.0.1');if(req.headers.host!==`127.0.0.1:${server.address().port}`){res.writeHead(403);res.end();return}if(req.method==='GET'&&['/','/app.js','/strings.js','/translation.js','/style.css'].includes(u.pathname)){let file=u.pathname==='/'?'index.html':u.pathname.slice(1);res.setHeader('Content-Type',file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8');res.end(await fs.readFile(path.join(here,'ui',file)));return}
 if(req.method!=='POST'||u.pathname!=='/api'||req.headers['x-mst-token']!==token || req.headers.origin!==`http://127.0.0.1:${server.address().port}`) {res.writeHead(403);res.end();return}
 let chunks=[],size=0;for await(const c of req){size+=c.length;if(size>16384)throw Error('Request too large');chunks.push(c)}let input=JSON.parse(Buffer.concat(chunks).toString());let result=await api(input.action,input.data||{});res.setHeader('Content-Type','application/json');res.end(JSON.stringify({result}));
 }catch(e){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.message,code:e.code}))}});
server.listen(0,'127.0.0.1',()=>{
 if(process.versions.electron)return;
 const url=`http://127.0.0.1:${server.address().port}/#${token}`;
 console.log('MineServer Toolkit: '+url);
 if(process.argv.includes('--open')){
  if(process.platform==='win32')execFile('rundll32.exe',['url.dll,FileProtocolHandler',url]);
  else if(process.platform==='darwin')execFile('open',[url]);
  else execFile('xdg-open',[url]);
 }
});
server.once('close',()=>clearInterval(scheduleTimer));
process.on('SIGINT',()=>{if(hasRunningServer()){console.log('Wait for the operation to finish and stop the server before closing.');return}server.close()});

