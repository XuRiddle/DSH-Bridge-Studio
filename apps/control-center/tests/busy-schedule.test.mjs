import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BusySettings } from '../server/reply-control.mjs';
import { startServer } from '../server/index.mjs';
import { InsightStore } from '../../../packages/chat-insights/store.mjs';
import { busySchedule, busyView, updateBusy } from '../../../packages/chat-insights/busy-overrides.mjs';
import { validateWindows } from '../../../packages/chat-insights/busy-schedule.mjs';
import { personaView, updatePersona } from '../../../packages/chat-insights/persona.mjs';
import { attachStudio } from '../../../plugins/wechaty-studio/index.mjs';
import control from '../../../packages/reply-control/core.cjs';

const monday=Date.parse('2026-12-14T00:00:00+08:00');
const minute=60000, hour=60*minute;
const policy=(probability=100,minMinutes=1,maxMinutes=minMinutes)=>({probability,minMinutes,maxMinutes});
const slot=(label,start,end,extra={})=>({label,start,end,days:[1,2,3,4,5,6,7],
  replyProbability:100,...policy(),...extra});
const sleep=slot('睡眠','23:00','07:00',{replyProbability:0});

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-hours-'));
  const store=new InsightStore(path.join(root,'.local/chat-insights/insights.sqlite'));
  const gate=new control.ReplyGate(root,'qq-main');
  const settings=new BusySettings(gate.busyFile);
  const global=settings.save({...policy(100,9),revision:0});
  control.atomic(gate.file,{enabled:true,epoch:1});
  t.after(()=>{ gate.close();store.close();fs.rmSync(root,{recursive:true,force:true}); });
  const add=(peerId,relation='classmate',account='100001',platform='qq')=>store.importData({
    header:{peerId,selfId:account,account,platform},participants:[{id:account},{id:peerId}],
    quality:{},sources:[{file:'fixture'}],rows:[],digest:'fixture'
  },{relation}).datasetId;
  const schedule=(id,body)=>busySchedule(store,id,global,body);
  const save=(id,scope,windows)=>schedule(id,{scope,windows,revision:schedule(id).revision});
  const ordinary=id=>busyView(store,id,global);
  const regular=(id,scope,policy)=>updateBusy(store,id,{revision:ordinary(id).revision,scope,policy},global);
  const persona=(id,body)=>updatePersona(store,id,{revision:personaView(store,id).revision,...body});
  return {root,store,gate,add,schedule,save,ordinary,regular,persona,global};
}

test('UTC+8 windows are half-open and Sunday sleep carries into Monday only',()=>{
  const match=now=>control.activeWindow({global:[{...sleep,days:[7]}]},now)?.window.label;
  assert.equal(match(monday-hour-1),undefined);
  assert.equal(match(monday-hour),'睡眠');
  assert.equal(match(monday),'睡眠');
  assert.equal(match(monday+7*hour-1),'睡眠');
  assert.equal(match(monday+7*hour),undefined);
  assert.equal(match(monday+23*hour),undefined);
  assert.equal(match(monday+6*24*hour+6*hour),undefined);
  const course=slot('早课','08:30','10:00',{days:[1,3]});
  assert.equal(control.activeWindow({global:[course]},monday+510*minute).window.label,'早课');
  assert.equal(control.activeWindow({global:[course]},monday+10*hour),null);
  assert.equal(control.activeWindow({global:[course]},monday+33*hour),null);
});

