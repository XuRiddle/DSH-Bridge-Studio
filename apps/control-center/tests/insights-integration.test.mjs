import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { crc32, deflateRawSync } from 'node:zlib';
import { InsightManager, desktopModelSelection } from '../server/chat-insights.mjs';
import { startServer } from '../server/index.mjs';
import { loadExport } from '../../../packages/chat-insights/importers.mjs';
import { InsightStore } from '../../../packages/chat-insights/store.mjs';
import { analyze, windows } from '../../../packages/chat-insights/pipeline.mjs';

const end=s=>['completed','failed','cancelled','interrupted'].includes(s);
test('DSH model reader accepts Cordis array patches and never evaluates expression tags',()=>{
  const text='- id: agent-default-model\n  config:\n    provider: deepseek-account\n    model: deepseek-flash\n    reasoningEffort: max\n- id: irrelevant\n  config:\n    dynamic: !!js process.exit(99)\n';
  assert.deepEqual(desktopModelSelection(text),{dshProvider:'deepseek-account',dshModel:'deepseek-flash',dshReasoningEffort:'max'});
  assert.throws(()=>desktopModelSelection('- id: agent-default-model\n  config:\n    provider: !!js process.exit(99)\n    model: x\n'),/模型/);
});
async function wait(manager,id){for(let i=0;i<600;i++){const j=manager.jobs.get(id);if(end(j?.status))return j;await new Promise(r=>setTimeout(r,20));}throw new Error('timeout');}
function qce(count=2){return {chatInfo:{name:'synthetic',type:'private',selfUid:'a',peerUid:'b',selfUin:'100001'},messages:Array.from({length:count},(_,i)=>({id:String(i+1),timestamp:1790812800000+i*60000,sender:{uid:i%2?'b':'a'},type:'text',content:{elements:[{type:'text',text:{content:'synthetic-'+i}}]}}))};}
function zip(entries){const local=[],central=[];let offset=0;for(const[name,text]of entries){const data=Buffer.from(text),packed=deflateRawSync(data),fn=Buffer.from(name),l=Buffer.alloc(30),c=Buffer.alloc(46);l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(8,8);l.writeUInt32LE(crc32(data),14);l.writeUInt32LE(packed.length,18);l.writeUInt32LE(data.length,22);l.writeUInt16LE(fn.length,26);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(8,10);c.writeUInt32LE(crc32(data),16);c.writeUInt32LE(packed.length,20);c.writeUInt32LE(data.length,24);c.writeUInt16LE(fn.length,28);c.writeUInt32LE(offset,42);local.push(l,fn,packed);central.push(c,fn);offset+=l.length+fn.length+packed.length;}const d=Buffer.concat(central),tail=Buffer.alloc(22);tail.writeUInt32LE(0x06054b50);tail.writeUInt16LE(entries.length,8);tail.writeUInt16LE(entries.length,10);tail.writeUInt32LE(d.length,12);tail.writeUInt32LE(offset,16);return Buffer.concat([...local,d,tail]);}

