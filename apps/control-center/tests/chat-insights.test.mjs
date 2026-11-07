import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { loadExport, hash, timestamp } from '../../../packages/chat-insights/importers.mjs';
import { statistics, validateScope, semanticCounts } from '../../../packages/chat-insights/metrics.mjs';
import { InsightStore } from '../../../packages/chat-insights/store.mjs';
import { analyze, windows } from '../../../packages/chat-insights/pipeline.mjs';
import { validateEvent } from '../../../packages/chat-insights/contract.mjs';
import { callModel, validateProvider, dshPatch } from '../../../packages/chat-insights/provider.mjs';
import { apply as guard } from '../../../packages/chat-insights/analysis-guard.mjs';
import { toChatLab, htmlReport } from '../../../packages/chat-insights/report.mjs';
import { InsightManager } from '../server/chat-insights.mjs';

const BASE=Date.parse('2026-10-01T08:00:00+08:00');
const row=(id,actor='self',text='生活分享',minutes=0)=>({id,actor,actorId:actor==='self'?'a':'b',text,ts:BASE+minutes*60000,type:'text',origin:'typed',system:false,recalled:false,source:{file:'synthetic',row:1},hasStableId:true,fingerprint:hash([id,actor,text,minutes]),replyTo:''});
const qq=(messages)=>({chatInfo:{type:'private',name:'合成好友',selfUid:'a',peerUid:'b',selfUin:'100001'},messages:messages.map(m=>({id:m.id,timestamp:m.ts,sender:{uid:m.actorId},type:m.type,content:{elements:[{type:'text',text:{content:m.text}}]}}))});
async function fixture(){const root=await fs.mkdtemp(path.join(os.tmpdir(),'insights-test-')),store=new InsightStore(path.join(root,'state/db.sqlite'));return {root,store,write:async(name,value)=>{const file=path.join(root,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,typeof value==='string'?value:JSON.stringify(value));return file;},close:async()=>{store.close();await fs.rm(root,{recursive:true,force:true});}};}
async function imported(f,messages){const source=await f.write('chat.json',qq(messages)),data=await loadExport(source,[f.root]);return {...f.store.importData(data),data,source};}
async function waitJob(manager,id){const end=Date.now()+15000;while(Date.now()<end){const j=manager.jobs.get(id);if(['completed','failed','cancelled','interrupted'].includes(j?.status))return j;await new Promise(r=>setTimeout(r,20));}throw new Error('test job timeout');}

