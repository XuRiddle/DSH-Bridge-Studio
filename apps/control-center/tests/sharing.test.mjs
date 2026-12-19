import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { startServer } from '../server/index.mjs';
import { Sharing } from '../server/sharing.mjs';
import { InsightStore } from '../../../packages/chat-insights/store.mjs';
import { exampleChoices, updatePersona, personaView } from '../../../packages/chat-insights/persona.mjs';
import control from '../../../packages/reply-control/core.cjs';
import { dispatchShare } from '../../../packages/chat-insights/qq-sharing.cjs';
import { busySchedule } from '../../../packages/chat-insights/busy-overrides.mjs';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k3ioAAAAASUVORK5CYII=';
const HOUR=3600000;

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-share-'));
  const store=new InsightStore(path.join(root,'.local/chat-insights/insights.sqlite'));
  const id='a'.repeat(32),peer='100002',account='100001',other='b'.repeat(32);
  const gate=control.createGate(root,'qq-main');
  let now=Date.now();
  const state=epoch=>control.atomic(gate.file,{enabled:true,epoch});
  state(1);
  const integrations={qqConfig:async()=>({snowluma:{expectedSelfQQ:account},allow:{private:[peer]}}),
    replyControl:{gate,snapshot:async()=>({...gate.state(),adapters:[{channel:'qq-main',online:true,phase:'active',appliedEpoch:gate.state().epoch}]})}};
  const insights={store,settings:{},demo:false};
  const prompts=[];
  const service=new Sharing(insights,integrations,{timer:false,clock:()=>now,model:async p=>{prompts.push(p);return '{"text":"周六去打球不？"}';}});
  t.after(async()=>{await service.close();store.close();fs.rmSync(root,{recursive:true,force:true});});
  for(const key of [id,other])store.db.prepare("INSERT INTO datasets VALUES(?,?,1,'today')")
    .run(key,JSON.stringify({platform:'qq',account,peerId:key===id?peer:'100003',selfId:account}));
  const profile=input=>updatePersona(store,id,{...input,revision:service.profile(id).revision});
  const publish=()=>profile({action:'publish',confirm:true,account,peer});
  profile({action:'add',kind:'memory',text:'对方爱打羽毛球'});profile({action:'add',kind:'topic',text:'课程'});publish();
  let count=0;
  const record=(at=now,hash='')=>control.atomic(path.join(gate.conversation('private:'+peer),'meta.json'),
    {key:'private:'+peer,count:++count,updatedAt:at,lastPeerAt:at,lastPeerHash:hash,pending:false});
  record(now-4*HOUR);
  const act=body=>service.action(id,{...body,revision:service.profile(id).revision});
  const push=(draft,media=null)=>act({action:'send',confirm:true,account,peer,media,id:draft.id,text:'看这个'});
  const dispatch=deliver=>dispatchShare({gate,account,deliver});
  return {id,other,store,profile,publish,service,prompts,act,push,dispatch,gate,record,state,setTime:t=>now=t};
}
test('sample phrases must belong to the current account and preserve actual punctuation',t=>{
  const {store,id,profile}=fixture(t);
  for(const [m,actor,text] of [['1','self','好哇！！'],['2','peer','对方的回答'],['3','self','验证码 000000']]){
    store.db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)').run(id,m,123,actor,m,JSON.stringify({id:m,actor,ts:123,text,type:'text',origin:'typed'}));
  }
  assert.deepEqual(exampleChoices(store,id).items.map(i=>i.id),['1']);
  assert.throws(()=>profile({action:'example',messageId:'2'}),/本人/);
  profile({action:'example',messageId:'1'});
  const v=personaView(store,id);
  assert.ok(v.live.changed);assert.match(v.preview,/好哇！！/);
});
test('media is scoped, with a single idempotent claim, no arbitrary path and no replay',async t=>{
  const {service,id,other,act,push,dispatch}=fixture(t);
  await assert.rejects(act({action:'upload',kind:'image',label:'坏图',content:'wrong'}));
  const {id:media}=await act({action:'upload',kind:'sticker',label:'打气',content:png});
  assert.throws(()=>service.media(other,media),/素材/);
  assert.throws(()=>service.media(id,'../../secret'),/素材/);
  const draft=await act({action:'write',text:'',media});
  await assert.rejects(act({action:'send',confirm:true,account:'100001',peer:'100003',media,id:draft.id,text:''}),/核对/);
  await push(draft,media);
  let calls=0;
  const deliver=({mark,key,image})=>{mark();calls++;assert.equal(key,'private:100002');assert.equal(image.toString('base64'),png);};
  await Promise.all([dispatch(deliver),dispatch(deliver)]);
  assert.equal(calls,1);assert.equal(service.view(id).records[0].status,'submitted');
  await assert.rejects(push(draft,media),/过期/);
});
test('changed conversations, epoch, disabled profiles, archive and uncertain outcomes never retry',async t=>{
  const {act,push,dispatch,profile,record,state,gate,service,id}=fixture(t);
  const enqueue=async()=>push(await act({action:'write',text:'test'}));
  const bad=()=>assert.fail('unexpected delivery');
  await enqueue();state(2);assert.equal(await dispatch(bad),'blocked');
  await enqueue();record();assert.equal(await dispatch(bad),'blocked');
  await enqueue();assert.equal(await dispatch(({mark})=>{mark();throw Error('unconfirmed');}),'unknown');
  await dispatch(bad);
  const {id:media}=await act({action:'upload',kind:'image',label:'图',content:png});
  await push(await act({action:'write',text:'test',media}),media);
  await act({action:'archive',media});await dispatch(bad);
  assert.throws(()=>service.media(id,media));
  await enqueue();profile({action:'disable'});await dispatch(bad);
  control.atomic(gate.file,{enabled:false,epoch:3});
  await assert.rejects(enqueue(),/核对/);
});
test('plans respect quiet hours, activity, approval, reply gaps, and take only the authorized seed',async t=>{
  const {service,id,act,record,setTime,prompts,profile}=fixture(t);
  const start=Date.parse('2026-12-01T10:00:00+08:00');setTime(start);record(start-HOUR);
  const seeds=[service.seeds(id).find(s=>s.kind==='memory').id];
  await assert.rejects(act({action:'plan',mode:'auto',period:24,seeds}),/授权/);
  await act({action:'plan',mode:'auto',period:24,seeds,confirm:true});
  setTime(start+23*HOUR);await service.tick();
  setTime(start+36*HOUR);await service.tick();
  assert.equal(prompts.length,0);
  setTime(start+48*HOUR);record(start+47*HOUR);await service.tick();assert.equal(prompts.length,0);
  setTime(start+51*HOUR);await service.tick();
  assert.equal(prompts.length,1);assert.match(prompts[0],/羽毛球/);assert.doesNotMatch(prompts[0],/课程/);
  assert.equal(service.view(id).records[0].status,'queued');
  setTime(start+75*HOUR);await service.tick();assert.equal(prompts.length,1);
  record(start+70*HOUR);await service.tick();assert.equal(prompts.length,2);
  profile({action:'disable'});assert.equal(service.view(id).plan.mode,'off');
});
test('a matching sticker is scoped to a fresh incoming message, with a cooldown and no retroactive sends',async t=>{
  const {act,service,id,gate,record,setTime}=fixture(t);
  const start=Date.now()-12000;setTime(start);
  const {id:media}=await act({action:'upload',kind:'sticker',content:png,label:'收到'});
  await act({action:'reaction',media,confirm:true,trigger:'哈哈哈'});
  record(start+10,'unknown');setTime(start+100);await service.tick();assert.equal(service.view(id).records.length,0);
  gate.record('private:100002',{direction:'peer',text:'哈哈哈',id:'1'});
  setTime(Date.now()+100);await service.tick();await service.tick();assert.equal(service.view(id).records.length,1);
  assert.equal(service.view(id).records[0].media,media);
  await act({action:'reaction',media,trigger:''});assert.equal(service.view(id).records[0].status,'expired');
});
test('zero-reply periods block trigger stickers both at detection and after queuing, without blocking a manual draft',async t=>{
  const {act,service,id,gate,store,dispatch,setTime,push}=fixture(t);
  const base=Date.parse('2026-12-14T06:59:57+08:00');
  t.mock.timers.enable({apis:['Date'],now:base});
  setTime(base-100);
  const rules=windows=>busySchedule(store,null,control.defaultBusy,{
    scope:'global',revision:busySchedule(store,null,control.defaultBusy).revision,windows});
  const slot={label:'睡眠',days:[7],start:'23:00',end:'07:00',replyProbability:0,probability:0,minMinutes:0,maxMinutes:0};
  rules([slot]);
  const {id:media}=await act({action:'upload',kind:'sticker',content:png,label:'收到'});
  await act({action:'reaction',media,confirm:true,trigger:'哈哈哈'});
  gate.record('private:100002',{direction:'peer',text:'哈哈哈',id:'1'});
  setTime(base+100);
  await service.tick();
  assert.equal(service.view(id).records.length,0);
  t.mock.timers.tick(4000);
  setTime(Date.now());
  await service.tick();
  assert.equal(service.view(id).records.length,0);
  gate.record('private:100002',{direction:'peer',text:'哈哈哈',id:'2'});
  await service.tick();
  assert.equal(service.view(id).records[0].status,'queued');
  rules([{...slot,end:'08:00'}]);
  let sends=0;
  const deliver=({mark})=>{mark();sends++;};
  assert.equal(await dispatch(deliver),'blocked');
  assert.equal(sends,0);
  await push(await act({action:'write',text:'手动发送'}));
  assert.equal(await dispatch(deliver),'submitted');
  assert.equal(sends,1);
});
test('share upload, local preview and demo compose use authenticated isolated storage',async t=>{
  const app=await startServer({port:0,demo:true});t.after(()=>app.close());
  const cookie=(await fetch(app.url)).headers.get('set-cookie').split(';')[0];
  const url=app.url+'/api/insights/persona/'+app.insights.demoDataset+'/share';
  const headers={cookie,'x-control-request':'1','content-type':'application/json'};
  const api=body=>fetch(url,{method:'POST',headers,body:JSON.stringify({revision:0,...body})});
  assert.equal((await fetch(url)).status,401);
  const {id}=await (await api({action:'upload',kind:'image',content:png,label:'示意'})).json();
  assert.ok(id);
  assert.equal((await fetch(url+'/'+id)).status,401);
  const preview=await fetch(url+'/'+id,{headers});assert.equal(preview.headers.get('content-type'),'image/png');
  assert.equal(Buffer.from(await preview.arrayBuffer()).toString('base64'),png);
  const draft=await (await api({action:'compose',media:id})).json();assert.equal(draft.status,'draft');
  assert.equal((await fetch(url,{headers}).then(r=>r.json())).drafts.length,1);
});

