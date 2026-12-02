import { dict } from './strings.js';
import { technical, diagnosis, findingText } from './translation.js';
const $ = id => document.getElementById(id);
const token = location.hash.slice(1) || sessionStorage.mstToken;
if (location.hash) sessionStorage.mstToken = token;
history.replaceState(null,'',location.pathname);
let lang = Object.hasOwn(dict,localStorage.lang) ? localStorage.lang : 'tr';
let lastInspection, lastDiagnosis;
$('language').value = lang;
document.body.classList.toggle('light',localStorage.theme==='light');
function t(key) {return dict[lang][key] || key;}
function translate() {
 document.documentElement.lang=lang;
 for (const [attribute,target] of [['i','textContent'],['placeholder','placeholder'],['empty','data-empty-text'],['aria','aria-label'],['title','title']]) {
  document.querySelectorAll('[data-'+attribute+']').forEach(element=>{
   const value=t(element.dataset[attribute]);
   if (target==='textContent') element.textContent=value;
   else element.setAttribute(target,value);
  });
 }
 document.querySelectorAll('[data-page]').forEach(button=>{
  button.setAttribute('aria-label',button.querySelector('[data-i]').textContent);
 });
}
translate();
api('language',{language:lang}).catch(()=>{});
$('language').onchange=()=>{
 lang=$('language').value;
 localStorage.lang=lang;
 translate();
 api('language',{language:lang}).catch(()=>{});
 if(lastInspection)render(lastInspection);
 if(lastDiagnosis)renderDoctor(lastDiagnosis);
 if($('propertyHistory').textContent)run(renderHistory);
};
$('theme').onclick=()=>{
 document.body.classList.toggle('light');
 localStorage.theme=document.body.classList.contains('light')?'light':'dark';
};
async function api(action,data={}) {
 let response;
 try {
  response=await fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-mst-token':token},body:JSON.stringify({action,data})});
 } catch {throw Error(t('sessionError'));}
 if(response.status===403)throw Error(t('sessionError'));
 const payload=await response.json();
 if(payload.error)throw Object.assign(Error(payload.error),{code:payload.code});
 return payload.result;
}
function message(value){$('notice').textContent=value||'';}
async function run(fn){try{message('');await fn();}catch(error){message(t('error')+' · '+technical(error.message,lang,error.code));}}
function list(id,items) {
 const element=$(id);
 element.replaceChildren();
 for(const value of items){
  const row=document.createElement('div');
  row.textContent=value;
  element.append(row);
 }
}
function render(x) {
 lastInspection=x;
 const type=x.type==='Unknown'?t('typeUnknown'):x.type==='Vanilla or unknown'?t('typeVanilla'):x.type;
 const evidence=x.environment.evidence.map(e=>t(e.field)+' · '+(e.value||t('valueUnknown'))+' ('+e.source+')');
 const conflicts=x.environment.conflicts.map(c=>'⚠ '+t('evidenceConflict')+' · '+t(c.field)+' · '+c.values.join(', '));
 $('serverType').textContent=[type,t('unknown'),...evidence,...conflicts].join(' | ');
 const currentJar=$('jar').value;
 $('jar').replaceChildren(...x.jars.map(j=>{const option=document.createElement('option');option.textContent=j;return option;}));
 if(x.jars.includes(currentJar))$('jar').value=currentJar;
 list('inventory',x.items.map(i=>[`${i.folder} / ${i.file}`,
  i.meta?[i.meta.id,i.meta.version==='unknown'?t('valueUnknown'):i.meta.version,i.meta.nestedIn].filter(Boolean).join(' '):null,
  i.error?technical(i.error,lang):null].filter(Boolean).join(' · ')));
 for (const [index,item] of x.items.entries()) {
 const row=$('inventory').children[index];
 if(!row||!item.meta?.sha512||item.meta.nestedIn)continue;
 const button=document.createElement('button');
 button.textContent='Modrinth SHA-512';
 button.onclick=()=>run(async()=>{
  const match=await api('match-hash',{hash:item.meta.sha512});
  message(match ? [match.project,match.version,match.loaders?.join(', '),match.minecraft?.join(', ')].join(' · ') : t('noHashMatch'));
 });
 row.append(' ',button);
 }
 const findings=x.findings.map(item=>[
  t(item.severity),item.mod||item.file,item.dependency,
  item.range!==undefined?t('requirement')+' · '+JSON.stringify(item.range):null,
  item.version?t('observed')+' · '+item.version:null,findingText(item,lang),
  ...(item.evidence||[]).map(e=>(e.value||t('valueUnknown'))+' ('+e.source+')'),
 ].filter(Boolean).join(' | '));
 list('findings', findings.length?findings:[t('none')]);
}
async function renderHistory() {
 const entries = await api('property-history');
 const container = $('propertyHistory');
 container.replaceChildren();
 if (!entries.length) { container.textContent = t('historyEmpty'); return; }
 for (const entry of entries) {
  const row = document.createElement('div');
  row.textContent = new Date(entry.at).toLocaleString(lang)+' · '+entry.key+(entry.reverses?' · '+t('undoRecorded'):'')+' ';
  const button = document.createElement('button');
  button.textContent = t('undoChange');
  button.disabled = !entry.canUndo;
  if (button.disabled) button.title = t('undoUnavailable');
  button.onclick = ()=>run(async()=>{
   if (!confirm(t('confirmUndo')+'\n'+entry.key)) return;
   const result = await api('property-undo',{id:entry.id,confirmed:true});
   await renderHistory();
   message(result.backup);
  });
  row.append(button);
  container.append(row);
 }
}
function renderMaintenance(container, result, action, confirmation, applied = ()=>container.replaceChildren()) {
 container.replaceChildren();
 if (result.reason) { container.textContent = t(result.reason); return; }
 const change = result.key+' · '+result.current+' → '+result.proposed;
 container.append(change+' ');
 const apply = document.createElement('button');
 apply.textContent = t('tuningApply');
 apply.onclick = ()=>run(async()=>{
  if (!confirm(t(confirmation)+'\n'+change)) return;
  const response = await api(action,{key:result.key,ticket:result.ticket,confirmed:true});
  if (response.reason) { container.textContent = t(response.reason); return; }
  applied();
  message(response.backup);
 });
 container.append(apply);
}
$('tuningPreview').onclick=()=>run(async()=>renderMaintenance(
 $('tuningResults'),await api('tuning-preview'),'tuning-apply','tuningConfirm'
));
$('repairPreview').onclick=()=>run(async()=>{
 const repairs = await api('repair-preview');
 const container = $('repairResults');
 container.replaceChildren();
 if (!repairs.length) {container.textContent=t('repairEmpty');return;}
 for(const repair of repairs) {
  const row = document.createElement('div');
  renderMaintenance(row,repair,'repair-apply','repairConfirm',()=>container.replaceChildren());
  container.append(row);
 }
});
$('historyRefresh').onclick=()=>run(renderHistory);
$('propertySave').onclick=()=>run(async()=>{if(confirm(t('confirmProperty')+'\n'+$('propertyKey').value+' = '+$('propertyValue').value)){const result=await api('property',{key:$('propertyKey').value,value:$('propertyValue').value});await renderHistory();message(result.backup);}});$('browse').onclick=()=>run(async()=>{let x=await api('choose');if(x.path)$('folder').value=x.path});$('select').onclick=()=>run(async()=>{render(await api('select',{path:$('folder').value}));$('selected').removeAttribute('data-i');$('selected').textContent=$('folder').value;$('propertyHistory').replaceChildren();$('tuningResults').replaceChildren();$('repairResults').replaceChildren()});$('inspect').onclick=()=>run(async()=>render(await api('inspect')));$('analyze').onclick=()=>run(async()=>{let x=await api('analyze');renderDoctor(x)});function renderDoctor(report){
 lastDiagnosis=report;
 const rows=report.findings.map(item=>{
  const [cause,solution]=diagnosis(item,lang);
  return [t('confidence')+' · '+t(item.confidence),cause,solution,...item.evidence.map(e=>t('line')+' '+e.line+' · '+e.text)].join(' | ');
 });
 list('diagnostics',rows.length?rows:[t('none')]);
} $('analyzefile').onclick=()=>run(async()=>renderDoctor(await api('analyze-file',{path:$('logpath').value})));$('restart').onclick=()=>run(()=>api('restart',{jar:$('jar').value}));$('start').onclick=()=>run(()=>api('start',{jar:$('jar').value}));$('stop').onclick=()=>run(()=>api('stop'));$('send').onclick=()=>run(async()=>{await api('command',{command:$('command').value});$('command').value=''});$('backup').onclick=()=>run(async()=>message((await api('backup',{destination:$('destination').value})).path));$('restore').onclick=()=>run(async()=>message((await api('restore',{source:$('source').value,destination:$('destination').value})).path));$('versions').onclick=()=>run(async()=>{let a=await api('versions',{project:$('query').value,loader:$('loader').value,minecraft:$('mcversion').value});list('results',a.length?a.map(x=>x.version+' · '+x.loader+' · '+x.minecraft+' · '+x.projectUrl):[t('none')])});$('search').onclick=()=>run(async()=>list('results',(await api('search',{query:$('query').value})).map(x=>x.title+' · '+x.project_type+' — '+x.description)));
function renderSpark(sample, running) {
 const number = new Intl.NumberFormat(lang,{maximumFractionDigits:2});
 for (const [id, key] of [['sparkTps','tps1m'],['sparkMedian','medianMspt1m'],['sparkP95','p95Mspt1m']]) {
  $(id).textContent = sample?.[key] == null ? '—' : number.format(sample[key]);
 }
 $('sparkMeasure').disabled = !running || sample?.status === 'sampling';
 $('sparkState').textContent = sample?.status === 'sampling' ? t('sparkWaiting')
  : sample?.status === 'unavailable' ? t('sparkMissing')
  : sample?.measuredAt ? 'spark · '+new Date(sample.measuredAt).toLocaleTimeString(lang) : t('sparkHint');
}
$('sparkMeasure').onclick=()=>run(async()=>{await api('spark-measure');renderSpark({status:'sampling'},true)});
$('aiEnabled').onchange=()=>{$('aiFields').disabled=!$('aiEnabled').checked};
$('aiForm').onsubmit=event=>{
 event.preventDefault();
 if (!$('aiEnabled').checked || $('aiSend').disabled) return;
 run(async()=>{
  $('aiAnswer').textContent='';
  $('aiWait').textContent=t('aiWait');
  $('aiSend').disabled=true;
  try{
   const response=await api('ai-advice',{enabled:true,model:$('aiModel').value.trim(),prompt:$('aiPrompt').value,language:lang});
   if($('aiEnabled').checked)$('aiAnswer').textContent=response.answer;
  }finally{
   $('aiWait').textContent='';
   $('aiSend').disabled=false;
  }
 });
};
function runRemote(action, operation) {
 return run(async()=>{
  const data = {
   host:$('sshHost').value.trim(),user:$('sshUser').value.trim(),port:$('sshPort').valueAsNumber,
   knownHostsFile:$('sshKnownHosts').value,identityFile:$('sshIdentity').value,remotePath:$('remotePath').value,localPath:$('remoteLocalPath').value,service:$('service').value.trim(),operation
  };
  if (action !== 'remote-list' && operation !== 'status') {
   const target = data.user+'@'+data.host+':'+data.port;
   const detail = operation ? t(operation)+' · '+data.service : data.remotePath+' · '+data.localPath;
   if (!confirm(t('remoteConfirm')+'\n'+target+'\n'+detail)) return;
   data.confirmed = true;
  }
  $('remoteOutput').textContent = '';
  const result = await api(action,data);
  $('remoteOutput').textContent = result.output || result.path || t('remoteDone');
 });
}
$('remoteList').onclick=()=>runRemote('remote-list');
$('remoteDownload').onclick=()=>runRemote('remote-download');
$('remoteUpload').onclick=()=>runRemote('remote-upload');
for(const operation of ['status','start','stop','restart']){
 const id = 'remote'+operation[0].toUpperCase()+operation.slice(1);
 $(id).onclick=()=>runRemote('remote-service',operation);
}
let scheduleFolder;
function renderSchedule(status) {
 const plan = status.backupSchedule;
 if (scheduleFolder !== status.selected) {
  scheduleFolder = status.selected;
  $('scheduleDestination').value = plan?.destination ?? '';
  $('scheduleMinutes').value = plan?.minutes ?? 1440;
  $('scheduleManaged').checked = Boolean(plan?.active);
 }
 $('scheduleSave').disabled = !status.selected;
 $('scheduleDisable').disabled = !plan?.active;
 const details = [];
 if (plan?.active) details.push(status.backupDeferred ? t('scheduleDeferred') : t('scheduleNext')+' · '+new Date(plan.nextAt).toLocaleString(lang));
 else details.push(t('scheduleOff'));
 if (plan?.lastBackup) details.push(t('scheduleLast')+' · '+plan.lastBackup);
 if (plan?.error) details.push(t('error')+' · '+technical(plan.error,lang));
 const state = $('scheduleState');
 if (state.textContent !== details.join('')) list('scheduleState',details);
}
$('scheduleForm').onsubmit=event=>{
 event.preventDefault();
 run(async()=>{
  const backupSchedule = await api('schedule-save',{
   destination:$('scheduleDestination').value,minutes:$('scheduleMinutes').valueAsNumber,managedOnly:$('scheduleManaged').checked
  });
  renderSchedule({selected:scheduleFolder,backupSchedule});
 });
};
$('scheduleDisable').onclick=()=>run(async()=>{await api('schedule-disable');$('scheduleManaged').checked=false;renderSchedule({selected:scheduleFolder})});
async function poll(){try{let s=await api('status');renderSpark(s.tickMetrics,s.running);renderSchedule(s);$('status').textContent=s.running?t('running'):t('stopped');$('statusFooter').textContent=$('status').textContent;$('overviewStatus').textContent=$('status').textContent;document.querySelector('.status-dot').classList.toggle('running',s.running);$('cpu').textContent=s.usage.cpu+'%';$('ram').textContent=s.usage.ram+'%';$('processCpu').textContent=s.processUsage?Math.round(s.processUsage.cpu)+'%':'—';$('processRam').textContent=s.processUsage?(s.processUsage.memory/1048576).toFixed(0)+' MiB':'—';$('overviewCpu').textContent=$('processCpu').textContent;$('overviewRam').textContent=$('processRam').textContent;$('appmemory').textContent=t('appmemory')+': '+Math.round(s.appMemory/1048576)+' MiB';$('console').textContent=s.lines.map(line=>technical(line,lang)).join('\n')}catch{}setTimeout(poll,3000)}poll();


for(const button of document.querySelectorAll('[data-page]'))button.addEventListener('click',()=>{document.querySelectorAll('[data-page]').forEach(item=>item.classList.toggle('active',item===button));document.querySelectorAll('[data-view]').forEach(page=>page.hidden=page.dataset.view!==button.dataset.page);$('main').scrollTop=0});
$('collapse').onclick=()=>{$('shell').classList.toggle('collapsed');$('collapse').textContent=$('shell').classList.contains('collapsed')?'›':'‹'};