test('QCE overlap imports are idempotent; conflicting stable IDs roll back, preserving old data',async()=>{
  const f=await fixture();try{const first=await imported(f,[row('1'),row('2','peer','回答',1)]);assert.equal(first.added,2);
    assert.equal(f.store.importData(first.data).reused,true);
    const next=await loadExport(await f.write('next.json',qq([row('2','peer','回答',1),row('3','self','新经历',300)])),[f.root]);assert.equal(f.store.importData(next).added,1);assert.equal(f.store.messages(first.datasetId).length,3);
    const conflict=await loadExport(await f.write('conflict.json',qq([row('4'),row('2','peer','被改写',1)])),[f.root]);assert.throws(()=>f.store.importData(conflict),/冲突/);assert.equal(f.store.messages(first.datasetId).length,3);
  }finally{await f.close();}
});
test('QCE manifest requires all chunks and exact counts, blocks traversal and preserves provenance hashes',async()=>{
  const f=await fixture();try{const raw=qq([row('1'),row('2','peer')]);await f.write('parts/a.jsonl',raw.messages.map(m=>JSON.stringify(m)).join('\n'));
    const doc={chatInfo:raw.chatInfo,statistics:{totalMessages:2},chunked:{chunks:[{relativePath:'parts/a.jsonl',count:2}]}};
    const file=await f.write('manifest.json',doc),data=await loadExport(file,[f.root]);assert.equal(data.rows.length,2);assert.equal(data.sources.length,2);assert.match(data.sources[1].sha256,/^[a-f0-9]{64}$/);
    doc.chunked.chunks[0].count=3;await f.write('manifest.json',doc);await assert.rejects(loadExport(file,[f.root]),/分片消息数/);
    doc.chunked.chunks[0].relativePath='../escape.jsonl';await f.write('manifest.json',doc);await assert.rejects(loadExport(file,[f.root]),/越界/);
    await assert.rejects(loadExport(path.join(f.root,'state/db.sqlite'),[path.join(f.root,'parts')]),/越界/);
  }finally{await f.close();}
});
test('WeChat keeps both participants, unknown identity, ASR origin and media coverage without treating quoted cards as user prose',async()=>{
  const f=await fixture();try{const file=await f.write('wechat.json',{exporter_version:'1',chat_type:'private',chat_name:'合成微信',message_count:5,messages:[
    {server_id:'1',sender_username:'wx-a',sender_status:'resolved',is_self:true,time:'2026-10-01 08:00:00',type_code:1,content:'你好'},
    {server_id:'2',sender_username:'wx-b',sender_status:'resolved',is_self:false,time:'2026-10-01 08:01:00',type_code:34,content:'[语音]',transcript:'今天去了公园',transcript_source:'local_asr'},
    {server_id:'3',sender_status:'unmapped_sender_id',time:'2026-10-01 08:02:00',type_code:1,content:'未知发言'},
    {server_id:'4',sender_username:'wx-b',sender_status:'resolved',is_self:false,time:'2026-10-01 08:03:00',type_code:3,content:'[图片]'},
    {server_id:'5',sender_username:'wx-a',sender_status:'resolved',is_self:true,time:'2026-10-01 08:04:00',type_code:49,content:'引用了对方的话'}]});
    const data=await loadExport(file,[f.root]);assert.equal(data.header.selfId,'wx-a');assert.equal(data.header.peerId,'wx-b');assert.equal(data.quality.unknownSenders,1);assert.equal(data.rows[1].origin,'local_asr');assert.equal(data.rows[4].text,'');
    const s=statistics(data.rows);assert.equal(s.self.messages,2);assert.equal(s.peer.messages,2);assert.equal(s.peer.characters,0);assert.equal(s.peer.voiceTranscripts,1);assert.equal(s.self.characters,2);
  }finally{await f.close();}
});
test('timestamp normalization uses explicit Shanghai timezone; timing counts exclude the unknown left boundary and use conventional median',()=>{
  assert.equal(timestamp('2026-10-01 08:00:00'),BASE);
  const rows=[row('1'),row('2','peer','x',1),row('3','self','x',4),row('4','peer','x',9),row('5','self','新联系',400),row('6','self','补充',401)];
  const s=statistics(rows);assert.equal(s.self.opens,1);assert.equal(s.peer.opens,0);assert.equal(s.self.turns,3);assert.equal(s.peer.replyMedianSeconds,180);assert.equal(s.gapSensitivity.find(x=>x.minutes===240).self,1);
  assert.throws(()=>validateScope({gapMinutes:0}),/间隔/);assert.throws(()=>validateScope({start:'2026-12-01',end:'2026-01-01'}),/范围/);
});
test('missing stable IDs do not collapse distinct identical messages',async()=>{
  const f=await fixture();try{const doc=qq([row('1'),row('2','peer'),row('3')]);delete doc.messages[0].id;delete doc.messages[2].id;doc.messages[2].timestamp=doc.messages[0].timestamp;
    const data=await loadExport(await f.write('noids.json',doc),[f.root]);assert.notEqual(data.rows[0].id,data.rows[2].id);const v=f.store.importData(data);assert.equal(f.store.messages(v.datasetId).length,3);assert.equal(data.quality.missingStableIds,2);
  }finally{await f.close();}
});
test('semantic contract rejects invented evidence and wrong attribution; a response must refer to the other side',()=>{
  const rows=[row('1'),row('2','peer')],base={kind:'life_share',actor:'self',spontaneity:'spontaneous',messageIds:['1'],relatedIds:[]};
  assert.throws(()=>validateEvent({...base,messageIds:['fake']},rows),/不存在/);assert.throws(()=>validateEvent({...base,actor:'peer'},rows),/归属|账号/);
  assert.throws(()=>validateEvent({...base,kind:'response',relatedIds:['1']},rows),/对方/);assert.equal(validateEvent({...base,kind:'response',relatedIds:['2']},rows).spontaneity,'na');
});
test('full-window semantic analysis, replay cache, human correction, merge and cross-version retention are consistent',async()=>{
  const f=await fixture();try{const rows=[row('1','self','分享一',0),row('2','peer','回应',1),row('3','self','分享二',2),row('4','peer','另一回应',3)];const d=await imported(f,rows);let calls=0;
    const model=async()=>{calls++;return JSON.stringify({events:[{kind:'life_share',actor:'self',spontaneity:'spontaneous',messageIds:['1'],relatedIds:[],topic:'生活一'},{kind:'life_share',actor:'self',spontaneity:'spontaneous',messageIds:['3'],relatedIds:[],topic:'生活二'},{kind:'response',actor:'peer',messageIds:['2'],relatedIds:['1'],topic:'接话'}]});};
    const request={datasetId:d.datasetId,provider:{mode:'api',baseUrl:'http://127.0.0.1',model:'synthetic'}};
    const a=await analyze(f.store,request,{model});assert.equal(calls,1);assert.equal(f.store.report(a.analysisId).semantic.self.spontaneousShares,2);
    assert.equal((await analyze(f.store,request,{model})).reused,true);assert.equal(calls,1);
    let events=f.store.events(a.analysisId),one=events.find(e=>e.messageIds[0]==='1'),two=events.find(e=>e.messageIds[0]==='3');
    const corrected=f.store.review(a.analysisId,one.id,{revision:one.revision,spontaneity:'prompted'});assert.equal(f.store.report(a.analysisId).semantic.self.promptedShares,1);
    assert.throws(()=>f.store.review(a.analysisId,one.id,{revision:one.revision,status:'dismissed'}),/已被/);
    f.store.review(a.analysisId,two.id,{revision:two.revision,mergeInto:one.id});assert.equal(f.store.report(a.analysisId).semantic.self.life_share,1);assert.equal(f.store.report(a.analysisId).semantic.self.sharesWithResponse,1);
    const file=await f.write('new.json',qq([...rows,row('5','peer','后来',1800)]));f.store.importData(await loadExport(file,[f.root]));
    const a2=await analyze(f.store,request,{model});assert.notEqual(a2.analysisId,a.analysisId);assert.equal(f.store.report(a2.analysisId).semantic.self.life_share,1);assert.equal(f.store.report(a2.analysisId).semantic.self.promptedShares,1);assert.equal(f.store.report(a.analysisId).stale,true);assert.equal(f.store.report(a.analysisId).statistics.observedMessages,4);assert.equal(f.store.report(a2.analysisId).statistics.observedMessages,5);
  }finally{await f.close();}
});
test('invalid model output cannot become cached facts; cancellation preserves a retryable analysis',async()=>{
  const f=await fixture();try{const d=await imported(f,[row('1'),row('2','peer')]);const request={datasetId:d.datasetId};
    await assert.rejects(analyze(f.store,request,{model:async()=>JSON.stringify({events:[{kind:'life_share',actor:'self',spontaneity:'spontaneous',messageIds:['invented']}]})}),/不存在/);
    const overview=f.store.overview(d.datasetId);assert.equal(overview.analyses[0].status,'failed');assert.equal(f.store.events(overview.analyses[0].id).length,0);
    let n=0;await assert.rejects(analyze(f.store,request,{model:async()=>'{"events":[]}',check:()=>{if(++n>1){const error=new Error('cancel');error.name='AbortError';throw error;}}}),/cancel/);
    assert.equal(f.store.overview(d.datasetId).analyses[0].status,'cancelled');
    assert.equal((await analyze(f.store,request,{model:async()=>'{"events":[]}'})).eventCount,0);
  }finally{await f.close();}
});
test('an incrementally updated model agreeing with a human reclassification does not duplicate that event',async()=>{
  const f=await fixture();try{const rows=[row('1'),row('2','peer')],d=await imported(f,rows),request={datasetId:d.datasetId};
    const a=await analyze(f.store,request,{model:async()=>JSON.stringify({events:[{kind:'new_topic',actor:'self',messageIds:['1'],relatedIds:[]}]})});const event=f.store.events(a.analysisId)[0];
    f.store.review(a.analysisId,event.id,{revision:event.revision,kind:'care'});
    const next=await f.write('incremental.json',qq([...rows,row('3','peer','later',10)]));f.store.importData(await loadExport(next,[f.root]));
    const b=await analyze(f.store,request,{model:async()=>JSON.stringify({events:[{kind:'care',actor:'self',messageIds:['1'],relatedIds:[]}]})});const report=f.store.report(b.analysisId);
    assert.equal(report.semantic.self.care,1);assert.equal(report.events.filter(e=>e.status==='confirmed').length,1);assert.equal(report.events.filter(e=>e.status==='merged').length,1);
  }finally{await f.close();}
});
test('reply observation denominators distinguish unresolved right boundary from sufficient follow-up records',()=>{
  const rows=[row('1'),row('2','peer','后来',1800),row('3','self','最近',1801)];
  const events=[{id:'e1',kind:'life_share',actor:'self',spontaneity:'spontaneous',status:'proposed',messageIds:['1'],relatedIds:[]},{id:'e2',kind:'life_share',actor:'self',spontaneity:'uncertain',status:'proposed',messageIds:['3'],relatedIds:[]}];
  const result=semanticCounts(events,rows);assert.equal(result.self.responseEligible,1);assert.equal(result.self.responseCensored,1);assert.equal(result.self.responseUnobserved,1);
});
test('compatible API sends no tools, handles HTTP failures without echoing provider secrets, supports abort',async()=>{
  let captured;const server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;captured=JSON.parse(body);if(captured.model==='bad'){res.writeHead(401);res.end('secret-should-never-be-echoed');}else{res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:'{"events":[]}'}}]}));}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));try{const cfg={mode:'api',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'test',apiKey:'synthetic-placeholder'};
    assert.equal(await callModel(cfg,'synthetic prompt'),'{"events":[]}');assert.equal(captured.tools,undefined);assert.equal(captured.messages.length,2);
    await assert.rejects(callModel({...cfg,model:'bad'},'test'),e=>/401/.test(e.message)&&!e.message.includes('secret-should'));
    assert.throws(()=>validateProvider({...cfg,baseUrl:'http://remote.example'}),/HTTPS/);assert.throws(()=>validateProvider({...cfg,baseUrl:'https://example.org/v1?key=secret'}),/URL/);
    const abort=new AbortController();abort.abort();await assert.rejects(callModel(cfg,'test',{signal:abort.signal}),/abort/i);
  }finally{await new Promise(r=>server.close(r));}
});
test('DSH analysis guard rejects every tool including message sending and does not modify existing presets',()=>{
  let filter;guard({tools:{guard:f=>{filter=f;}}});for(const name of ['mcp__snowluma__qq_send_private_message','pwsh','read','unknown_future_tool'])assert.equal(typeof filter({name}),'string');
  const patch=dshPatch('/synthetic/analysis-guard.mjs');assert.ok(patch.some(p=>p.insert?.[0].id==='chat-insights-no-tools'));assert.ok(patch.some(p=>p.id==='mcp-resources'&&p.disabled));assert.ok(!JSON.stringify(patch).includes('qq-chat-v2'));
});
test('ChatLab format exchange and HTML reports preserve message identity and escape untrusted chat text',async()=>{
  const f=await fixture();try{const d=await imported(f,[row('1','self','<script>bad()</script>'),row('2','peer','收到',1)]),a=await analyze(f.store,{datasetId:d.datasetId},{model:async()=>'{"events":[]}'}),report=f.store.report(a.analysisId),messages=f.store.messages(d.datasetId);
    const converted=toChatLab(report.dataset,messages);assert.equal(converted.chatlab.version,'0.0.2');assert.equal(converted.messages[0].platformMessageId,'1');
    const back=await loadExport(await f.write('chatlab.json',converted),[f.root]);assert.equal(back.rows[0].text,messages[0].text);assert.equal(back.rows[0].actor,'self');assert.ok(!htmlReport(report,messages).includes('<script>'));
  }finally{await f.close();}
});
test('manager worker import, persisted jobs and protected API settings work without touching real exports',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'insights-manager-')),exportsRoot=path.join(root,'exports');await fs.mkdir(exportsRoot);
  const source=path.join(exportsRoot,'chat.json');await fs.writeFile(source,JSON.stringify(qq([row('1'),row('2','peer')])));
  const manager=new InsightManager({studioRoot:root,qqRoot:root,wechatRoot:root,qceRoot:root,node:process.execPath,dshRoot:root},{exports:{list:async()=>({jobs:[]})}},{stateRoot:path.join(root,'state'),roots:[exportsRoot]});
  try{await manager.ready;const preview=await manager.create('preview',{source}),p=await waitJob(manager,preview.id);assert.equal(p.status,'completed');assert.equal(p.result.participants.length,2);
    const importedJob=await manager.create('import',{source,selfId:'a',peerId:'b'}),done=await waitJob(manager,importedJob.id);assert.equal(done.status,'completed');assert.equal(manager.store.list().length,1);
    const cfg=manager.publicSettings();await manager.saveSettings({revision:cfg.revision,provider:{mode:'api',baseUrl:'http://127.0.0.1:1234/v1',model:'local-model',apiKey:'synthetic-secret-key'}});const visible=JSON.stringify(await manager.status());assert.ok(!visible.includes('synthetic-secret-key'));assert.equal(manager.publicSettings().provider.hasApiKey,true);
    await assert.rejects(manager.saveSettings({revision:cfg.revision}),/已变化/);await assert.rejects(manager.saveSettings({revision:manager.publicSettings().revision,rule:{datasetId:done.result.datasetId,enabled:true}}),/绑定/);
  }finally{await manager.close();await fs.rm(root,{recursive:true,force:true});}
});