test('malformed, overlapping or duplicate weekdays are rejected, adjacent and disjoint windows remain legal',()=>{
  const sunday={...sleep,days:[7]}, mondayMorning=slot('早课','07:00','10:00',{days:[1]});
  assert.equal(validateWindows([sunday,mondayMorning,{...sunday,days:[5]}]).length,3);
  assert.throws(()=>validateWindows([sunday,{...mondayMorning,start:'06:59'}]),/重叠/);
  assert.throws(()=>validateWindows([sleep,slot('凌晨','01:00','02:00')]),/重叠/);
  assert.throws(()=>validateWindows(Array(33).fill(sleep)),/32/);
  for (const patch of [{days:[]},{days:[0]},{days:[1,1]},{days:['2']},{days:[8]},{days:[2.5]},
    {label:' '},{label:'a'.repeat(25)},{start:'24:00'},{end:'1:00'},{end:'12:60'},{end:'23:00'},
    {replyProbability:'0'},{replyProbability:-1},{replyProbability:101},{probability:NaN},
    {minMinutes:-1},{minMinutes:9,maxMinutes:4},{maxMinutes:1441}])
    assert.throws(()=>validateWindows([{...sleep,...patch}]));
  const boundary={...sleep,replyProbability:25};
  assert.equal(control.skipReply(boundary,()=>0.2499),false);
  assert.equal(control.skipReply(boundary,()=>0.25),true);
  const never=()=>assert.fail('unnecessary draw');
  assert.equal(control.skipReply(sleep,never),true);
  assert.equal(control.skipReply(mondayMorning,never),false);
});

test('a time exception can pierce global sleep, leases resolve the recipient and clearing a window restores the next layer',t=>{
  const {gate,add,save,schedule,regular,ordinary,persona}=fixture(t);
  const a=add('100002'), b=add('100003'), c=add('100004','partner');
  regular(a,'contact',policy(100,6));
  const ordinaryRevision=ordinary(a).revision;
  const relation=slot('同学晚间','22:00','23:45',{...policy(100,2)});
  const exception=slot('单独例外','23:00','23:15',{...policy(0)});
  save(null,'global',[sleep]);
  save(a,'relation',[relation]);
  save(a,'contact',[exception]);
  assert.equal(ordinary(a).revision,ordinaryRevision);
  t.mock.timers.enable({apis:['Date'],now:monday+23*hour});
  const delay=(peer,account='100001')=>{
    const key='private:'+peer;
    gate.clearBusy(key);
    const result=gate.busyUntil(key,account);
    return result>0?(result-Date.now())/minute:result;
  };
  assert.equal(schedule(a).current.source,'contact');
  assert.equal(ordinary(a).current.window.label,'单独例外');
  assert.equal(delay('100002'),0);
  assert.equal(delay('100003'),2);
  assert.equal(delay('100004'),-1);
  assert.equal(delay('100002','200001'),-1);
  assert.equal(delay('100099'),-1);
  assert.equal(gate.quietNow('private:100004','100001'),true);
  assert.equal(gate.quietNow('group:100004','100001'),false);
  assert.equal(schedule(c).current.policy.replyProbability,0);
  save(a,'contact',[]);
  assert.equal(delay('100002'),2);
  assert.equal(schedule(a).current.source,'relation');
  t.mock.timers.tick(45*minute);
  assert.equal(delay('100002'),-1);
  assert.equal(schedule(a).current.source,'global');
  t.mock.timers.tick(435*minute);
  assert.equal(delay('100002'),6);
  assert.equal(ordinary(a).current.window,null);
  assert.equal(delay('100003'),9);
  assert.equal(schedule(b).schedules.relation.length,1);
  persona(b,{action:'relation',relation:'partner'});
  assert.deepEqual(schedule(b).schedules.relation,[]);
});

test('an in-progress wait keeps its first deadline until a zero-reply period cancels it',t=>{
  const {gate,save,add}=fixture(t);
  add('100002');
  save(null,'global',[slot('晚自习','20:00','22:59',{...policy(100,5)}),sleep]);
  t.mock.timers.enable({apis:['Date'],now:monday+22*hour+58*minute});
  const until=()=>gate.busyUntil('private:100002','100001');
  const deadline=until();
  assert.equal(deadline,Date.now()+5*minute);
  t.mock.timers.tick(minute);
  assert.equal(until(),deadline);
  t.mock.timers.tick(minute);
  assert.equal(until(),-1);
  assert.equal(gate.busyDeadlines.size,0);
  t.mock.timers.tick(8*hour);
  assert.equal(until(),Date.now()+9*minute);
});

