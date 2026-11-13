import fs from 'node:fs/promises';
import { hash } from './importers.mjs';
import { validateScope } from './metrics.mjs';
import { parseModelJson,validateNarrative } from './contract.mjs';

const compact=m=>({id:m.id,actor:m.actor,time:new Date(m.ts).toISOString(),type:m.type,origin:m.origin,text:m.text.slice(0,1400),truncated:m.text.length>1400});
export function narrativeInput(report,messages,{maxChars=33000}={}){
  const byId=new Map(messages.map(m=>[m.id,m])),active=report.events.filter(e=>!['dismissed','merged'].includes(e.status)),findings=report.findings||[],selectedFindings=[];
  const groups=new Map();for(const f of findings){const m=byId.get(f.evidenceIds[0]),key=[f.kind,f.actor,m?new Date(m.ts).toISOString().slice(0,7):''].join(':');if(!groups.has(key))groups.set(key,[]);groups.get(key).push(f);}
  const buckets=[...groups.values()];for(let round=0;selectedFindings.length<140;round++){let added=0;for(const bucket of buckets){if(bucket[round]){selectedFindings.push(bucket[round]);added++;if(selectedFindings.length>=140)break;}}if(!added)break;}
  const eventGroups=new Map();for(const e of active){const key=e.kind+':'+e.actor;if(!eventGroups.has(key))eventGroups.set(key,[]);eventGroups.get(key).push(e);}
  const selectedEvents=[];for(let i=0;i<6;i++)for(const es of eventGroups.values()){const e=es[Math.min(es.length-1,Math.floor(i*es.length/6))];if(e&&!selectedEvents.includes(e))selectedEvents.push(e);}
  const wanted=new Set([...selectedFindings.flatMap(f=>f.evidenceIds),...selectedEvents.flatMap(e=>[...e.messageIds,...e.relatedIds])]);
  // Keep source evidence balanced and bounded. Original full counts are separate.
  const chosen=[];let chars=0;
  for(const actor of ['self','peer']){const candidates=messages.filter(m=>m.actor===actor&&!m.system&&!m.recalled);for(const m of [candidates[0],candidates.at(-1)].filter(Boolean)){if(chosen.some(x=>x.id===m.id))continue;chosen.push(m);chars+=m.text.slice(0,1400).length;}}
  const protectedIds=new Set(chosen.map(m=>m.id));
  for(const id of wanted){const m=byId.get(id);if(!m||chosen.some(x=>x.id===id))continue;const cost=m.text.slice(0,1400).length+100;if(chosen.length>=180||chars+cost>65000)break;chosen.push(m);chars+=cost;}
  const allowed=new Set(chosen.map(m=>m.id));
  const safeFindings=selectedFindings.filter(f=>f.evidenceIds.some(id=>allowed.has(id))).map(f=>({...f,evidenceIds:f.evidenceIds.filter(id=>allowed.has(id))}));
  const safeEvents=selectedEvents.filter(e=>e.messageIds.some(id=>allowed.has(id))).map(e=>({...e,messageIds:e.messageIds.filter(id=>allowed.has(id)),relatedIds:e.relatedIds.filter(id=>allowed.has(id))}));
  const trim=s=>{const {segments,...rest}=s;return rest;};
  const span=rows=>rows.length<=16?rows:[...rows.slice(0,8),...rows.slice(-8)],{openerEvents,hours,gapSensitivity,...stats}=report.statistics;
  const semantic={...report.semantic,monthly:span(report.semantic.monthly||[])};
  const content={statistics:{...stats,monthly:span(stats.monthly||[])},quality:report.quality,behavior:{...report.behavior,rhythm:trim(report.behavior.rhythm)},semantic,responseQuality:report.responseQuality,
    findings:safeFindings.map(f=>({...f,detail:f.detail.slice(0,400)})),events:safeEvents.map(e=>({id:e.id,kind:e.kind,actor:e.actor,spontaneity:e.spontaneity,replyQuality:e.replyQuality,responsePatterns:e.responsePatterns,messageIds:e.messageIds.slice(0,10),relatedIds:e.relatedIds.slice(0,10),topic:e.topic,reason:e.reason.slice(0,200),status:e.status})),messages:chosen.map(compact),
    coverage:{eligibleMessages:messages.length,selectedEvidence:chosen.length,findings:findings.length,selectedFindings:safeFindings.length,inputChars:0,eventsComplete:report.analysis.eventsComplete===true||report.analysis.status==='completed',note:'计数覆盖所选范围；文字使用分期线索与有界原文摘要；时间序列过长时提供首尾窗口。'}};
  for(const actor of ['self','peer']){const {examples,...profile}=content.behavior.style[actor];content.behavior.style[actor]=profile;}
  while(JSON.stringify(content).length>maxChars-32){
    if(content.findings.length>12){content.findings.splice(Math.floor(content.findings.length/2),1);continue;}
    if(content.events.length>10){content.events.splice(Math.floor(content.events.length/2),1);continue;}
    const removable=content.messages.map((m,i)=>protectedIds.has(m.id)?-1:i).filter(i=>i>=0);
    if(removable.length){content.messages.splice(removable[Math.floor(removable.length/2)],1);const keep=new Set(content.messages.map(m=>m.id));content.findings=content.findings.filter(f=>f.evidenceIds.every(id=>keep.has(id)));content.events=content.events.filter(e=>e.messageIds.every(id=>keep.has(id))&&e.relatedIds.every(id=>keep.has(id)));continue;}
    if(content.findings.length){content.findings.pop();continue;}if(content.events.length){content.events.pop();continue;}
    const long=content.messages.find(m=>m.text.length>200);if(long){long.text=long.text.slice(0,200);long.truncated=true;continue;}break;
  }
  content.coverage.selectedEvidence=content.messages.length;content.coverage.selectedFindings=content.findings.length;content.coverage.inputChars=JSON.stringify(content).length;
  content.coverage.inputChars=JSON.stringify(content).length;
  const finalIds=new Set(content.messages.map(m=>m.id));return {messages:chosen.filter(m=>finalIds.has(m.id)),content};
}
export async function generateNarrative(store,analysisId,{provider={},model,check=()=>{},progress=()=>{}}={}){
  const report=store.report(analysisId),a=report.analysis;
  if(!a.eventsComplete&&!(a.status==='completed'&&a.completedBatches===a.batches))throw new Error('事件分析尚未完整完成，请先重试分析任务。');
  const messages=store.messages(a.datasetId,validateScope(a.scope),a.version),input=narrativeInput(report,messages,{maxChars:Math.max(12000,Math.min(48000,(provider.batchChars||11000)*3))}),prompt=await fs.readFile(new URL('./report-prompt.md',import.meta.url),'utf8');
  if(!input.messages.length)throw new Error('所选范围没有可引用的聊天原文。');
  const providerStamp={mode:provider.mode||a.model.mode,model:provider.mode==='dsh'?[provider.dshProvider,provider.dshModel].filter(Boolean).join('/'):provider.model||a.model.model,baseUrl:provider.baseUrl||'',cacheTag:provider.cacheTag||'',maxTokens:provider.maxTokens||8192};
  const key=hash(['narrative-v2',providerStamp,prompt,input.content]);
  check();progress({stage:'report',message:'正在生成综合AI报告',analysisId,progress:96});
  let parsed=store.cache(key);if(!parsed)parsed=parseModelJson(await model(prompt+'\nDATA_JSON\n'+JSON.stringify(input.content)));
  const narrative=validateNarrative(parsed,input.messages);check();
  const next={...store.analysis(analysisId),narrative,narrativeInputHash:report.inputHash,narrativeCoverage:input.content.coverage,narrativeModel:providerStamp,narrativePromptHash:hash(prompt),reportGeneratedAt:new Date().toISOString()};
  store.transaction(()=>{store.cache(key,parsed);store.saveAnalysis(next);});return {analysisId,reportGenerated:true};
}