test('a fresh sticker trigger cannot survive a pause and resume',async t=>{
  const {service,id,state,gate,act,setTime}=fixture(t);
  setTime(Date.now()-3000);
  const {id:media}=await act({action:'upload',content:png,label:'打气',kind:'sticker'});
  await act({action:'reaction',media,trigger:'加油',confirm:true});
  gate.record('private:100002',{id:'p1',direction:'peer',text:'加油'});
  state(3);setTime(Date.now()+10);await service.tick();
  assert.equal(service.view(id).records.length,0);
  gate.record('private:100002',{id:'p2',direction:'peer',text:'加油'});
  setTime(Date.now()+20);await service.tick();
  assert.equal(service.view(id).records.length,1);
});
test('pause, disable, new incoming message or new manual draft invalidate an in-flight automatic opening',async t=>{
  for(const event of ['epoch','disable','peer','draft']){
    const {service,id,act,state,record,setTime}=fixture(t);
    const at=Date.parse('2026-12-02T10:00:00+08:00');setTime(at);record(at-HOUR);
    const seeds=[service.seeds(id)[0].id];await act({action:'plan',mode:'auto',period:24,seeds,confirm:true});
    setTime(at+24*HOUR);
    let called=0;
    service.model=async()=>{
      called++;
      if(event==='epoch')state(2);
      if(event==='disable')await act({action:'plan',mode:'off'});
      if(event==='peer')record();
      if(event==='draft')await act({action:'write',text:'my own draft'});
      return '{"text":"in-flight"}';
    };
    await service.tick();
    assert.equal(called,1);assert.equal(service.view(id).records.length,0);
  }
});
test('review-only plan never queues; first publication preserves a draft for explicit confirmation',async t=>{
  const {id,service,act,record,setTime,profile,publish,push}=fixture(t);
  profile({action:'disable'});
  const draft=await act({action:'write',text:'preview only'});
  publish();
  assert.equal(service.view(id).drafts.length,1);
  const start=Date.parse('2026-12-01T10:00:00+08:00');setTime(start);record(start-HOUR);
  await act({action:'discard',id:draft.id});
  await act({action:'plan',mode:'draft',period:24,seeds:[service.seeds(id)[0].id],confirm:true});
  setTime(start+24*HOUR);await service.tick();
  assert.equal(service.view(id).records.length,0);assert.equal(service.view(id).drafts.length,1);
  assert.equal(service.view(id).drafts[0].origin,'scheduled');
  await push(service.view(id).drafts[0]);
  assert.equal(service.view(id).records.find(r=>r.status==='queued').body,'看这个');
});

