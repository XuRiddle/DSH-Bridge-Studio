// Timing definitions were cross-checked against WeLink (AGPL-3.0) and
// UniUni2000/wechat-chat-analyzer (MIT). This implementation keeps boundaries
// explicit and computes a conventional median without removing slow replies.
export const ACTORS = ['self','peer'];
export const KINDS = ['new_topic','life_share','care','response','invitation','support','repair'];
export const KIND_NAMES = { new_topic:'新话题', life_share:'生活分享', care:'关注与回访', response:'回应承接', invitation:'邀约', support:'支持与帮助', repair:'分歧修复' };
export const SPONTANEITIES = ['spontaneous','prompted','mixed','uncertain','na'];
export function validateScope(input = {}) {
  const result = { gapMinutes: Number(input.gapMinutes ?? 240), turnSeconds: Number(input.turnSeconds ?? 120), followupMinutes:Number(input.followupMinutes??30), start: input.start || null, end: input.end || null };
  if (!Number.isInteger(result.gapMinutes)||result.gapMinutes<5||result.gapMinutes>10080||!Number.isInteger(result.turnSeconds)||result.turnSeconds<1||result.turnSeconds>600) throw new Error('会话间隔需为 5–10080 分钟，短句合并间隔需为 1–600 秒。');
  if(!Number.isInteger(result.followupMinutes)||result.followupMinutes<1||result.followupMinutes>10080)throw new Error('追发间隔需为1–10080分钟。');
  for (const key of ['start','end']) if (result[key] && !/^\d{4}-\d{2}-\d{2}$/.test(result[key])) throw new Error('日期范围格式必须为 YYYY-MM-DD。');
  result.startMs = result.start ? Date.parse(result.start+'T00:00:00+08:00') : null;
  result.endMs = result.end ? Date.parse(result.end+'T23:59:59.999+08:00') : null;
  if (result.start && !Number.isFinite(result.startMs)||result.end && !Number.isFinite(result.endMs)||result.startMs && result.endMs && result.startMs>result.endMs) throw new Error('日期范围无效。');
  return result;
}
export const inScope = (m,s) => (!s.startMs || m.ts>=s.startMs)&&(!s.endMs || m.ts<=s.endMs);
export function coverage(messages){return {selectedRows:messages.length,unknownSenders:messages.filter(m=>m.actor==='unknown'&&!m.system).length,missingStableIds:messages.filter(m=>!m.hasStableId).length,untranscribedAudio:messages.filter(m=>m.type==='audio'&&!m.text).length,unexaminedImages:messages.filter(m=>m.type==='image').length,otherUnparsed:messages.filter(m=>['other','card','forward'].includes(m.type)&&!m.text).length,systemRows:messages.filter(m=>m.system).length,recalledRows:messages.filter(m=>m.recalled).length,coverage:'仅代表所选导出范围；未转写语音、图片和卡片/转发内容未做完整语义理解。'};}
const localDate = ts => new Date(ts+8*3600000).toISOString().slice(0,10);
const median = arr => { const a = [...arr].sort((a,b)=>a-b), n=a.length; return n ? (a[Math.floor((n-1)/2)]+a[Math.floor(n/2)])/2 : null; };
export function statistics(messages, scope = validateScope(),{legacyIdTieOrder=false}={}) {
  const all = messages.filter(m=>inScope(m,scope)), rows = all.filter(m=>!m.system&&!m.recalled).sort((a,b)=>a.ts-b.ts||(legacyIdTieOrder?a.id.localeCompare(b.id):0));
  const side = () => ({ messages:0, characters:0, turns:0, opens:0, types:{}, activeDays:0, replyMedianSeconds:null, replySamples:0, voiceTranscripts:0 });
  const result = { self:side(),peer:side(),monthly:[],hours:Array.from({length:24},(_,hour)=>({hour,self:0,peer:0})),openerEvents:[],scope,observedMessages:all.length,unknownSenders:all.filter(m=>m.actor==='unknown'&&!m.system).length,range: rows.length?{start:rows[0].ts,end:rows.at(-1).ts}:null,
    definitions:{opens:'静默超过所选间隔后的第一位发送者；导出/筛选范围首条无法确定是否真正开场，排除。',turns:'同一发送者连续消息，间隔不超过配置秒数合为一次发言。',reply:'相邻发言换人且间隔不超过 6 小时的时间差，不代表已读或确实回应了上一条。',account:'按账号统计，包含 DSH 代发；不区分真人与自动回复。'} };
  const months=new Map(), days={self:new Set(),peer:new Set()}, replies={self:[],peer:[]};
  let previous;
  for (const m of rows) {
    if(!ACTORS.includes(m.actor)){previous=undefined;continue;}
    const a=result[m.actor], day=localDate(m.ts), month=day.slice(0,7), gap=previous ? m.ts-previous.ts : null;
    a.messages++; a.characters += m.origin==='typed' ? [...m.text].length:0; a.types[m.type]=(a.types[m.type]||0)+1; days[m.actor].add(day); if(m.type==='audio'&&m.text)a.voiceTranscripts++;
    if (!previous||previous.actor!==m.actor||gap>scope.turnSeconds*1000)a.turns++;
    if (previous&&gap>scope.gapMinutes*60000){a.opens++;result.openerEvents.push({id:m.id,actor:m.actor,ts:m.ts,gapMinutes:Math.round(gap/60000)});}
    if (previous&&m.actor!==previous.actor&&gap>=0&&gap<=6*3600000)replies[m.actor].push(gap/1000);
    if(!months.has(month))months.set(month,{month,self:0,peer:0}); months.get(month)[m.actor]++;
    result.hours[new Date(m.ts+8*3600000).getUTCHours()][m.actor]++; previous=m;
  }
  for(const actor of ACTORS){result[actor].activeDays=days[actor].size;result[actor].replyMedianSeconds=median(replies[actor]);result[actor].replySamples=replies[actor].length;}
  result.monthly=[...months.values()];
  result.gapSensitivity=[5,30,120,240,360].map(minutes=>{const counts={minutes,self:0,peer:0};for(let i=1;i<rows.length;i++)if(rows[i].ts-rows[i-1].ts>minutes*60000)counts[rows[i].actor]++;return counts;});
  return result;
}
export function semanticCounts(events,messages){
  const sides=Object.fromEntries(ACTORS.map(a=>[a,{...Object.fromEntries(KINDS.map(k=>[k,0])),spontaneousShares:0,promptedShares:0,mixedShares:0,uncertainShares:0,reviewed:0,sharesWithResponse:0,responseEligible:0,responseUnobserved:0,responseCensored:0}]));
  const active=events.filter(e=>!['dismissed','merged'].includes(e.status)), byId=new Map(messages.map(m=>[m.id,m])), end=messages.reduce((max,m)=>Math.max(max,m.ts),0);
  const monthly=new Map();
  for(const e of active){
    const side=sides[e.actor];if(!side)continue; side[e.kind]++;if(e.status==='confirmed')side.reviewed++;
    if(e.kind==='life_share'){
      side[({spontaneous:'spontaneousShares',prompted:'promptedShares',mixed:'mixedShares',uncertain:'uncertainShares'})[e.spontaneity]||'uncertainShares']++;
      const observedResponse=active.some(r=>r.kind==='response'&&r.actor!==e.actor&&r.relatedIds?.some(id=>e.messageIds.includes(id)));
      if(observedResponse){side.sharesWithResponse++;side.responseEligible++;}
      else if(end-(byId.get(e.messageIds.at(-1))?.ts||end)>=86400000){side.responseEligible++;side.responseUnobserved++;}else side.responseCensored++;
    }
    const ts=byId.get(e.messageIds[0])?.ts;if(ts){const month=localDate(ts).slice(0,7);if(!monthly.has(month))monthly.set(month,{month,self:{},peer:{}});const a=monthly.get(month)[e.actor];a[e.kind]=(a[e.kind]||0)+1;}
  }
  return {...sides,total:active.length,unreviewed:active.filter(e=>e.status!=='confirmed').length,monthly:[...monthly.values()].sort((a,b)=>a.month.localeCompare(b.month)),
    responseDefinition:'已识别生活分享中，观察到对方关联回应的比例；无回应且后续可见不足24小时者另列。不等于已读或真实回应率。'};
}
