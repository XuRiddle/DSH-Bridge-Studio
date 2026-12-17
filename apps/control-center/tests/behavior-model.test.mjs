import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {InsightStore} from '../../../packages/chat-insights/store.mjs';
import {loadExport} from '../../../packages/chat-insights/importers.mjs';
import {modelView,updateLearning,settings} from '../../../packages/chat-insights/learning-store.mjs';
import {trainBehavior} from '../../../packages/chat-insights/behavior-model.mjs';
import {updatePersona,personaView,exampleChoices} from '../../../packages/chat-insights/persona.mjs';
import {noteGenerated,qqPersonalContext} from '../../../packages/chat-insights/personal-context.cjs';
import {Sharing} from '../server/sharing.mjs';
import {describeImage} from '../server/vision.mjs';
import {InsightManager} from '../server/chat-insights.mjs';
import {startServer} from '../server/index.mjs';
import {attachStudio} from '../../../plugins/wechaty-studio/index.mjs';
import gateModule from '../../../packages/reply-control/core.cjs';
import {EventEmitter} from 'node:events';

const day=86400000,zero=Date.parse('2026-08-01T10:00:00+08:00');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k3ioAAAAASUVORK5CYII=';
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'behavior-test-'));
  const store=new InsightStore(path.join(root,'.local/chat-insights/insights.sqlite'));
  const share=new Sharing({store,demo:true,settings:{}},{},{timer:false});
  t.after(async()=>{await share.close();store.close();fs.rmSync(root,{recursive:true,force:true});});
  const add=(platform,owner,peer,rows=[])=>{
    const header={selfId:owner,peerId:peer,platform,account:owner};
    const data={header,participants:[{id:owner},{id:peer}],sources:[{file:'test'}],quality:{},digest:String(rows.length),
      rows:rows.map((r,i)=>({id:String(i),actor:'self',ts:zero+i*1000,origin:'typed',authorKind:'human',type:'text',text:'好耶',fingerprint:String(i),...r}))};
    return store.importData(data).datasetId;
  };
  const change=(id,data)=>updatePersona(store,id,{revision:personaView(store,id).revision,...data});
  const learn=(id,data)=>updateLearning(store,id,{revision:settings(store.db,id).revision,profileRevision:personaView(store,id).revision,...data});
  return {root,store,share,add,change,learn};
}
function timeline(n){
  return Array.from({length:n},(_,i)=>[
    {actor:i%2?'self':'peer',text:'周末去打球吗？',ts:zero+i*day},
    {actor:i%2?'peer':'self',text:'好耶，去呀',ts:zero+i*day+30000},
    {actor:'self',text:'好耶',ts:zero+i*day+32000}
  ]).flat();
}
test('same-account aggregate, chronological replay and version rollback retain the selected model',t=>{
  const {store,add,learn,change}=fixture(t);
  const id=add('qq','100001','100002',timeline(15));
  const foreign=add('qq','200001','100004',timeline(4));
  const background=add('qq','100001','100003',timeline(2).concat(Array.from({length:6},(_,i)=>({ts:zero+100*day+i,text:'晚出现的样本'.repeat(4)}))));
  assert.throws(()=>trainBehavior(store,{datasetId:id,config:{baseline:[foreign]}}),/基准/);
  const task=trainBehavior(store,{datasetId:id,config:{baseline:[background]}});
  const v=modelView(store,id),r=v.report;
  assert.equal(v.baselines.length,1);assert.equal(r.local.messages,30);
  assert.equal(r.local.opens,7);assert.equal(r.local.peerOpens,7);assert.equal(r.local.openInterval.median,48);
  assert.equal(r.local.interval.median,2);assert.equal(r.policy.period,48);assert.deepEqual(r.policy.hours,[10]);
  assert.equal(r.local.delay.n,15);assert.equal(r.replay.train,24);assert.equal(r.replay.heldOut,6);
  // Earlier background lengths [5,2,7,2] have median 3.5. The held-out
  // lengths [5,2,7,2,5,2] yield 11/6 MAE even with six much later outliers.
  assert.equal(r.baseline.length.median,24);
  assert.equal(r.replay.scores.length.baseline,Number((11/6).toFixed(2)));
  assert.equal(r.replay.scores.length.n,6);
  assert.ok(task.added);assert.equal(personaView(store,id).counts.approved,0);
  assert.equal(trainBehavior(store,{datasetId:id,config:{baseline:[background]}}).reused,true);
  learn(id,{action:'select',modelId:task.modelId});
  const first=personaView(store,id).preview;assert.match(first,/行为参考/);
  change(id,{action:'publish',confirm:true,account:'100001',peer:'100002'});
  const next=trainBehavior(store,{datasetId:id,config:{end:'2026-08-07'}});
  assert.equal(modelView(store,id).selected,task.modelId);
  assert.equal(personaView(store,id).live.changed,false);
  learn(id,{action:'select',modelId:next.modelId});assert.equal(personaView(store,id).live.changed,true);
  learn(id,{action:'select',modelId:task.modelId});assert.equal(personaView(store,id).preview,first);
  learn(id,{action:'select',modelId:null});assert.equal(personaView(store,id).live,null);
  assert.throws(()=>learn(foreign,{action:'select',modelId:task.modelId}),/不属于/);
});

