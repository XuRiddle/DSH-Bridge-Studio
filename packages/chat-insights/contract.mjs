import { hash } from './importers.mjs';
import { ACTORS, KINDS, SPONTANEITIES } from './metrics.mjs';
import { REPLY_QUALITIES,REPLY_PATTERNS,FINDING_KINDS } from './behavior.mjs';
export const PROMPT_VERSION = 'interaction-events-v2';
const owns=(object,key)=>typeof key==='string'&&Object.hasOwn(object,key);
export function parseModelJson(text) {
  const clean=String(text).trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
  let parsed;try{parsed=JSON.parse(clean);}catch{throw new Error('模型未返回有效 JSON；保留已完成批次，可重试。');}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('模型结果必须是 JSON 对象。'); return parsed;
}
export function validateEvent(raw,messages,{manual=false}={}) {
  const byId=new Map(messages.map(m=>[m.id,m]));
  if(!raw||!KINDS.includes(raw.kind)||!ACTORS.includes(raw.actor))throw new Error('事件类型或发送方无效。');
  if(!Array.isArray(raw.messageIds)||raw.relatedIds!==undefined&&!Array.isArray(raw.relatedIds)||raw.id!==undefined&&!/^[a-f0-9]{32}$/.test(raw.id))throw new Error('事件证据列表或 ID 格式无效。');
  const messageIds=[...new Set(raw.messageIds||[])],relatedIds=[...new Set(raw.relatedIds||[])];
  if(!messageIds.length||messageIds.length>100||relatedIds.length>100||messageIds.some(id=>typeof id!=='string'||!byId.has(id))||relatedIds.some(id=>typeof id!=='string'||!byId.has(id)))throw new Error('事件引用了不存在或不在所选范围内的原文消息。');
  if(messageIds.some(id=>byId.get(id).actor!==raw.actor||byId.get(id).system||byId.get(id).recalled))throw new Error('事件的原文必须属于所标记的账号，并且不是系统或撤回消息。');
  if(raw.kind==='response'&&(!relatedIds.length||relatedIds.some(id=>byId.get(id).actor===raw.actor)))throw new Error('回应事件必须关联对方发出的消息。');
  const spontaneity=raw.kind==='life_share'?raw.spontaneity:'na';if(!SPONTANEITIES.includes(spontaneity)||raw.kind==='life_share'&&spontaneity==='na')throw new Error('生活分享必须标明自发、被问、混合或无法判断。');
  const sourceOrder=new Map(messages.map((m,i)=>[m.id,i])),sorted=messageIds.sort((a,b)=>byId.get(a).ts-byId.get(b).ts||sourceOrder.get(a)-sourceOrder.get(b));
  const quality=raw.kind==='response'?(raw.replyQuality||'unclear'):undefined,patterns=raw.kind==='response'?[...new Set(raw.responsePatterns||[])]:undefined;
  if(quality&&!owns(REPLY_QUALITIES,quality)||patterns&&(!Array.isArray(raw.responsePatterns||[])||patterns.length>8||patterns.some(p=>!owns(REPLY_PATTERNS,p))))throw new Error('回应投入类别或特征无效。');
  const answered=raw.kind==='response'?[...new Set(raw.answeredIds||[])]:undefined;
  if(answered&&(!Array.isArray(raw.answeredIds||[])||answered.some(id=>!relatedIds.includes(id))))throw new Error('明确作答的消息ID必须属于关联对方原文。');
  return { id:raw.id||hash([raw.kind,raw.actor,sorted[0]]).slice(0,32),kind:raw.kind,actor:raw.actor,spontaneity,messageIds:sorted,relatedIds,
    ...(quality?{replyQuality:quality,responsePatterns:patterns,answeredIds:answered}:{}),
    topic:String(raw.topic||'').slice(0,120),reason:String(raw.reason||'').slice(0,1200),status:manual?'confirmed':'proposed',manual,
    continuationOf:typeof raw.continuationOf==='string'?raw.continuationOf:null };
}
export function validateFinding(raw,messages){
  if(!raw||!owns(FINDING_KINDS,raw.kind)||!['self','peer','both'].includes(raw.actor)||!Array.isArray(raw.evidenceIds))throw new Error('关键内容结构无效。');
  const byId=new Map(messages.map(m=>[m.id,m])),ids=[...new Set(raw.evidenceIds)];
  if(!ids.length||ids.length>30||ids.some(id=>typeof id!=='string'||!byId.has(id)||byId.get(id).system||byId.get(id).recalled))throw new Error('关键内容引用了范围外或无效的消息。');
  const actors=new Set(ids.map(id=>byId.get(id).actor));if(raw.actor==='both'&&(!actors.has('self')||!actors.has('peer'))||raw.actor!=='both'&&!actors.has(raw.actor))throw new Error('关键内容的账号归属与证据不符。');
  if(typeof raw.title!=='string'||!raw.title.trim()||raw.title.length>150||typeof raw.detail!=='string'||!raw.detail.trim()||raw.detail.length>1600)throw new Error('关键内容标题或描述无效。');
  return {id:hash([raw.kind,raw.actor,ids,raw.title]).slice(0,32),kind:raw.kind,actor:raw.actor,title:raw.title,detail:raw.detail,evidenceIds:ids,status:'proposed'};
}
export function validateNarrative(raw,messages){
  const ids=new Set(messages.map(m=>m.id));
  const claim=(value,max=4000)=>{if(!value||typeof value.text!=='string'||!value.text.trim()||value.text.length>max||!Array.isArray(value.evidenceIds)||value.evidenceIds.length>30||value.evidenceIds.some(id=>typeof id!=='string'||!ids.has(id)))throw new Error('AI报告缺少有效文字或引用了范围外的原文。');return {text:value.text,evidenceIds:[...new Set(value.evidenceIds)]};};
  if(!raw?.styles||!Array.isArray(raw.sections)||raw.sections.length>12||!Array.isArray(raw.caveats)||raw.caveats.length>12)throw new Error('AI综合报告结构不完整。');
  const allowed=['initiative','response','sharing','interests','plans','changes','boundaries'];
  const overview=claim(raw.overview),styles={self:claim(raw.styles.self),peer:claim(raw.styles.peer),comparison:claim(raw.styles.comparison)};
  const byId=new Map(messages.map(m=>[m.id,m]));for(const actor of ['self','peer']){
    if(messages.some(m=>m.actor===actor)){if(!styles[actor].evidenceIds.some(id=>byId.get(id).actor===actor))throw new Error('双方风格描述必须分别引用对应账号的证据。');}
    else if(styles[actor].evidenceIds.length||!/无法|不足|缺少|未.*(?:观察|发言|出现)|没有/.test(styles[actor].text))throw new Error('缺少该方发言时，须说明无法判断且不能伪造引用。');
  }
  const sections=raw.sections.map(section=>{if(!allowed.includes(section.dimension))throw new Error('AI报告维度无效。');return {dimension:section.dimension,...claim(section)};});
  const caveats=raw.caveats.map(s=>{if(typeof s!=='string'||s.length>1200)throw new Error('AI报告范围说明无效。');return s;});
  if(![overview,...Object.values(styles),...sections].some(c=>c.evidenceIds.length))throw new Error('AI报告没有任何原文证据。');
  return {schema:'interaction-report-v2',overview,styles,sections,caveats};
}
