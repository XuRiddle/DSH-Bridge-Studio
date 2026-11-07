import { hash } from './importers.mjs';
import { ACTORS, KINDS, SPONTANEITIES } from './metrics.mjs';
export const PROMPT_VERSION = 'interaction-events-v1';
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
  const sorted=messageIds.sort((a,b)=>byId.get(a).ts-byId.get(b).ts||a.localeCompare(b));
  return { id:raw.id||hash([raw.kind,raw.actor,sorted[0]]).slice(0,32),kind:raw.kind,actor:raw.actor,spontaneity,messageIds:sorted,relatedIds,
    topic:String(raw.topic||'').slice(0,120),reason:String(raw.reason||'').slice(0,1200),status:manual?'confirmed':'proposed',manual,
    continuationOf:typeof raw.continuationOf==='string'?raw.continuationOf:null };
}
