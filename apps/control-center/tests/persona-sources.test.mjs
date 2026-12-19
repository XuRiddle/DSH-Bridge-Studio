import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InsightStore } from '../../../packages/chat-insights/store.mjs';
import { personaView, updatePersona } from '../../../packages/chat-insights/persona.mjs';
import { extractPersona } from '../../../packages/chat-insights/persona-extract.mjs';
import { qqPersonalContext, qqProfile, renderProfile } from '../../../packages/chat-insights/personal-context.cjs';
import { settings, updateLearning } from '../../../packages/chat-insights/learning-store.mjs';
import { trainBehavior } from '../../../packages/chat-insights/behavior-model.mjs';
import { Sharing } from '../server/sharing.mjs';

const select=(promptSource,memorySource=promptSource,includeGeneral=true)=>({promptSource,memorySource,includeGeneral});

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-persona-sources-'));
  const file=path.join(root,'.local/chat-insights/insights.sqlite');
  const store=new InsightStore(file);
  const share=new Sharing({store,demo:true,settings:{}},{},{timer:false});
  t.after(async()=>{await share.close();store.close();fs.rmSync(root,{recursive:true,force:true});});
  function contact(peerId,relation='',{platform='qq',selfId='100001',...extra}={}) {
    const header={platform,selfId,account:selfId,peerId,...extra};
    const rows=['self','peer'].map((actor,i)=>({id:String(i),actor,ts:1789203600000+i*60000,
      origin:'typed',authorKind:'human',type:'text',text:i?'收到':'那就这么说啦',fingerprint:String(i)}));
    return store.importData({header,participants:[{id:selfId},{id:peerId}],sources:[{file:'fixture.json'}],
      quality:{},digest:'synthetic',rows},{relation,peerName:'联系人'+peerId}).datasetId;
  }
  const view=(id,selection)=>personaView(store,id,{selection});
  const put=(id,body)=>updatePersona(store,id,{revision:view(id).revision,...body});
  const learn=(id,body)=>updateLearning(store,id,{profileRevision:view(id).revision,revision:settings(store.db,id).revision,...body});
  const add=(id,text,scope)=>put(id,{action:'add',kind:'memory',text,scope});
  function publication(id,selection) {
    const v=view(id,selection);
    return {action:'publish',revision:v.revision,account:v.binding.account||v.binding.self,peer:v.binding.peer,
      confirm:true,confirmBorrow:true,selection:v.selection,previewToken:v.previewToken};
  }
  const publish=(id,selection)=>put(id,publication(id,selection));
  const runtime=(peer,query='')=>qqPersonalContext(root,'100001','private:'+peer,query);
  return {store,share,file,root,contact,view,put,learn,add,publication,publish,runtime};
}

test('only reviewed, explicitly scoped memories and the shared Prompt reach eligible contacts',t=>{
  const {contact,put,add,view}=fixture(t);
  const a=contact('100002','friend'),b=contact('100003','friend'),c=contact('100004','classmate');
  const other=contact('100005','friend',{selfId:'200001'}),wx=contact('100006','friend',{platform:'wechat'});
  const unverified=contact('100007','',{importWarning:'昵称来源'});
  put(a,{action:'relationPrompt',text:'朋友间的轻松语气'});
  put(a,{action:'base',text:'只给甲的称呼'});
  add(a,'甲喜欢钢琴');
  add(a,'朋友们约定去露营','relation');
  add(a,'我常喝乌龙茶','general');
  assert.equal(view(a).items.find(row=>row.text==='甲喜欢钢琴').scope,'private');
  assert.equal(view(b).relationPrompt,'朋友间的轻松语气');
  assert.deepEqual(view(b).sharedMemories.map(m=>m.scope).sort(),['general','relation']);
  assert.match(view(b).preview,/朋友间的轻松语气/);
  assert.match(view(b).preview,/【同关系共享】朋友们约定去露营/);
  assert.match(view(b).preview,/【账号通用】我常喝乌龙茶/);
  assert.doesNotMatch(view(b).preview,/只给甲|钢琴/);
  assert.match(view(c).preview,/乌龙茶/);
  assert.doesNotMatch(view(c).preview,/轻松语气|钢琴|露营/);
  assert.doesNotMatch(view(b,select(b,b,false)).preview,/乌龙茶/);
  assert.deepEqual(view(b,select(b,'none')).memoryPool,['我常喝乌龙茶']);
  assert.deepEqual(view(b,select(b,a,false)).memoryPool.sort(),['甲喜欢钢琴','朋友们约定去露营'].sort());
  assert.equal(view(b,select(b,'none',false)).memoryCount,0);
  assert.equal(view(unverified).canShare,false);
  for(const id of [other,wx,unverified]) {
    assert.equal(view(id).sharedMemories.length,0);
    assert.doesNotMatch(view(id).preview,/乌龙茶|轻松语气|钢琴|露营/);
    assert.ok(!view(b).sources.some(s=>s.id===id));
    assert.throws(()=>view(b,select(id,b)));
    assert.throws(()=>view(b,select(b,id)));
  }
  assert.throws(()=>add(unverified,'不应出现在其他会话','general'));
  const ungrouped=contact('100008');
  assert.throws(()=>add(ungrouped,'不能共享给未分组','relation'));
  assert.throws(()=>put(ungrouped,{action:'relationPrompt',text:'没有分组'}));
  assert.throws(()=>put(a,{action:'relation',relation:'constructor'}));
  assert.throws(()=>add(a,'不合法的作用范围','all'));
  assert.throws(()=>put(a,{action:'add',kind:'phrase',text:'不应共享',scope:'general'}));
  assert.equal(view(a).total,3);
});

