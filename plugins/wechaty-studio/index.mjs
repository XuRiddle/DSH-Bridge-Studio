// Optional host plugin. The host supplies an already authorized Wechaty client
// and its own FileBox implementation. This module never logs in or installs a Puppet.
import path from 'node:path';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import gateModule from '../../packages/reply-control/core.cjs';
import delivery from '../../packages/chat-insights/qq-sharing.cjs';
import personal from '../../packages/chat-insights/personal-context.cjs';

export function attachStudio({bot,FileBox,root,account,selfId,peers,reply,onError=()=>{},poll=true}){
  if(!path.isAbsolute(root)||!bot?.on||!bot?.Contact?.find||!FileBox?.fromBuffer||
    !/^[\w-]{1,160}$/.test(account||'')||!/^[\w-]{1,160}$/.test(selfId||'')||
    !(account===selfId||account.startsWith(selfId+'_'))||!Array.isArray(peers)||!peers.length||
    peers.some(id=>typeof id!=='string'||!/^[\w-]{1,160}$/.test(id)||id===selfId))
    throw new Error('请提供工作区、已授权客户端、本人身份和明确的私聊白名单。');
  const gate=gateModule.createGate(root,'wechat-wechaty');
  const file=path.join(root,'.local/chat-insights/insights.sqlite');
  const allowed=new Set(peers),inflight=new Map(),waiting=new Map();
  let closed=false,busy=false;
  function bound(peer){
    if(closed||bot.currentUser?.id!==selfId||!allowed.has(peer))return null;
    const desktop=gateModule.json(path.join(gate.directory,'adapters','wechat-personal.json'),null);
    if(desktop && Date.now()-desktop.updatedAt<6000)return null;
    const db=new DatabaseSync(file,{readOnly:true});
    try {
      const row=db.prepare("SELECT published,published_at FROM persona_profiles WHERE platform='wechat' AND account=? AND peer=?").get(account,peer);
      if(!row?.published)return null;
      const value=JSON.parse(row.published);
      return value.transport==='wechaty'?{...value,at:row.published_at}:null;
    } finally{db.close();}
  }
  async function contact(peer){
    if(!bound(peer))throw new Error('私聊未授权。');
    const friend=await bot.Contact.find({id:peer});
    if(friend?.id!==peer||!bound(peer))throw new Error('联系人不匹配。');
    return friend;
  }
  async function dispatch(){
    if(!gate.valid()||busy||closed||bot.currentUser?.id!==selfId)return;
    busy=true;
    try {
      return await gate.run(()=>delivery.dispatchShare({gate,account,deliver:async({key,body,image,mime,mark})=>{
        const friend=await contact(key);
        await gate.send(async()=>{
          const send=async(value,plain)=>{
            if(!bound(key))throw new Error('授权已变化。');
            mark();
            await friend.say(value);
            personal.noteGenerated(root,'wechat',account,key,plain);
          };
          if(image){
            const ext={'image/jpeg':'jpg','image/png':'png','image/gif':'gif'}[mime];
            if(!ext)throw new Error('不支持的媒体。');
            await send(FileBox.fromBuffer(image,'share.'+ext),'');
          }
          if(body)await send(body,body);
        });
      }}));
    } finally{busy=false;}
  }
  function cancelWait(peer) {
    clearTimeout(waiting.get(peer)?.timer);
    waiting.delete(peer);
    gate.clearBusy(peer);
  }
  function resetTurns() {
    inflight.clear();
    for(const peer of waiting.keys())cancelWait(peer);
  }
  async function answer(peer,{id,text,lease,at}) {
    if(!gate.valid(lease)||gate.quietNow(peer,account))return;
    const profile=bound(peer);
    if(!profile||profile.at!==at)return;
    inflight.set(peer,id);
    try {
      await gate.run(async()=>{
        const value=await gate.operation(signal=>reply({text,profile:personal.renderProfile(profile,text),signal}));
        if(typeof value!=='string'||!value.trim()||gate.isNoReply(value)||value.length>1500)return;
        const friend=await contact(peer);
        await gate.send(async()=>{
          if(inflight.get(peer)!==id||bound(peer)?.at!==profile.at||gate.quietNow(peer,account))return;
          await friend.say(value.trim());
          personal.noteGenerated(root,'wechat',account,peer,value);
        });
      },lease);
    }finally{if(inflight.get(peer)===id)inflight.delete(peer);}
  }
  async function receive(message) {
    if(closed||message.room()||!message.id||!message.text)return;
    const self=message.self();
    const from=message.talker(),to=message.listener();
    if((self?from:to)?.id!==selfId)return;
    const peer=(self?to:from)?.id,profile=bound(peer);
    if(!profile)return;
    const text=String(message.text()||'').slice(0,4000);
    const time=message.date?.()?.getTime?.()||0;
    const fresh=gate.record(peer,{id:String(message.id),text,direction:self?'self':'peer',time});
    if(!fresh)return;
    inflight.delete(peer);
    if(!gate.valid()){cancelWait(peer);return;}
    const meta=gateModule.json(path.join(gate.conversation(peer),'meta.json'),null);
    if(meta?.pending)gate.reviewed(peer,meta.count);
    if(self||!reply||!text.trim()||!time||Math.abs(Date.now()-time)>60000){cancelWait(peer);return;}
    const pending=waiting.get(peer);
    if(pending && pending.at===profile.at && gate.valid(pending.lease)){
      if(gate.quietNow(peer,account)){cancelWait(peer);return;}
      pending.id=message.id;
      pending.text=(pending.text+'\n'+text).slice(-4000);
      return;
    }
    if(pending)cancelWait(peer);
    const turn={id:message.id,text,lease:gate.lease(),at:profile.at};
    const until=gate.busyUntil(peer,account);
    if(until<0)return;
    if(!until)return answer(peer,turn);
    // Keep incoming events flowing. No model request or send lock is held
    // while the peer's private messages accumulate against a fixed deadline.
    waiting.set(peer,turn);
    turn.timer=setTimeout(()=>{
      if(waiting.get(peer)!==turn)return;
      cancelWait(peer);
      answer(peer,turn).catch(()=>onError('延迟私聊回复未完成，请检查客户端和绑定。'));
    },Math.max(0,until-Date.now()));
    turn.timer.unref?.();
  }
  const onMessage=m=>receive(m).catch(()=>onError('微信消息处理未完成，请检查客户端和绑定。'));
  gate.watch({pause:resetTurns});
  bot.on('message',onMessage);
  const timer=poll?setInterval(()=>dispatch().catch(()=>onError('微信分享队列不可用。')),2500):null;
  timer?.unref?.();
  return {dispatch,receive,ready:gate.transition,close(){
    closed=true;clearInterval(timer);resetTurns();gate.close();
    bot.off?.('message',onMessage);
  }};
}

export function studioPlugin(options){
  return bot=>{
    const adapter=attachStudio({...options,bot});
    return ()=>adapter.close();
  };
}