test('right-censoring, unknown and generated senders do not bridge a turn or seed catchphrases',t=>{
  const {root,store,add}=fixture(t);
  const id=add('qq','100001','100002',[
    {actor:'peer'},{authorKind:'ai'},{actor:'peer'},{authorKind:'unknown'},
    {ts:Date.now(),text:'来自程序'},{ts:Date.now()+20,text:'本人写的'},{actor:'peer',ts:Date.now()+30}]);
  noteGenerated(root,'qq','100001','100002','来自程序');
  noteGenerated(root,'qq','100001','100003','本人写的');
  trainBehavior(store,{datasetId:id});
  const r=modelView(store,id).report;
  assert.equal(r.provenance.generated,2);assert.equal(r.provenance.unknown,1);
  assert.equal(r.local.messages,1);assert.equal(r.local.replyN,0);assert.equal(r.policy.enough,false);
  assert.deepEqual(exampleChoices(store,id).items.map(m=>m.text).sort(),['好耶','本人写的'].sort());
  assert.equal(r.candidates,0);
  assert.throws(()=>trainBehavior(store,{datasetId:id,config:{trustThrough:'2099-12-01'}}),/未来/);
  const old=add('qq','100001','100005',[{authorKind:'unknown'}]);
  assert.throws(()=>trainBehavior(store,{datasetId:old}),/手写/);
  assert.equal(trainBehavior(store,{datasetId:old,config:{trustThrough:'2026-08-01'}}).messages,1);
});