test('model suggestions and reapproved memories require an explicit grant for cross-contact use',async t=>{
  const {store,contact,view,put,publish,runtime}=fixture(t);
  const a=contact('100002','friend'),b=contact('100003','friend');
  const item={kind:'memory',text:'本人偏好骑车出行',refs:[1],scope:'general'};
  await extractPersona(store,{datasetId:a},{
    provider:{dshProvider:'fixture',dshModel:'fixture'},model:async()=>JSON.stringify({items:[item]})
  });
  const candidate=view(a).items[0];
  assert.equal(candidate.state,'pending');
  assert.equal(candidate.scope,'private');
  const review={action:'review',ids:[candidate.id],state:'approved'};
  put(a,review);
  assert.doesNotMatch(view(b).preview,/骑车/);
  put(a,{...review,scope:'general'});
  publish(b);
  assert.match(runtime('100003'),/骑车/);
  put(a,{...review,state:'dismissed'});
  assert.equal(runtime('100003'),'');
  put(a,{...review,state:'pending'});
  put(a,review);
  assert.equal(view(a).items[0].scope,'private');
  assert.doesNotMatch(view(b).preview,/骑车/);
});

test('legacy publications and unscoped items keep their original target after reopening',t=>{
  const {store,file,contact,add,put,runtime}=fixture(t);
  const a=contact('100002'),b=contact('100003');
  const wx=contact('wx_peer','',{platform:'wechat',selfId:'wx_self'});
  put(a,{action:'base',text:'原有风格'});
  add(a,'旧库记忆');
  put(wx,{action:'base',text:'微信旧风格'});
  const snapshot=JSON.stringify({prefix:'原有风格',voice:'原有风格',memories:['旧库记忆']});
  store.db.prepare("UPDATE persona_profiles SET platform='qq',account='100001',peer='100002',published=?,published_at=? WHERE dataset=?")
    .run(snapshot,Date.now(),a);
  const adapter=JSON.stringify({prefix:'微信旧风格',voice:'微信旧风格',memories:[],transport:'wechaty'});
  store.db.prepare("UPDATE persona_profiles SET platform='wechat',account='wx_self',peer='wx_peer',published=?,published_at=? WHERE dataset=?")
    .run(adapter,Date.now(),wx);
  const reopened=new InsightStore(file);
  try {
    const v=personaView(reopened,a);
    assert.deepEqual(v.live.selection,select(a));
    assert.equal(v.live.changed,false);
    assert.equal(v.items[0].scope,'private');
    assert.equal(runtime('100002'),v.preview);
    assert.doesNotMatch(personaView(reopened,b).preview,/原有风格|旧库记忆/);
    assert.equal(runtime('100003'),'');
    const live=personaView(reopened,wx).live;
    assert.equal(live.changed,false);
    assert.equal(live.transport,'wechaty');
    assert.deepEqual(live.selection,select(wx));
  } finally {reopened.close();}
});

