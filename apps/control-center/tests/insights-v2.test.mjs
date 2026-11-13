import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Readable } from 'node:stream';
import { behaviorMetrics,replyQualityMetrics } from '../../../packages/chat-insights/behavior.mjs';
import { validateScope } from '../../../packages/chat-insights/metrics.mjs';
import { loadExport } from '../../../packages/chat-insights/importers.mjs';
import { validateEvent,validateFinding,validateNarrative } from '../../../packages/chat-insights/contract.mjs';
import { InsightStore } from '../../../packages/chat-insights/store.mjs';
import { analyze,questionPrompt } from '../../../packages/chat-insights/pipeline.mjs';
import { generateNarrative,narrativeInput } from '../../../packages/chat-insights/narrative.mjs';
import { InsightUploads,uploadPath } from '../server/insights-uploads.mjs';
import { maskedApiKey } from '../server/chat-insights.mjs';
import { startServer } from '../server/index.mjs';
import { markdownReport,htmlReport } from '../../../packages/chat-insights/report.mjs';
const BASE=Date.parse('2026-10-01T08:00:00+08:00');
const m=(id,actor,text,min=0,type='text',origin='typed')=>({id,actor,actorId:actor==='self'?'a':'b',text,type,origin,ts:BASE+min*60000,source:{file:'synthetic',row:1},hasStableId:true});
const doc=rows=>({chatlab:{version:'0.0.2'},meta:{platform:'qq',type:'private',ownerId:'a',name:'synthetic'},messages:rows.map(m=>({sender:m.actorId,content:m.text,type:0,timestamp:m.ts,platformMessageId:m.id}))});
function narrative(ids=['1','2']){return {overview:{text:'结合可见内容观察双方互动。',evidenceIds:ids},styles:{self:{text:'本方表达观察。',evidenceIds:[ids[0]]},peer:{text:'对方表达观察。',evidenceIds:[ids[1]]},comparison:{text:'存在不同表达方式。',evidenceIds:ids}},sections:[{dimension:'response',text:'结合上下文判断回应。',evidenceIds:ids}],caveats:['仅根据导出范围。']};}
async function fixture(){const root=await fs.mkdtemp(path.join(os.tmpdir(),'insights-v2-test-')),store=new InsightStore(path.join(root,'db.sqlite'));return {root,store,async import(rows){const file=path.join(root,'chat.json');await fs.writeFile(file,JSON.stringify(doc(rows)));return store.importData(await loadExport(file,[root]));},async close(){store.close();await fs.rm(root,{recursive:true,force:true});}};}
async function wait(manager,id){for(let i=0;i<600;i++){const j=manager.jobs.get(id);if(['completed','failed','cancelled','interrupted'].includes(j?.status))return j;await new Promise(r=>setTimeout(r,20));}throw new Error('job timeout');}

