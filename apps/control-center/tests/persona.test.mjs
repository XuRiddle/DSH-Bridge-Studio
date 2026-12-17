import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.mjs';
import { InsightStore } from '../../../packages/chat-insights/store.mjs';
import { loadExport } from '../../../packages/chat-insights/importers.mjs';
import { extractPersona } from '../../../packages/chat-insights/persona-extract.mjs';
import { personaView, personaEvidence, updatePersona } from '../../../packages/chat-insights/persona.mjs';
import { qqPersonalContext } from '../../../packages/chat-insights/personal-context.cjs';

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-persona-test-'));
  const file=path.join(root,'.local/chat-insights/insights.sqlite');
  const store=new InsightStore(file);
  t.after(async()=>{store.close();await fs.rm(root,{recursive:true,force:true});});
  async function add(peer='234567',n=4) {
    const source=path.join(root,peer+'.json');
    const messages=Array.from({length:n},(_,i)=>({id:String(i+1),type:'text',sender:{uid:i%2?'friend'+peer:'me'},
      timestamp:1789203600000+i*60000,content:{elements:[{type:'text',text:{content:['好耶，一起运动','我每周六去打羽毛球','好耶，那我带球拍','我也带上'][i]||'新消息'+i}}]}}));
    const chatInfo={type:'private',selfUid:'me',selfUin:'123456',peerUid:'friend'+peer,peerUin:peer};
    await fs.writeFile(source,JSON.stringify({chatInfo,messages}));
    return store.importData(await loadExport(source,[root])).datasetId;
  }
  return {root,file,store,add,id:await add()};
}
const provider={mode:'dsh',dshProvider:'fixture',dshModel:'fixture',batchMessages:10};
const valid={items:[{kind:'phrase',text:'好耶',refs:[1,3]},{kind:'style',text:'短句带停顿',refs:[1]},
  {kind:'topic',text:'运动',refs:[1,2,3]},{kind:'memory',text:'对方每周六打羽毛球',refs:[2]}]};
const read=prompt=>JSON.parse(prompt.split('\nDATA_JSON\n').at(-1)).messages;

test('per-contact evidence, deduplication, revisions, approval and private runtime lookup',async t=>{
  const {store,root,add,id,file}=await fixture(t),other=await add('345678');
  let calls=0;
  const model=async prompt=>{calls++;assert.doesNotMatch(prompt,/friend234567|123456/);return JSON.stringify(valid);};
  const extract=opts=>extractPersona(store,{datasetId:id,...opts},{provider,model});
  const run=await extract();
  assert.equal(run.added,4);assert.equal(run.self,2);
  let v=personaView(store,id);
  assert.equal(v.preview,'');assert.equal(v.counts.pending,4);assert.equal(v.live,null);
  assert.equal(personaView(store,other).total,0);
  const phrase=v.items.find(i=>i.kind==='phrase');
  assert.equal(personaEvidence(store,id,phrase.id).length,2);
  const topic=v.items.find(i=>i.kind==='topic');
  assert.deepEqual([topic.selfHits,topic.hits,topic.days],[2,3,1]);
  assert.throws(()=>personaEvidence(store,other,phrase.id),/不存在/);
  await assert.rejects(extract(),/没有可处理/);
  await extract({revisit:true});assert.equal(calls,1);
  assert.equal(personaView(store,id).items.find(i=>i.kind==='phrase').hits,2);
  assert.throws(()=>updatePersona(store,id,{revision:v.revision,action:'review',ids:[phrase.id],state:'approved'}),/已变化/);
  const put=body=>updatePersona(store,id,{revision:personaView(store,id).revision,...body});
  assert.throws(()=>put({action:'review',state:'approved',ids:[phrase.id,'0'.repeat(32)]}),/不属于/);
  assert.equal(personaView(store,id).counts.approved,0);
  put({action:'base',text:'尽量简短'});
  put({action:'review',state:'approved',ids:v.items.map(i=>i.id)});
  assert.equal(qqPersonalContext(root,'123456','private:234567','羽毛球'),'');
  const publish={action:'publish',account:'123456',peer:'234567',confirm:true};
  assert.throws(()=>put({...publish,peer:'345678'}),/不一致/);
  assert.throws(()=>put({...publish,confirm:false}),/核对/);
  put(publish);
  const context=(owner,key,query='羽毛球')=>qqPersonalContext(root,owner,key,query);
  assert.match(context('123456','private:234567'),/尽量简短.*好耶.*每周六打羽毛球/s);
  assert.doesNotMatch(context('123456','private:234567','吃饭'),/每周六打羽毛球/);
  assert.equal(context('123457','private:234567'),'');
  assert.equal(context('123456','private:345678'),'');
  assert.equal(context('123456','group:234567'),'');
  const reopen=new InsightStore(file);
  try {assert.equal(personaView(reopen,id).live.peer,'234567');}finally{reopen.close();}
  put({action:'review',state:'dismissed',ids:[phrase.id]});
  assert.equal(context('123456','private:234567'),'');
  await extract({revisit:true});assert.equal(personaView(store,id).counts.dismissed,1);
  assert.doesNotMatch(personaView(store,id).preview,/好耶/);
});