test('linking only shares individually approved memories and revokes stale private snapshots and plans',t=>{
  const {store,add,learn,change,share,root}=fixture(t),wx=add('wechat','wx_owner','wx_friend'),qq=add('qq','100001','100002');
  const other=add('qq','100001','100003');
  change(wx,{action:'add',kind:'memory',text:'对方喜欢羽毛球'});
  change(wx,{action:'add',kind:'style',text:'微信专属语气'});
  change(qq,{action:'base',text:'QQ 专属语气'});
  assert.throws(()=>learn(qq,{action:'link',confirm:true,other}),/核对/);
  learn(qq,{action:'link',confirm:true,other:wx});
  assert.equal(modelView(store,wx).pair,qq);
  assert.doesNotMatch(personaView(store,qq).preview,/羽毛球/);
  assert.throws(()=>learn(other,{action:'link',other:wx,confirm:true}),/已有/);
  const rows=personaView(store,wx).items,key=rows.find(r=>r.kind==='memory').id;
  const shareItem=(item,enable)=>learn(wx,{action:'shareMemory',other:qq,enable,item});
  assert.throws(()=>shareItem(rows.find(r=>r.kind==='style').id,true),/长期记忆/);
  shareItem(key,true);
  const publish=()=>change(qq,{action:'publish',confirm:true,account:'100001',peer:'100002'});
  publish();
  const live=()=>qqPersonalContext(root,'100001','private:100002','羽毛球');
  assert.match(live(),/羽毛球/);assert.doesNotMatch(live(),/微信专属/);
  assert.equal(share.seeds(qq).length,0);
  shareItem(key,false);assert.equal(live(),'');
  shareItem(key,true);publish();
  change(wx,{action:'review',ids:[key],state:'approved',text:'对方喜欢篮球'});
  assert.equal(live(),'');assert.equal(modelView(store,qq).incoming.length,0);
  shareItem(key,true);publish();
  learn(qq,{action:'unlink',other:wx});
  assert.equal(live(),'');assert.equal(modelView(store,wx).pair,null);
  assert.equal(personaView(store,wx).counts.memory,1);
});
test('annotations require consent, are scoped and require review before recommending',async t=>{
  const {share,add}=fixture(t),id=add('qq','100001','100002'),other=add('qq','100001','100003');
  const call=body=>share.action(id,{revision:0,...body});
  const {id:media}=await call({action:'upload',label:'演示图片',kind:'sticker',content:png});
  await assert.rejects(call({action:'vision',media,labelRevision:0}),/确认/);
  const tag=await call({action:'vision',media,labelRevision:0,confirm:true});
  assert.equal(share.vision.recommend(id,'太好了').length,0);
  await call({action:'label',media,info:tag.info,approve:true,labelRevision:1});
  assert.equal(share.vision.recommend(id,'太好了')[0].standalone,true);
  assert.equal(share.vision.recommend(id,'太好了，怎么回事？')[0].standalone,false);
  assert.equal(share.vision.recommend(other,'太好了').length,0);
  await assert.rejects(call({action:'vision',media,labelRevision:2,confirm:true}),/已有/);
  const args={asset:share.media(id,media,true),source:'ollama',model:'local-vision',
    fetcher:async(url,options)=>{assert.equal(url,'http://127.0.0.1:11434/api/chat');
      const data=JSON.parse(options.body);assert.equal(data.messages[0].images[0],png);
      return Response.json({message:{content:JSON.stringify(tag.info)}});}};
  assert.deepEqual(await describeImage(args),tag.info);
  await assert.rejects(describeImage({...args,fetcher:async()=>Response.json({message:{content:'{}'}})}),/标签/);
  const provider={mode:'api',baseUrl:'http://127.0.0.1:9876/v1',model:'fixture'};
  assert.deepEqual(await describeImage({...args,provider,source:'api',fetcher:async(url,opt)=>{
    assert.ok(url.endsWith('/chat/completions'));assert.match(JSON.parse(opt.body).messages[0].content[1].image_url.url,/^data:image\/png/);
    return Response.json({choices:[{message:{content:JSON.stringify(tag.info)}}]});
  }}),tag.info);
});

test('Wechaty transport sends through an authenticated host only for the bound private peer',async t=>{
  const {root,store,share,add,change}=fixture(t);
  const id=add('wechat','wx_owner','wx_friend');
  change(id,{action:'base',text:'简短回复'});
  change(id,{action:'publish',transport:'wechaty',account:'wx_owner_ab',peer:'wx_friend',confirm:true});
  const bot=new EventEmitter(),out=[];
  bot.currentUser={id:'wx_owner'};
  bot.Contact={find:async({id})=>({id,say:async content=>out.push(content)})};
  gateModule.atomic(path.join(root,'.local/reply-control/state.json'),{enabled:true,epoch:2});
  const plugin=attachStudio({bot,FileBox:{fromBuffer:(b,n)=>({n,b})},root,account:'wx_owner_ab',selfId:'wx_owner',
    peers:['wx_friend'],poll:false,reply:async({profile})=>profile.includes('简短回复')?'received':''});
  t.after(()=>plugin.close());await plugin.ready;
  const input={id:'first',self:()=>false,talker:()=>({id:'wx_friend'}),listener:()=>bot.currentUser,room:()=>null,text:()=>'hello',date:()=>new Date()};
  await plugin.receive({...input,room:()=>({})});
  await plugin.receive({...input,talker:()=>({id:'other'})});
  assert.equal(out.length,0);
  await plugin.receive(input);await plugin.receive(input);
  assert.deepEqual(out,['received']);
  const media=await share.action(id,{action:'upload',kind:'image',label:'example',content:png,revision:share.profile(id).revision});
  share.demo=false;share.manager={replyControl:{gate:{state:()=>({enabled:true,epoch:2})}}};
  const put=()=>share.queue(share.profile(id),'manual','随手拍',media.id,{channel:'wechat-wechaty',epoch:2,meta:{count:1}});
  put();assert.equal(await plugin.dispatch(),'submitted');assert.equal(out[1].b.toString('base64'),png);assert.equal(out[2],'随手拍');
  put();bot.currentUser={id:'different'};await plugin.dispatch();assert.equal(out.length,3);
  gateModule.atomic(path.join(root,'.local/reply-control/state.json'),{enabled:false,epoch:3});
  bot.currentUser={id:'wx_owner'};await plugin.dispatch();assert.equal(out.length,3);
  plugin.close();assert.equal(bot.listenerCount('message'),0);
});