test('the latest-message recommender uses only a fresh bound peer without sending text to the label API',async t=>{
  const {id,service,gate,state,act}=fixture(t);
  const {id:media}=await act({action:'upload',kind:'sticker',label:'celebrate',content:png});
  await act({action:'label',media,labelRevision:0,approve:true,info:{
    emotion:'开心',meaning:'祝贺',usage:'好消息',audience:'好友',avoid:'严肃场景',keywords:['好耶'],standalone:true
  }});
  gate.record('private:100002',{id:'fresh',direction:'peer',text:'好耶！'});
  const result=await act({action:'latest'});
  assert.equal(result.matches[0].media,media);assert.equal(result.matches[0].standalone,true);
  assert.equal(service.view(id).records.length,0);
  state(2);await assert.rejects(act({action:'latest'}),/接管/);
  gate.record('private:100002',{id:'answered',direction:'self',text:'好耶'});
  await assert.rejects(act({action:'latest'}),/接管/);
});

test('the published behavior can delay an authorized plan, never shorten it or open one',async t=>{
  const {id,service,act,setTime,record,prompts}=fixture(t);
  const at=Date.parse('2026-12-01T10:00:00+08:00');
  const p=service.profile(id),published=JSON.parse(p.published);
  published.behavior={enough:true,period:72,hours:[11]};
  service.db.prepare('UPDATE persona_profiles SET published=? WHERE dataset=?').run(JSON.stringify(published),id);
  setTime(at);record(at-HOUR);await service.tick();
  assert.equal(prompts.length,0);
  await act({action:'plan',mode:'draft',seeds:[service.seeds(id)[0].id],confirm:true,period:24});
  setTime(at+25*HOUR);await service.tick();
  setTime(at+72*HOUR);await service.tick();assert.equal(prompts.length,0);
  setTime(at+73*HOUR);await service.tick();assert.equal(prompts.length,1);
  assert.equal(service.view(id).drafts.length,1);assert.equal(service.view(id).records.length,0);
});