test('QQ switches voice and knowledge independently, preserves target behavior and restores its own profile',t=>{
  const {store,root,file,contact,view,put,learn,add,publish,runtime}=fixture(t);
  const a=contact('100002','close'),b=contact('100003','classmate');
  put(a,{action:'relationPrompt',text:'像老友那样聊天'});
  put(a,{action:'base',text:'甲的风格'});
  put(a,{action:'add',kind:'phrase',text:'妙哇'});
  put(a,{action:'example',messageId:'0'});
  put(a,{action:'add',kind:'topic',text:'摄影'});
  add(a,'甲爱爬山');
  put(b,{action:'base',text:'乙的风格'});
  put(b,{action:'add',kind:'topic',text:'课程'});
  add(b,'乙喜欢跳舞');
  const target=trainBehavior(store,{datasetId:b});
  learn(b,{action:'select',modelId:target.modelId});
  const voiceOnly=view(b,select(a,b)).preview;
  assert.match(voiceOnly,/像老友那样聊天/);
  assert.match(voiceOnly,/甲的风格/);
  assert.match(voiceOnly,/妙哇/);
  assert.match(voiceOnly,/那就这么说啦/);
  assert.match(voiceOnly,/课程/);
  assert.match(voiceOnly,/跳舞/);
  assert.doesNotMatch(voiceOnly,/摄影|爬山|乙的风格/);
  const knowledgeOnly=view(b,select(b,a)).preview;
  assert.match(knowledgeOnly,/乙的风格/);
  assert.match(knowledgeOnly,/摄影/);
  assert.match(knowledgeOnly,/爬山/);
  assert.doesNotMatch(knowledgeOnly,/跳舞|课程|妙哇|甲的风格|老友/);

  const both=view(b,select(a));
  publish(b,both.selection);
  assert.deepEqual(view(a).borrowers.map(row=>[row.id,row.prompt,row.library]),[[b,1,1]]);
  assert.equal(runtime('100003'),both.preview);
  assert.match(runtime('100003','爬山吗'),/【借用的其他私聊】甲爱爬山/);
  assert.doesNotMatch(runtime('100003','其他私聊'),/甲爱爬山/);
  assert.equal(runtime('100002'),'');
  assert.equal(qqProfile(root,'100001','private:100003').behavior.version,target.modelId);
  const reopened=new InsightStore(file);
  try {
    const saved=personaView(reopened,b);
    assert.deepEqual(saved.selection,select(a));
    assert.deepEqual(saved.live.selection,select(a));
    assert.equal(saved.live.changed,false);
    assert.equal(saved.base,'乙的风格');
  } finally {reopened.close();}
  publish(b,select(b));
  assert.deepEqual(view(a).borrowers,[]);
  put(a,{action:'base',text:'调整甲的风格'});
  put(a,{action:'review',ids:[view(a).items.find(row=>row.kind==='memory').id],state:'dismissed'});
  assert.match(runtime('100003'),/乙的风格/);
  assert.match(runtime('100003'),/乙喜欢跳舞/);
  assert.doesNotMatch(runtime('100003'),/甲的风格|爬山|妙哇/);
  assert.equal(view(a).live,null);
});

test('WeChat borrows a source directly, without relaying linked QQ memories or borrowed profiles',t=>{
  const {contact,share,view,put,learn,add,publish,publication}=fixture(t);
  const wx={platform:'wechat',selfId:'wx_self'};
  const a=contact('wx_a','friend',wx),b=contact('wx_b','partner',wx),c=contact('wx_c','friend',wx);
  const qq=contact('100002');
  add(qq,'只允许分享给甲的消息');
  learn(qq,{action:'link',other:a,confirm:true});
  learn(qq,{action:'shareMemory',other:a,item:view(qq).items[0].id,enable:true});
  put(a,{action:'base',text:'甲的微信风格'});
  add(a,'甲的微信记忆');
  put(c,{action:'base',text:'丙的微信风格'});
  add(c,'丙的专属记忆');
  add(c,'朋友共同的活动','relation');
  assert.match(view(a).preview,/只允许分享给甲/);
  publish(a,select(c));
  put(b,{...publication(b,select(a)),transport:'wechaty'});
  const snapshot=JSON.parse(share.profile(b).published);
  const rendered=renderProfile(snapshot);
  assert.equal(snapshot.transport,'wechaty');
  assert.equal(share.profile(b).peer,'wx_b');
  assert.match(rendered,/甲的微信风格/);
  assert.match(rendered,/甲的微信记忆/);
  assert.match(rendered,/朋友共同的活动/);
  assert.doesNotMatch(rendered,/丙的|只允许分享给甲/);
  assert.deepEqual(share.seeds(b),[]);
});