test('ZIP import validates CRC, complete chunks and message counts without extracting media',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'insights-zip-'));try{const doc=qce(),manifest={chatInfo:doc.chatInfo,statistics:{totalMessages:2},chunked:{chunks:[{relativePath:'chunks/one.jsonl',count:2}]}};
    const bytes=zip([['export/manifest.json',JSON.stringify(manifest)],['export/chunks/one.jsonl',doc.messages.map(x=>JSON.stringify(x)).join('\n')]]),file=path.join(root,'export.zip');await fs.writeFile(file,bytes);const data=await loadExport(file,[root]);assert.equal(data.rows.length,2);assert.equal(data.rows[1].actor,'peer');
    const corrupt=Buffer.from(bytes),centralOffset=corrupt.readUInt32LE(corrupt.length-6);corrupt.writeUInt32LE(0,centralOffset+16);await fs.writeFile(file,corrupt);await assert.rejects(loadExport(file,[root]),/CRC/);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('successive semantic windows cover all records and merge a continuation instead of double counting',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'insights-windows-')),store=new InsightStore(path.join(root,'db.sqlite'));
  try{const source=path.join(root,'chat.json');await fs.writeFile(source,JSON.stringify(qce(24)));const imported=store.importData(await loadExport(source,[root]));let calls=0,priorId;
    const result=await analyze(store,{datasetId:imported.datasetId,provider:{mode:'dsh',batchMessages:10}},{model:async prompt=>{calls++;const data=JSON.parse(prompt.slice(prompt.lastIndexOf('\nDATA_JSON\n')+11));
      if(calls===1)return JSON.stringify({events:[{kind:'life_share',actor:'self',spontaneity:'spontaneous',messageIds:['9'],relatedIds:[],topic:'one sharing'}]});
      if(calls===2){priorId=data.carryEvents[0].id;return JSON.stringify({events:[{kind:'life_share',actor:'self',spontaneity:'spontaneous',messageIds:['11'],relatedIds:[],continuationOf:priorId}]});}
      return '{"events":[]}';}});assert.equal(calls,3);const report=store.report(result.analysisId);assert.equal(report.semantic.self.life_share,1);assert.deepEqual(report.events[0].messageIds,['9','11']);
    const parts=windows(store.messages(imported.datasetId),{maxMessages:10,maxChars:30000});assert.equal(parts.flatMap(p=>p.messages).length,24);assert.equal(new Set(parts.flatMap(p=>p.messages.map(m=>m.id))).size,24);
  }finally{store.close();await fs.rm(root,{recursive:true,force:true});}
});
test('export automation only imports completed, newly-created jobs of the exact bound account and contact; pause is durable',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'insights-auto-')),directory=path.join(root,'exports');await fs.mkdir(directory);const first=path.join(directory,'first.json'),next=path.join(directory,'next.json');await fs.writeFile(first,JSON.stringify(qce(2)));await fs.writeFile(next,JSON.stringify(qce(3)));
  let jobs=[{id:'seed',channel:'qq',account:'100001',contactId:'1:b',status:'completed',createdAt:new Date(Date.now()-60000).toISOString(),result:{filePath:first}}];
  const layout={studioRoot:root,qqRoot:root,qceRoot:root,wechatRoot:root,node:process.execPath,dshRoot:root},integrations={exports:{list:async()=>({jobs})}},manager=new InsightManager(layout,integrations,{stateRoot:path.join(root,'state'),roots:[directory]});
  try{await manager.ready;const task=await manager.create('import',{exportJobId:'seed',selfId:'a',peerId:'b'}),done=await wait(manager,task.id);assert.equal(done.status,'completed');const datasetId=done.result.datasetId;
    await manager.saveSettings({revision:manager.publicSettings().revision,rule:{datasetId,enabled:true,semantic:false}});
    const common={channel:'qq',account:'100001',contactId:'1:b',createdAt:new Date(Date.now()+1000).toISOString(),result:{filePath:next}};jobs.push({...common,id:'running',status:'running'},{...common,id:'wrong-account',account:'other',status:'completed'},{...common,id:'correct',status:'completed'});
    await manager.syncExports();assert.deepEqual(Object.keys(manager.settings.receipts),['correct']);const receipt=manager.settings.receipts.correct;assert.equal((await wait(manager,receipt.jobId)).status,'completed');assert.equal(manager.store.messages(datasetId).length,3);
    const size=manager.jobs.size;await manager.syncExports();assert.equal(manager.jobs.size,size);assert.equal(manager.settings.receipts.correct.status,'completed');
    await manager.control(false);assert.equal(manager.publicSettings().paused,true);await assert.rejects(manager.create('import',{source:first}),/暂停/);assert.equal(manager.store.messages(datasetId).length,3);
  }finally{await manager.close();}
  const restored=new InsightManager(layout,integrations,{stateRoot:path.join(root,'state'),roots:[directory]});try{await restored.ready;assert.equal(restored.publicSettings().paused,true);assert.equal(restored.store.list().length,1);}finally{await restored.close();await fs.rm(root,{recursive:true,force:true});}
});
test('insights HTTP keeps same-origin authentication, supports a complete demo analysis, evidence correction and downloads',async()=>{
  const app=await startServer({port:0,demo:true});try{
    assert.equal((await fetch(app.url+'/api/insights/status')).status,401);const home=await fetch(app.url),cookie=home.headers.get('set-cookie').split(';')[0];
    const request=async(route,body,method=body?'POST':'GET')=>{const response=await fetch(app.url+'/api/insights/'+route,{method,headers:{cookie,'content-type':'application/json','x-control-request':'1'},...(body?{body:JSON.stringify(body)}:{})});return {response,value:await response.json()};};
    const foreign=await fetch(app.url+'/api/insights/settings',{method:'PUT',headers:{cookie,origin:'https://external.example','content-type':'application/json','x-control-request':'1'},body:'{}'});assert.equal(foreign.status,403);
    const status=(await request('status')).value;assert.equal(status.demo,true);const created=(await request('jobs',{action:'analyze',datasetId:status.demoDataset})).value,done=await wait(app.insights,created.id);assert.equal(done.status,'completed');
    const analysisId=done.result.analysisId,report=(await request('reports/'+analysisId)).value;assert.ok(report.events.length>0);const e=report.events.find(e=>e.kind==='life_share'),evidence=(await request(`reports/${analysisId}/events/${e.id}`)).value;assert.ok(evidence.messages.length>0);
    assert.equal((await request(`reports/${analysisId}/events/${e.id}`,{revision:e.revision,status:'dismissed'},'PUT')).response.status,200);
    const revised=(await request('reports/'+analysisId)).value;assert.equal(revised.semantic.total,report.semantic.total-1);
    const download=await fetch(app.url+`/api/insights/reports/${analysisId}/download?format=md`,{headers:{cookie}});assert.equal(download.status,200);assert.match(download.headers.get('content-disposition'),/attachment/);assert.match(await download.text(),/双方互动分析报告/);
    assert.equal((await request('jobs',{action:'import',source:path.join(os.tmpdir(),'outside-private.json')})).response.status,404);
  }finally{await app.close();}
});