test('scheduled writes protect relation changes, share revisions and preserve regular presets',t=>{
  const {root,add,save,schedule,regular,ordinary,persona,global}=fixture(t);
  const a=add('100002'), b=add('100003'), other=add('100002','classmate','200001');
  const old=schedule(a).revision;
  regular(a,'contact',policy(0));
  assert.equal(old,schedule(a).revision);
  save(b,'relation',[sleep]);
  assert.throws(()=>schedule(a,{scope:'relation',windows:[],revision:old}),{status:409});
  assert.deepEqual(schedule(other).schedules.relation,[]);
  assert.throws(()=>save(a,'global',[sleep]));
  assert.throws(()=>save(null,'contact',[sleep]));
  assert.throws(()=>save(a,'relation',[sleep,sleep]),/重叠/);
  assert.deepEqual(schedule(a).schedules.relation,[sleep]);
  const before=schedule(a).revision;
  persona(a,{action:'relation',relation:'partner'});
  assert.throws(()=>schedule(a,{revision:before,scope:'relation',windows:[sleep]}),{status:409});
  assert.equal(ordinary(a).contact.probability,0);
  const reopened=new InsightStore(path.join(root,'.local/chat-insights/insights.sqlite'));
  try { assert.deepEqual(busySchedule(reopened,b,global).schedules.relation,[sleep]); }
  finally { reopened.close(); }
});

test('Wechaty suppresses sleep arrivals and rechecks the clock on timer release and after generation',async t=>{
  const {root,add,save,persona}=fixture(t);
  const id=add('wx_peer','', 'wx_me','wechat');
  persona(id,{action:'base',text:'example'});
  persona(id,{action:'publish',account:'wx_me',peer:'wx_peer',transport:'wechaty',confirm:true});
  save(null,'global',[sleep]);
  const bot=new EventEmitter(),sent=[],calls=[];
  bot.currentUser={id:'wx_me'};
  bot.Contact={find:async({id})=>({id,say:async text=>sent.push(text)})};
  t.mock.timers.enable({apis:['setTimeout','Date'],now:monday+22*hour+59*minute});
  const plugin=attachStudio({bot,root,account:'wx_me',selfId:'wx_me',peers:['wx_peer'],poll:false,
    FileBox:{fromBuffer(){}},reply:async({text})=>{calls.push(text);save(null,'global',[slot('临时休息','06:00','10:00',{replyProbability:0})]);return text;}});
  try {
    await plugin.ready;
    const msg=text=>plugin.receive({id:text,text:()=>text,room:()=>null,self:()=>false,date:()=>new Date(),
      talker:()=>({id:'wx_peer'}),listener:()=>bot.currentUser});
    await msg('delayed');
    t.mock.timers.tick(10*minute);
    await new Promise(resolve=>setImmediate(resolve));
    await msg('night');
    t.mock.timers.tick(8*hour);
    assert.deepEqual(calls,[]);
    save(null,'global',[slot('出门','07:00','07:30',{probability:0})]);
    await msg('new turn');
    assert.deepEqual(calls,['new turn']);
    assert.deepEqual(sent,[]);
  } finally {plugin.close();}
});

test('schedule HTTP API is authenticated, scoped and independent of the takeover switch',async t=>{
  const app=await startServer({port:0,demo:true});
  t.after(()=>app.close());
  const global=app.url+'/api/reply-control/busy/schedule';
  const peer=app.url+'/api/insights/persona/'+app.insights.demoDataset+'/busy/schedule';
  const cookie=(await fetch(app.url)).headers.get('set-cookie').split(';')[0];
  const headers={cookie,'x-control-request':'1','content-type':'application/json'};
  const put=(url,revision,scope,windows)=>fetch(url,{method:'PUT',headers,body:JSON.stringify({revision,scope,windows})});
  assert.equal((await fetch(global)).status,401);
  const initial=await (await fetch(global,{headers})).json();
  assert.equal(initial.current.window,null);
  assert.equal((await put(global,initial.revision,'global',[sleep])).status,200);
  assert.equal((await put(global,initial.revision,'global',[])).status,409);
  const chat=await (await fetch(peer,{headers})).json();
  assert.deepEqual(chat.schedules.global,[sleep]);
  assert.equal((await put(peer,chat.revision,'relation',[sleep])).status,400);
  assert.equal((await put(peer,chat.revision,'contact',[sleep])).status,200);
  assert.equal((await app.manager.replyControl.snapshot()).enabled,false);
});