test('unverified model claims, invented references and cancellation cannot add candidates or advance the cursor',async t=>{
  const {store,id}=await fixture(t);
  for (const item of [{kind:'style',text:'冒用对方语气',refs:[2]}, {kind:'phrase',text:'好耶',refs:[1,1]},
    {kind:'phrase',text:'凭空捏造',refs:[1,3]}, {kind:'memory',text:'越界',refs:[99]}, {kind:'topic',text:'验证码',refs:[1]}]) {
    await assert.rejects(extractPersona(store,{datasetId:id},{provider,model:async()=>JSON.stringify({items:[item]})}));
  }
  let stop=false;
  await assert.rejects(extractPersona(store,{datasetId:id},{provider,model:async()=>{stop=true;return JSON.stringify(valid);},
    check(){if(stop)throw new Error('cancelled');}}),/cancelled/);
  assert.equal(personaView(store,id).total,0);assert.equal(personaView(store,id).seen,0);
});

test('incremental batches resume using validated cache and keep incomplete runs invisible',async t=>{
  const {store,add,id}=await fixture(t);
  await add('234567',23);let calls=0;
  const model=async prompt=>{
    calls++;if(calls===2)throw new Error('temporary');
    return JSON.stringify({items:[{kind:'topic',text:'日常',refs:[read(prompt)[0].n]}]});
  };
  await assert.rejects(extractPersona(store,{datasetId:id,limit:20},{provider,model}),/temporary/);
  assert.equal(personaView(store,id).seen,0);assert.equal(personaView(store,id).total,0);
  const run=await extractPersona(store,{datasetId:id,limit:20},{provider,model});
  assert.equal(run.cached,1);assert.equal(run.processed,20);
  assert.equal((await extractPersona(store,{datasetId:id,limit:20},{provider,model})).processed,3);
  assert.equal(personaView(store,id).items[0].hits,3);
  await add('234567',24);
  assert.equal((await extractPersona(store,{datasetId:id},{provider,model})).processed,1);
});

test('WeChat personal sampling respects resolved self/plain text and excludes quotes, secrets and recalls',async t=>{
  const {store,root}=await fixture(t);
  const source=path.join(root,'weixin.json');
  const messages=['可靠的本人文字','可靠的对方文字','缺少身份','身份冲突','引用','验证码 000000','撤回','媒体'].map((content,i)=>({
    sender_username:i===1?'friend':'me',sender_status:i===2?undefined:'resolved',is_self:i!==1&&i!==3,
    time:'2026-10-01 12:00:0'+i,server_id:String(i+1),type_code:i===7?3:1,content,is_recalled:i===6,replyTo:i===4?'1':undefined
  }));
  await fs.writeFile(source,JSON.stringify({chat_type:'private',messages}));
  const {datasetId}=store.importData(await loadExport(source,[root],{selfId:'me',peerId:'friend'}));
  const result=await extractPersona(store,{datasetId},{provider,model:async prompt=>{
    assert.deepEqual(read(prompt).map(m=>m.text),['可靠的本人文字','可靠的对方文字']);return '{"items":[]}';
  }});
  assert.equal(result.processed,2);
});

test('control center demo exercises the full queue and review HTTP contract without contacting DSH',async t=>{
  const app=await startServer({port:0,demo:true});t.after(()=>app.close());
  const cookie=(await fetch(app.url)).headers.get('set-cookie').split(';')[0];
  const base=app.url+'/api/insights/';
  const call=async(path,body,method=body?'POST':'GET')=>{
    const res=await fetch(base+path,{method,headers:{cookie,'content-type':'application/json','x-control-request':'1'},body:body?JSON.stringify(body):undefined});
    const value=await res.json();assert.ok(res.ok,value.error);return value;
  };
  assert.equal((await fetch(base+'persona')).status,401);
  const {datasets}=await call('persona'),id=datasets[0].id,route='persona/'+id;
  const task=await call('jobs',{action:'persona',datasetId:id});
  let job;
  for(let i=0;i<150;i++){job=(await call('persona?dataset='+id)).job;if(job?.status==='completed'||job?.status==='failed')break;await new Promise(r=>setTimeout(r,20));}
  assert.equal(job.id,task.id);assert.equal(job.status,'completed',job.message);
  const view=await call(route+'/view',{state:'pending'});
  assert.equal(view.total,4);
  assert.ok((await call(route+'/evidence/'+view.items[0].id)).messages.length);
  await call(route,{action:'review',state:'approved',ids:view.items.map(i=>i.id),revision:view.revision},'PUT');
  const confirmed=await call(route);
  await call(route,{...confirmed.binding,confirm:true,action:'publish',revision:confirmed.revision},'PUT');
  assert.ok((await call(route)).live);
  assert.equal((await app.manager.replyControl.snapshot()).enabled,false);
});
