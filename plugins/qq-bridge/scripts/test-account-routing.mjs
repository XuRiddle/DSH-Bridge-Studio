import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { accountIngressDecision, contactStyleContext, mintInstanceAgentToken, normalizeInstanceAgentToken, resolveInstancePaths, resolveToolInstance } from '../src/instance-routing.js';
import { fetchPrivateHistory } from '../src/private-history.js';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { discoverSnowLumaConnection } from '../src/snowluma-conn.js';

test('main account drops the small account and its own echoes before DSH work', async () => {
  const h = await bridgeHarness({ config: { instanceId:'main', snowluma:{expectedSelfQQ:'111'},
    allow:{private:['222','333'],groups:[]},deny:{private:['222'],groups:[]},
    socialV2:{proactive:{enabled:false},sticker:{enabled:false}} } });
  h.setMode('reserved2');
  const event={self_id:111,user_id:222,message_type:'private',message:[{type:'text',data:{text:'small bot reply'}}]};
  try {
    await h.handleIncoming('private',222,event,h.cfg);
    await h.handleIncoming('private',333,{...event,self_id:999,user_id:333},h.cfg);
    await h.handleIncoming('private',111,{...event,user_id:111},h.cfg);
    assert.equal(h.calls.prompts.length,0);
    assert.equal(h.calls.created.length,0);
    assert.equal(h.socialV2.conversations.size,0);
    assert.equal(accountIngressDecision(h.cfg,{...event,user_id:333}).allowed,true);
    assert.equal(accountIngressDecision({...h.cfg,deny:{private:[]},ignorePrivateSenders:['222']},event).allowed,false);
  } finally { await h.close(); }
});

test('account nonce prefixes rotate legacy or other-instance tokens', () => {
  const main=mintInstanceAgentToken('main'),small=mintInstanceAgentToken('small');
  assert.match(main,/^qbi:main:[a-f0-9]{32}$/);
  assert.notEqual(main,small);
  assert.equal(normalizeInstanceAgentToken(main,'main'),main);
  assert.match(normalizeInstanceAgentToken(main,'small'),/^qbi:small:/);
  assert.match(normalizeInstanceAgentToken('old-token','main'),/^qbi:main:/);
});

test('registry routing selects an instance but never accepts an unknown or escaped route', () => {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qq-routing-'));
  try {
    fs.mkdirSync(path.join(temp,'small'));
    const main=path.join(temp,'config.json'),small=path.join(temp,'small/config.json');
    fs.writeFileSync(main,JSON.stringify({instanceId:'main',stateDir:'main-state',bridgeInstances:{small:{configFile:'small/config.json'},escape:{configFile:'../outside.json'}}}));
    fs.writeFileSync(small,JSON.stringify({instanceId:'small'}));
    assert.equal(resolveToolInstance(main,mintInstanceAgentToken('small')).configFile,small);
    assert.equal(resolveToolInstance(main,mintInstanceAgentToken('main')).configFile,main);
    assert.throws(()=>resolveToolInstance(main,mintInstanceAgentToken('unknown')),/未知/);
    assert.throws(()=>resolveToolInstance(main,mintInstanceAgentToken('escape')),/越界/);
    assert.throws(()=>resolveToolInstance(main,'qbi:small:invalid'),/格式/);
    assert.equal(resolveInstancePaths(temp,main).stateDir,path.join(temp,'main-state'));
    assert.equal(resolveInstancePaths(temp,small).stateDir,path.join(temp,'small/state'));
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
});

test('contact background is private-peer specific and never appears for groups or ambiguous peers', () => {
  const doc={contacts:[{peer_qq:'222',display_name:'partner',relationship:'girlfriend',suggested_private_context:'soft voice',limits:'private'},
    {peer_qq:'333',display_name:'friend',relationship:'childhood friend',suggested_private_context:'relaxed',limits:'private'}]};
  const partner=contactStyleContext(doc,'private:222');
  assert.ok(partner.includes('girlfriend'));
  assert.ok(!partner.includes('childhood friend'));
  assert.equal(contactStyleContext(doc,'group:222'),'');
  assert.equal(contactStyleContext(doc,'private:444'),'');
  assert.equal(contactStyleContext({contacts:[doc.contacts[0],doc.contacts[0]]},'private:222'),'');
});

test('credential discovery cannot heal an offline account by switching to another logged-in account', async () => {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qq-account-pin-'));
  const originalFetch=globalThis.fetch;
  try {
    fs.mkdirSync(path.join(temp,'config'));
    for(const id of ['111','222'])fs.writeFileSync(path.join(temp,'config',`onebot_${id}.json`),JSON.stringify({
      networks:{httpServers:[{host:'127.0.0.1',port:3000,accessToken:'fixture-'+id}],wsServers:[{host:'127.0.0.1',port:3001,accessToken:'ws-'+id}]}
    }));
    globalThis.fetch=async(_url,init)=>{
      const token=init.headers.authorization;
      return token==='Bearer fixture-222'
        ?{ok:true,status:200,json:async()=>({status:'ok',retcode:0,data:{user_id:222}})}
        :{ok:false,status:401};
    };
    const result=await discoverSnowLumaConnection({cfg:{snowluma:{expectedSelfQQ:'111',accessToken:'fixture-222'}},homeDirs:[temp]});
    assert.equal(result.ok,false);
    assert.ok(result.tried.some(row=>row.wording==='账号与当前桥接绑定不一致'));
    assert.ok(!result.tried.some(row=>row.source==='onebot_222.json'));
  } finally {globalThis.fetch=originalFetch;fs.rmSync(temp,{recursive:true,force:true});}
});

test('recent history validates HTTP identity and filters other conversations and current unread', async () => {
  const cfg={snowluma:{expectedSelfQQ:'111',httpUrl:'http://127.0.0.1:39000',accessToken:'fixture'},recentHistory:{enabled:true,count:1000}};
  const calls=[];
  const fetchImpl=async (url,init)=>{
    calls.push({path:new URL(url).pathname,body:JSON.parse(init.body)});
    const data=new URL(url).pathname==='/get_login_info'?{user_id:111}:{messages:[
      {message_id:1,message_type:'private',sender:{user_id:111},target_id:222,time:10,message:[{type:'text',data:{text:'my old reply'}}]},
      {message_id:2,message_type:'private',sender:{user_id:222},target_id:111,time:11,message:[{type:'text',data:{text:'old friend message'}}]},
      {message_id:3,message_type:'private',sender:{user_id:999},target_id:111,time:12,message:[{type:'text',data:{text:'other peer'}}]},
      {message_id:4,message_type:'private',sender:{user_id:222},target_id:111,time:13,message:[{type:'text',data:{text:'current unread'}}]},
    ]};
    return {ok:true,json:async()=>({status:'ok',retcode:0,data})};
  };
  const history=await fetchPrivateHistory(cfg,'private:222',{fetchImpl,excludeIds:[4]});
  assert.equal(history.length,2);
  assert.equal(history[0].who,'本人过去发言');
  assert.equal(calls[1].body.count,50);
  assert.equal(calls[1].body.user_id,'222');
  let actions=0;
  await assert.rejects(fetchPrivateHistory(cfg,'private:222',{fetchImpl:async()=>{
    actions++;return {ok:true,json:async()=>({status:'ok',retcode:0,data:{user_id:999}})};
  }}),/不一致/);
  assert.equal(actions,1,'wrong identity must prevent any history read');
});