test('style comparison separates typed length, ASR, media, emoji and punctuation denominators',()=>{
  const rows=[m('1','self','你好？'),m('2','self','x'.repeat(60)),m('3','peer','👍','1'),m('4','peer','转写较长文字',2,'audio','local_asr'),m('5','peer','',3,'image')],b=behaviorMetrics(rows);
  assert.equal(b.style.self.typedTextMessages,2);assert.equal(b.style.self.meanChars,31.5);assert.equal(b.style.self.shortTextRate.percent,50);assert.equal(b.style.self.questionMarkRate.denominator,2);assert.equal(b.style.peer.typedTextMessages,1);assert.equal(b.style.peer.transcripts,1);assert.equal(b.style.peer.emojiOnlyMessages,1);assert.equal(b.style.peer.mediaRate.denominator,3);
});
test('messages-before-reply spans long silences, reports delayed followups and censors only the visible tail',()=>{
  const rows=[m('0','peer','开头'),m('1','self','一',1),m('2','self','二',2),m('3','self','还在吗',1000),m('4','peer','回答',2000),m('5','peer','补充',2001),m('6','self','后续',2002),m('7','self','又说',3000)];
  const b=behaviorMetrics(rows,validateScope({followupMinutes:30}));assert.equal(b.rhythm.self.meanMessagesBeforeReply,3);assert.equal(b.rhythm.peer.meanMessagesBeforeReply,2);assert.equal(b.rhythm.self.followupBursts,2);assert.equal(b.rhythm.self.unobservedMessages,2);assert.equal(b.rhythm.self.respondedBursts,1);assert.equal(b.rhythm.peer.excludedBoundaryBursts,1);
  const unknown=behaviorMetrics([m('0','peer','hi'),m('1','self','x'),{...m('u','self','unknown'),actor:'unknown'},m('2','peer','?')]);assert.equal(unknown.rhythm.self.unobservedMessages,0);assert.equal(unknown.rhythm.self.respondedBursts,0);
});
test('reply classifications are semantic labels, not a hard-coded penalty for short messages or emojis',()=>{
  const rows=[m('1','self','我晚十分钟'),m('2','peer','好')],event=validateEvent({kind:'response',actor:'peer',messageIds:['2'],relatedIds:['1'],replyQuality:'brief_effective',responsePatterns:['short_text'],answeredIds:['1']},rows);
  const q=replyQualityMetrics([event],behaviorMetrics(rows));assert.equal(q.peer.qualities.brief_effective,1);assert.equal(q.peer.qualities.minimal,0);
  assert.throws(()=>validateEvent({...event,replyQuality:'constructor'},rows),/类别/);assert.throws(()=>validateEvent({...event,answeredIds:['2']},rows),/关联/);
});
test('a scope containing only the visible tail still reports its observed messages instead of a false zero',()=>{
  const b=behaviorMetrics([m('1','self','第一条'),m('2','self','追问',40)]);assert.equal(b.rhythm.self.meanMessagesBeforeReply,null);assert.equal(b.rhythm.self.unobservedMessages,2);assert.equal(b.rhythm.self.excludedBoundaryBursts,1);
});
test('key facts and narrative claims reject invented evidence and attribution mismatches',()=>{
  const rows=[m('1','self','我喜欢登山'),m('2','peer','我也喜欢')];
  assert.equal(validateFinding({kind:'interest',actor:'both',title:'登山',detail:'双方表达了兴趣',evidenceIds:['1','2']},rows).actor,'both');
  assert.throws(()=>validateFinding({kind:'interest',actor:'both',title:'x',detail:'y',evidenceIds:['1']},rows),/归属/);
  const valid=narrative();valid.styles.self.evidenceIds=['2'];assert.throws(()=>validateNarrative(valid,rows),/对应账号/);valid.styles.self.evidenceIds=['1'];valid.sections[0].evidenceIds=['fake'];assert.throws(()=>validateNarrative(valid,rows),/范围外/);
});
test('a date range with no peer messages can report the observed tail without inventing the missing side',async()=>{
  const f=await fixture();try{const d=await f.import([m('1','self','早期',0),m('2','peer','早期回答',1),m('3','self','最近近况',2880)]),n=narrative(['3','3']);n.styles.peer={text:'此范围未见对方发言，无法判断风格。',evidenceIds:[]};
    const a=await analyze(f.store,{datasetId:d.datasetId,scope:{start:'2026-10-03'},includeReport:true},{model:async p=>JSON.stringify(p.includes('"statistics"')?n:{events:[],findings:[]})});const r=f.store.report(a.analysisId);assert.equal(r.statistics.peer.messages,0);assert.equal(r.behavior.rhythm.self.unobservedMessages,1);assert.equal(r.analysis.narrative.styles.peer.evidenceIds.length,0);
  }finally{await f.close();}
});
test('two-stage AI report persists, reuses validated cache and becomes stale after event review',async()=>{
  const f=await fixture();try{const d=await f.import([m('1','self','需要建议'),m('2','peer','先做这个',1)]);let calls=0;
    const model=async prompt=>{calls++;const data=JSON.parse(prompt.slice(prompt.lastIndexOf('\nDATA_JSON\n')+11));return JSON.stringify(data.statistics?narrative():{events:[{kind:'response',actor:'peer',messageIds:['2'],relatedIds:['1'],replyQuality:'engaged',responsePatterns:['specific_answer'],answeredIds:['1']}],findings:[{kind:'open_question',actor:'self',title:'求建议',detail:'本片段的提问线索',evidenceIds:['1']}]});};
    const a=await analyze(f.store,{datasetId:d.datasetId,includeReport:true},{model});assert.equal(calls,2);let report=f.store.report(a.analysisId);assert.equal(report.analysis.narrative.schema,'interaction-report-v2');assert.equal(report.findings[0].resolution,'answered_later');assert.equal(report.narrativeStale,false);
    assert.equal((await analyze(f.store,{datasetId:d.datasetId,includeReport:true},{model})).reused,true);assert.equal(calls,2);
    const e=report.events[0];f.store.review(a.analysisId,e.id,{revision:e.revision,replyQuality:'minimal',answeredIds:[]});report=f.store.report(a.analysisId);assert.equal(report.narrativeStale,true);assert.equal(report.findings[0].resolution,'insufficient_followup');
    await generateNarrative(f.store,a.analysisId,{model:async()=>JSON.stringify(narrative())});assert.equal(f.store.report(a.analysisId).narrativeStale,false);
  }finally{await f.close();}
});
test('a failed narrative keeps complete events and retries only the missing report stage',async()=>{
  const f=await fixture();try{const d=await f.import([m('1','self','hi'),m('2','peer','hello')]);let calls=0;
    const bad=async prompt=>{calls++;return prompt.includes('"statistics"')?'{"nonsense":true}':'{"events":[],"findings":[]}';};
    await assert.rejects(analyze(f.store,{datasetId:d.datasetId,includeReport:true},{model:bad}),/结构/);const a=f.store.overview(d.datasetId).analyses[0];assert.equal(a.eventsComplete,true);assert.equal(a.status,'failed');assert.equal(calls,2);
    let retry=0;await analyze(f.store,{datasetId:d.datasetId,includeReport:true},{model:async()=>{retry++;return JSON.stringify(narrative());}});assert.equal(retry,1);
  }finally{await f.close();}
});
test('report follow-up receives the same style, streak and response-quality statistics as the dashboard',async()=>{
  const f=await fixture();try{const d=await f.import([m('1','self','hello'),m('2','peer','hi')]),a=await analyze(f.store,{datasetId:d.datasetId},{model:async()=>'{"events":[],"findings":[]}'}),r=f.store.report(a.analysisId),built=questionPrompt(r,f.store.messages(d.datasetId),'平均连发多少条？');const data=JSON.parse(built.prompt.slice(built.prompt.indexOf('\nDATA_JSON\n')+11));assert.equal(data.behavior.style.self.typedTextMessages,1);assert.deepEqual(data.responseQuality,r.responseQuality);assert.equal(data.statistics.openerEvents,undefined);
  }finally{await f.close();}
});
test('large report inputs are bounded and retain both participants and their time-span endpoints',async()=>{
  const f=await fixture();try{const rows=Array.from({length:80},(_,i)=>m(String(i),i%2?'peer':'self','正文'.repeat(600),i)),d=await f.import(rows),a=await analyze(f.store,{datasetId:d.datasetId},{model:async()=>'{"events":[],"findings":[]}'}),r=f.store.report(a.analysisId);
    r.statistics.openerEvents=Array.from({length:20000},(_,i)=>({id:String(i),actor:'self',ts:BASE}));
    r.findings=rows.map(row=>({kind:'style',actor:row.actor,title:'风格',detail:'观察'.repeat(500),evidenceIds:[row.id]}));
    const built=narrativeInput(r,rows,{maxChars:12000});assert.ok(JSON.stringify(built.content).length<=12000);const ids=new Set(built.messages.map(m=>m.id));for(const id of ['0','1','78','79'])assert.ok(ids.has(id));assert.equal(built.content.statistics.openerEvents,undefined);
  }finally{await f.close();}
});
test('report exports include AI text and do not activate untrusted HTML or remote Markdown images',async()=>{
  const f=await fixture();try{const d=await f.import([m('1','self','![x](https://invalid.example/pixel)<script>bad()</script>'),m('2','peer','hi')]);
    const a=await analyze(f.store,{datasetId:d.datasetId,includeReport:true},{model:async p=>JSON.stringify(p.includes('"statistics"')?narrative():{events:[{kind:'new_topic',actor:'self',messageIds:['1'],relatedIds:[],topic:'![image](https://invalid.example)',reason:'<img src=x>'}],findings:[]})});
    const r=f.store.report(a.analysisId),rows=f.store.messages(d.datasetId),md=markdownReport(r,rows),html=htmlReport(r,rows);assert.ok(md.includes('AI综合解读'));assert.ok(!md.includes('![x]('));assert.ok(!html.includes('<script>'));assert.ok(!html.includes('<img src=x>'));
  }finally{await f.close();}
});
test('structured TXT and ChatLab JSONL imports preserve participants and refuse ambiguous records',async()=>{
  const f=await fixture();try{const txt=path.join(f.root,'chat.txt');await fs.writeFile(txt,'导出说明\n2026-10-01 08:00:00 | 我：你好\n第二行\n2026-10-01 08:01:00 | 好友：[图片]');const parsed=await loadExport(txt,[f.root],{selfId:'我',peerId:'好友'});assert.equal(parsed.rows[0].text,'你好\n第二行');assert.equal(parsed.rows[1].type,'image');assert.match(parsed.header.importWarning,/署名/);
    const jsonl=path.join(f.root,'chat.jsonl');await fs.writeFile(jsonl,[{_type:'header',chatlab:{version:'0.0.2'},meta:{type:'private',platform:'qq',ownerId:'a'}},{_type:'message',sender:'a',timestamp:1790812800,type:0,content:'hi'},{_type:'message',sender:'b',timestamp:1790812801,type:0,content:'hello'}].map(r=>JSON.stringify(r)).join('\n'));assert.equal((await loadExport(jsonl,[f.root])).rows.length,2);
    await fs.writeFile(txt,'不能判断谁说的');await assert.rejects(loadExport(txt,[f.root]),/格式/);
  }finally{await f.close();}
});
test('WeChat-rendered TXT quotes do not enter the current sender own prose',async()=>{
  const f=await fixture();try{const file=path.join(f.root,'quotes.txt');await fs.writeFile(file,'2026-10-01 08:00:00 | 好友：需要意见\n2026-10-01 08:01:00 | 我：建议先休息。\n    ↳ 引用 好友：需要意见');const data=await loadExport(file,[f.root],{selfId:'我',peerId:'好友'});assert.equal(data.rows[1].type,'reply');assert.equal(data.rows[1].text,'建议先休息。');
  }finally{await f.close();}
});
test('upload paths reject traversal, Windows devices and executable inputs; byte limits are enforced',async()=>{
  for(const p of ['../x.json','/x.json','C:/x.json','a\\x.json','a/../x.json','CON.txt','x.exe','a./x.json'])assert.throws(()=>uploadPath(p));
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'insights-upload-')),u=new InsightUploads(root,{maxFileBytes:8,maxTotalBytes:12,maxFiles:2});try{const a=await u.create();const r=Readable.from([Buffer.from('1234'),Buffer.from('56789')]);r.headers={'content-type':'application/octet-stream'};await assert.rejects(u.receive(a.id,'chat.json',r),e=>e.status===413);assert.equal(u.session(a.id).files.length,0);
    const ok=Readable.from([Buffer.from('{}')]);ok.headers={'content-type':'application/octet-stream','content-length':'2'};await u.receive(a.id,'chat.json',ok);const result=await u.complete(a.id);assert.equal(result.files,1);assert.ok(result.source.endsWith('chat.json'));
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('saved keys expose only a partial mask, including short-key protection',()=>{
  const key='sk-unit-placeholder-ABCD';assert.equal(maskedApiKey(key),'sk-••••••••ABCD');assert.ok(!maskedApiKey(key).includes('unit-placeholder'));assert.equal(maskedApiKey('tiny-key'),'••••••••');assert.equal(maskedApiKey(''),'');
});
test('authenticated streaming upload accepts files over the JSON RPC cap and can import then generate a report',async()=>{
  const app=await startServer({port:0,demo:true});try{const home=await fetch(app.url),cookie=home.headers.get('set-cookie').split(';')[0],headers={cookie,'content-type':'application/json','x-control-request':'1'};
    const call=async(route,body)=>{const r=await fetch(app.url+'/api/insights/'+route,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})});const value=await r.json();assert.ok(r.ok,value.error);return value;};
    const denied=await fetch(app.url+'/api/insights/uploads',{method:'POST',headers:{'content-type':'application/json','x-control-request':'1'},body:'{}'});assert.equal(denied.status,401);
    const upload=await call('uploads',{}),body=JSON.stringify(doc([m('1','self','公园'+ 'x'.repeat(1050000)),m('2','peer','怎么做的？',1)])),binary={'content-type':'application/octet-stream',cookie,'x-control-request':'1'};
    const foreign=await fetch(app.url+`/api/insights/uploads/${upload.id}/file?path=chat.json`,{method:'POST',headers:{...binary,origin:'https://outside.example'},body:'{}'});assert.equal(foreign.status,403);
    const result=await fetch(app.url+`/api/insights/uploads/${upload.id}/file?path=chat.json`,{method:'POST',headers:binary,body});assert.equal(result.status,200);const complete=await call(`uploads/${upload.id}/complete`,{});assert.equal((await fs.readFile(complete.source,'utf8')),body);
    const task=await call('jobs',{action:'import',source:complete.source,selfId:'a',peerId:'b',analyzeAfterImport:true}),done=await wait(app.insights,task.id);assert.equal(done.status,'completed');
    for(let i=0;i<200&&!app.insights.jobs.get(task.id).result.analysisJobId;i++)await new Promise(r=>setTimeout(r,10));
    const analysisJob=await wait(app.insights,app.insights.jobs.get(task.id).result.analysisJobId);assert.equal(analysisJob.status,'completed');const report=await call('reports/'+analysisJob.result.analysisId);assert.ok(report.analysis.narrative);assert.equal(report.behavior.style.self.typedTextMessages,1);
    const config=await call('settings');const save=await fetch(app.url+'/api/insights/settings',{method:'PUT',headers,body:JSON.stringify({revision:config.revision,provider:{mode:'api',baseUrl:'http://127.0.0.1:1234/v1',model:'demo',apiKey:'sk-unit-placeholder-ABCD'}})});const visible=await save.text();assert.ok(!visible.includes('sk-unit-placeholder-ABCD'));assert.ok(visible.includes('ABCD'));
  }finally{await app.close();}
});