test('publication rejects stale or substituted sources, unconfirmed borrowing and invalid destinations',t=>{
  const {contact,view,put,add,publication,publish,runtime}=fixture(t);
  const a=contact('100002'),b=contact('100003'),other=contact('100004','',{selfId:'200001'});
  put(a,{action:'base',text:'甲的语气'});
  put(b,{action:'base',text:'乙的语气'});
  publish(b,select(b));
  const original=runtime('100003'),draft=publication(b,select(a));
  assert.ok(draft.previewToken);
  for(const patch of [
    {peer:'100002'},{confirmBorrow:false},{confirmBorrow:undefined},{previewToken:undefined},
    {selection:select(a,b)},{selection:select(b,other)},{selection:select('0'.repeat(32))},
    {selection:select(b,b,'false')},
  ])assert.throws(()=>put(b,{...draft,...patch}));
  add(a,'预览后新增的内容');
  assert.throws(()=>put(b,draft),{status:409});
  assert.equal(runtime('100003'),original);
  assert.deepEqual(view(b).live.selection,select(b));
  publish(b,select(a));
  assert.match(runtime('100003'),/预览后新增/);
});

test('changing a relationship retracts old grants and never promotes them into a new group',t=>{
  const {contact,view,put,add,publish,runtime}=fixture(t);
  const a=contact('100002','friend'),b=contact('100003','friend'),c=contact('100004','classmate');
  put(b,{action:'base',text:'乙的语气'});
  put(c,{action:'base',text:'丙的语气'});
  publish(b);publish(c);
  add(a,'一起参加音乐节','relation');
  assert.doesNotMatch(runtime('100003'),/音乐节/);
  assert.equal(view(b).live.changed,true);
  publish(b);
  assert.match(runtime('100003'),/音乐节/);
  put(a,{action:'relation',relation:'classmate'});
  assert.equal(runtime('100003'),'');
  assert.equal(view(a).items[0].scope,'private');
  assert.doesNotMatch(view(c).preview,/音乐节/);
  assert.match(runtime('100004'),/丙的语气/);
  const ids=[view(a).items[0].id];
  put(a,{action:'review',ids,state:'approved',scope:'general'});
  publish(b);publish(c);
  assert.match(runtime('100003'),/音乐节/);
  assert.match(runtime('100004'),/音乐节/);
  put(a,{action:'review',ids,state:'approved',scope:'private'});
  assert.equal(runtime('100003'),'');
  assert.equal(runtime('100004'),'');
  assert.match(view(a).preview,/音乐节/);
});

test('a shared Prompt edit detects concurrent saves and revokes dependent publications and sharing plans',async t=>{
  const {contact,view,put,add,publish,share,runtime}=fixture(t);
  const a=contact('100002','friend'),b=contact('100003','friend'),c=contact('100004','classmate');
  const revision=view(b).revision;
  put(a,{action:'relationPrompt',text:'同组语气'});
  assert.throws(()=>put(b,{action:'relationPrompt',revision,text:'过期修改'}),{status:409});
  add(c,'丙自己的话题');
  publish(b);publish(c,select(a,c));
  await share.action(c,{action:'plan',revision:view(c).revision,confirm:true,mode:'draft',seeds:[view(c).items[0].id]});
  assert.match(runtime('100004'),/同组语气/);
  put(b,{action:'relationPrompt',text:'新语气'});
  assert.equal(runtime('100003'),'');
  assert.equal(runtime('100004'),'');
  assert.equal(share.plan(c).mode,'off');
  assert.match(view(a).preview,/新语气/);
  add(a,'经审核的甲的记忆');
  publish(c,select(a));
  put(a,{action:'review',ids:[view(a).items[0].id],state:'dismissed'});
  assert.equal(runtime('100004'),'');
  assert.doesNotMatch(view(c,select(a)).preview,/经审核/);
  publish(c,select(a,c));
  put(a,{action:'base',text:'改写甲的 Prompt'});
  assert.equal(runtime('100004'),'');
});
