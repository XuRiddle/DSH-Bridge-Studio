import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { InsightManager } from '../server/chat-insights.mjs';
import { loadExport } from '../../../packages/chat-insights/importers.mjs';
import { extractPersona, personaRequest } from '../../../packages/chat-insights/persona-extract.mjs';
import { personaView } from '../../../packages/chat-insights/persona.mjs';
import { assignRelation, getRelation } from '../../../packages/chat-insights/relationships.mjs';
import { InsightStore } from '../../../packages/chat-insights/store.mjs';

async function fixture() {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-relation-test-'));
  const cleanup=()=>fs.rm(root,{recursive:true,force:true});
  async function write(name,doc) {
    const source=path.join(root,name+'.json');
    await fs.writeFile(source,JSON.stringify(doc));
    return source;
  }
  const parts=['我想吃拉面','周六去吗','好啊'];
  const qq=(n=2)=>write('qq'+n,{
    chatInfo:{type:'private',selfUid:'user_self',peerUid:'user_peer',selfUin:'100001',peerUin:'100002',relation:'partner'},
    messages:parts.slice(0,n).map((content,i)=>({id:String(i+1),type:'text',content,timestamp:1760000000+i,sender:{uid:i%2?'user_peer':'user_self'}}))
  });
  const wx=await write('chat_full_parsed',{
    chat_type:'private',messages:parts.map((content,i)=>({type_code:1,content,server_id:String(i+1),
      timestamp:1760000000+i,is_self:i%2===0,sender_username:i%2?'wx_peer':'wx_self',sender_status:'resolved'}))
  });
  return {root,qq:await qq(),next:await qq(3),wx,cleanup};
}

async function waitForImport(manager,id) {
  for(let i=0;i<500;i++){
    const job=manager.jobs.get(id);
    if(job.finishedAt){assert.equal(job.status,'completed',job.message);return job.result.datasetId;}
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  throw new Error('Import timed out');
}

test('QQ and native WeChat import jobs take validated relationships and recurring exports retain the current choice',async t=>{
  const {root,qq,next,wx,cleanup}=await fixture();
  const layout={studioRoot:root,wechatRoot:root,qqRoot:root,qceRoot:root,dshRoot:root,node:process.execPath};
  const seed={id:'seed',channel:'qq',account:'100001',contactId:'100002',status:'completed',
    createdAt:new Date(Date.now()-60000).toISOString(),result:{filePath:qq}};
  const jobs=[seed];
  const manager=new InsightManager(layout,{exports:{list:async()=>({jobs})}},{roots:[root],stateRoot:path.join(root,'state')});
  await manager.ready;
  t.after(async()=>{await manager.close();await cleanup();});
  const {relations}=await manager.status();
  assert.equal(relations.classmate,'同学');
  for (const relation of ['__proto__','constructor','unknown',null,['classmate']])
    await assert.rejects(manager.create('import',{source:wx,relation}));
  assert.equal(manager.jobs.size,0);
  const qqId=await waitForImport(manager,(await manager.create('import',{exportJobId:'seed',relation:'classmate'})).id);
  const wxId=await waitForImport(manager,(await manager.create('import',{source:wx,relation:'partner'})).id);
  const {store}=manager;
  assert.equal(getRelation(store.db,qqId),'classmate');
  assert.equal(getRelation(store.db,wxId),'partner');
  await manager.saveSettings({revision:manager.publicSettings().revision,rule:{datasetId:qqId,enabled:true}});
  store.transaction(()=>assignRelation(store.db,qqId,'close'));
  jobs.push({...seed,id:'next',createdAt:new Date(Date.now()+1000).toISOString(),result:{filePath:next}});
  await manager.syncExports();
  assert.equal(await waitForImport(manager,manager.settings.receipts.next.jobId),qqId);
  assert.equal(store.messages(qqId).length,3);
  assert.equal(getRelation(store.db,qqId),'close');
});

test('a duplicate import can set the first group while conflicts and cancelled imports roll back',async t=>{
  const {root,qq,next,cleanup}=await fixture();
  const store=new InsightStore(path.join(root,'db.sqlite'));
  t.after(()=>{store.close();return cleanup();});
  const data=await loadExport(qq,[root]),more=await loadExport(next,[root]);
  const {datasetId:id}=store.importData(data,{peerName:'合成示例'});
  assert.equal(getRelation(store.db,id),''); // Ignore a relation embedded in an export.
  for (const input of [data,more])
    assert.throws(()=>store.importData(input,{relation:'friend',shouldCancel:()=>true}),/取消/);
  assert.equal(getRelation(store.db,id),'');
  assert.equal(store.importData(data,{relation:'friend'}).reused,true);
  const revision=personaView(store,id).revision;
  for (const relation of ['friend','',undefined]) store.importData(data,{relation});
  assert.equal(getRelation(store.db,id),'friend');
  assert.equal(personaView(store,id).revision,revision);
  for (const input of [data,more])
    assert.throws(()=>store.importData(input,{relation:'family',peerName:'不应覆盖'}),/个人记忆/);
  assert.equal(store.dataset(id).meta.peerName,'合成示例');
  assert.equal(store.messages(id).length,2);
  assert.equal(getRelation(store.db,id),'friend');
});

test('personal extraction isolates prompt caches by group and rejects stale queued and in-flight requests',async t=>{
  const {root,wx,cleanup}=await fixture();
  const store=new InsightStore(path.join(root,'db.sqlite'));
  t.after(()=>{store.close();return cleanup();});
  const {datasetId}=store.importData(await loadExport(wx,[root]),{relation:'classmate',peerName:'合成展示名'});
  const regroup=relation=>store.transaction(()=>assignRelation(store.db,datasetId,relation));
  const queued=personaRequest(store,{datasetId});
  const provider={mode:'dsh',dshProvider:'fixture',dshModel:'fixture'};
  const output=JSON.stringify({items:[{kind:'style',text:'先表达想法',refs:[1]}]});
  const prompts=[];
  const extract=body=>extractPersona(store,body,{provider,model:async prompt=>{prompts.push(prompt);return output;}});
  regroup('friend');
  await assert.rejects(extract(queued),{status:409});
  assert.equal(prompts.length,0);
  await assert.rejects(extractPersona(store,{datasetId},{provider,model:async()=>{regroup('partner');return output;}}),/关系/);
  assert.equal(personaView(store,datasetId).seen,0);
  assert.equal(personaView(store,datasetId).total,0);
  const result=await extract({datasetId});
  assert.equal(result.relation,'partner');
  assert.equal(result.cached,0);
  assert.equal((await extract({datasetId,revisit:true})).cached,1);
  regroup('classmate');
  assert.equal((await extract({datasetId,revisit:true})).cached,0);
  assert.equal(prompts.length,2);
  assert.match(prompts[0],/伴侣/);
  assert.match(prompts[1],/同学/);
  for (const prompt of prompts)assert.doesNotMatch(prompt,/wx_self|wx_peer|合成展示名/);
  assert.equal(personaView(store,datasetId).latest.relation,'classmate');
});