async function waitForJob(manager,id){
  for(let i=0;i<220;i++){
    const job=manager.jobs.get(id);
    if(job&&['completed','failed','cancelled'].includes(job.status)){assert.equal(job.status,'completed',job.message);return job;}
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  throw new Error('job timeout');
}
test('an opted-in new import builds a candidate without overwriting the active version',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'auto-learning-'));
  const file=path.join(root,'example.json');
  const layout={studioRoot:root,qqRoot:root,wechatRoot:root,qceRoot:root,dshRoot:root,node:process.execPath};
  const manager=new InsightManager(layout,{},{stateRoot:path.join(root,'state'),roots:[root]});await manager.ready;
  t.after(async()=>{await manager.close();fs.rmSync(root,{recursive:true,force:true});});
  function write(n){
    const messages=Array.from({length:n},(_,i)=>({sender:{uid:i%2?'b':'a'},authorKind:i===12?'ai':'unknown',id:String(i+1),timestamp:zero+i*day,
      type:'text',content:{elements:[{type:'text',text:{content:'好耶！'}}]}}));
    fs.writeFileSync(file,JSON.stringify({chatInfo:{type:'private',selfUid:'a',peerUid:'b',selfUin:'100001'},messages}));
  }
  write(10);
  const {datasetId}=manager.store.importData(await loadExport(file,[root]));
  const first=trainBehavior(manager.store,{datasetId,config:{trustThrough:'2026-08-10',auto:true,learnNew:true}});
  updateLearning(manager.store,datasetId,{action:'select',modelId:first.modelId,revision:1,profileRevision:1});
  write(16);
  const submitted=await manager.create('import',{source:file});
  await waitForJob(manager,submitted.id);
  for(let i=0;!manager.jobs.get(submitted.id).result.behaviorJobId&&i<100;i++)await new Promise(r=>setTimeout(r,10));
  await waitForJob(manager,manager.jobs.get(submitted.id).result.behaviorJobId);
  const v=modelView(manager.store,datasetId);
  assert.equal(v.versions.length,2);assert.equal(v.selected,first.modelId);assert.equal(v.report.provenance.unverifiedNew,2);
  assert.equal(v.report.provenance.generated,1);assert.equal(v.report.local.messages,7);
  assert.equal(personaView(manager.store,datasetId).counts.pending,2);
});

test('HTTP demo uses the same behavior worker, enforces auth, and renders cross-platform choices',async t=>{
  const app=await startServer({port:0,demo:true});t.after(()=>app.close());
  const cookie=(await fetch(app.url)).headers.get('set-cookie').split(';')[0];
  const headers={cookie,'content-type':'application/json','x-control-request':'1'};
  const id=app.insights.demoDataset,url=app.url+'/api/insights/persona/'+id+'/learning';
  assert.equal((await fetch(url)).status,401);
  const job=await fetch(app.url+'/api/insights/jobs',{method:'POST',headers,body:JSON.stringify({action:'behavior',datasetId:id})}).then(r=>r.json());
  await waitForJob(app.insights,job.id);
  const data=await fetch(url,{headers}).then(r=>r.json());
  assert.equal(data.report.local.messages,8);assert.equal(data.others[0].platform,'wechat');
  assert.equal((await fetch(url,{method:'PUT',headers,body:JSON.stringify({revision:0,action:'stopLearning'})})).status,409);
});
