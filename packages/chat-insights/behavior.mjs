import { ACTORS, inScope, validateScope } from './metrics.mjs';

export const REPLY_QUALITIES={engaged:'认真承接',brief_effective:'简短有效',minimal:'低信息回应',deflecting:'未承接／转移',unclear:'无法判断'};
export const REPLY_PATTERNS={emoji_only:'仅表情',short_text:'简短文字',followup_question:'相关追问',specific_answer:'具体作答',emotional_support:'理解／支持',partial_answer:'部分作答',topic_shift:'转移话题'};
export const FINDING_KINDS={style:'表达风格',interest:'共同话题／兴趣',key_fact:'重要近况',plan:'计划约定',preference:'偏好与边界',open_question:'待回应问题',connection:'关注与支持',friction:'沟通摩擦'};
const mean=a=>a.length?a.reduce((s,n)=>s+n,0)/a.length:null;
const percentile=(a,p)=>{if(!a.length)return null;const s=[...a].sort((a,b)=>a-b);const i=(s.length-1)*p,f=Math.floor(i);return s[f]+(s[Math.ceil(i)]-s[f])*(i-f);};
const round=n=>n===null?null:Math.round(n*100)/100;
const date=ts=>new Date(ts+8*3600000).toISOString().slice(0,10);
export function emojiOnly(message){
  if(message.type==='emoji')return true;
  const text=String(message.text||'').trim();
  return Boolean(text)&&/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(text)&&!text.replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\uFE0F\u200D\u20E3\s\p{Punctuation}]/gu,'');
}
export function behaviorMetrics(messages,scope=validateScope()){
  const rows=messages.filter(m=>inScope(m,scope)&&!m.system&&!m.recalled).sort((a,b)=>a.ts-b.ts),sides={};
  const fields=()=>({messages:0,textMessages:0,typedTextMessages:0,transcripts:0,meanChars:null,medianChars:null,p90Chars:null,shortTexts:0,longTexts:0,questionMarks:0,exclamations:0,multilineTexts:0,emojiOnlyMessages:0,mediaMessages:0,nightMessages:0,activeDays:0,hours:Array(24).fill(0),types:{},examples:[]});
  const lengths={self:[],peer:[]},days={self:new Set(),peer:new Set()},chatDays=new Set();
  for(const actor of ACTORS)sides[actor]=fields();
  for(const m of rows){
    if(!ACTORS.includes(m.actor))continue;const s=sides[m.actor],text=String(m.text||'').trim(),hour=new Date(m.ts+8*3600000).getUTCHours();
    s.messages++;s.types[m.type]=(s.types[m.type]||0)+1;s.hours[hour]++;days[m.actor].add(date(m.ts));chatDays.add(date(m.ts));
    if(hour<6)s.nightMessages++;if(emojiOnly(m))s.emojiOnlyMessages++;if(['image','audio','video','file','emoji'].includes(m.type))s.mediaMessages++;
    if(text){s.textMessages++;if(m.origin!=='typed')s.transcripts++;else{const n=[...text].length;lengths[m.actor].push(n);s.typedTextMessages++;if(n<=10)s.shortTexts++;if(n>=50)s.longTexts++;if(/[?？]/.test(text))s.questionMarks++;if(/[!！]/.test(text))s.exclamations++;if(/\n/.test(text))s.multilineTexts++;}}
  }
  for(const actor of ACTORS){const s=sides[actor],n=s.typedTextMessages;s.meanChars=round(mean(lengths[actor]));s.medianChars=round(percentile(lengths[actor],.5));s.p90Chars=round(percentile(lengths[actor],.9));s.activeDays=days[actor].size;
    for(const [key,count,denom]of [['shortTextRate',s.shortTexts,n],['longTextRate',s.longTexts,n],['questionMarkRate',s.questionMarks,n],['exclamationRate',s.exclamations,n],['emojiOnlyRate',s.emojiOnlyMessages,s.messages],['mediaRate',s.mediaMessages,s.messages],['nightRate',s.nightMessages,s.messages]])s[key]={count,denominator:denom,percent:denom?round(count/denom*100):null};
    s.examples=rows.filter(m=>m.actor===actor&&m.text&&m.origin==='typed').sort((a,b)=>b.text.length-a.text.length).slice(0,3).map(m=>m.id);
  }
  const rhythm=responseRhythm(rows,scope);
  return {style:sides,rhythm,chatDays:chatDays.size,method:'behavior-v2/source-order',sameTimestampPairs:rows.filter((m,i)=>i&&m.ts===rows[i-1].ts).length,definitions:{style:'正文长度仅统计键入文字，语音转写另列；短句≤10字符、长句≥50字符；问号率是标点特征，不是语义提问或关心程度。',rhythm:'连续发送段持续到对方下一次发言，不在跨天或长静默时自动清零；排除导出左边界及未知身份边界无法判断的首段。换人发言不等于回应了内容。同一时间戳按导出/首次入库顺序处理，重叠来源的同秒先后仍可能不确定。',followup:`单方发送段内，相邻消息间隔达到${scope.followupMinutes??30}分钟视为一次间隔后追发；尾端未见对方发言仅代表记录边界。`,account:'按账号归属，包含 DSH 代发；所有结果仅解释可见聊天行为。'}};
}
export function responseRhythm(rows,scope=validateScope()){
  const groups=[];let current=null,boundary=true;
  const flush=()=>{if(current){groups.push(current);current=null;}};
  for(const m of rows){
    if(!ACTORS.includes(m.actor)){if(current)current.unknownBoundary=true;flush();boundary=true;continue;}
    if(!current||current.actor!==m.actor){if(current){current.nextId=m.id;current.nextTs=m.ts;flush();boundary=false;}current={actor:m.actor,messageIds:[],start:m.ts,end:m.ts,followups:0,leftBoundary:boundary};}
    else if(m.ts-current.end>=(scope.followupMinutes??30)*60000)current.followups++;
    current.messageIds.push(m.id);current.end=m.ts;
  }flush();
  const byActor={};
  for(const actor of ACTORS){const own=groups.filter(g=>g.actor===actor),eligible=own.filter(g=>!g.leftBoundary&&g.nextId),counts=eligible.map(g=>g.messageIds.length),buckets=[{label:'1条',min:1,max:1},{label:'2–3条',min:2,max:3},{label:'4–6条',min:4,max:6},{label:'7–10条',min:7,max:10},{label:'11条以上',min:11,max:Infinity}];
    byActor[actor]={respondedBursts:eligible.length,excludedBoundaryBursts:own.filter(g=>g.leftBoundary||g.unknownBoundary).length,meanMessagesBeforeReply:round(mean(counts)),medianMessagesBeforeReply:round(percentile(counts,.5)),p90MessagesBeforeReply:round(percentile(counts,.9)),maxMessagesBeforeReply:counts.length?counts.reduce((a,b)=>Math.max(a,b),0):null,
      followupBursts:own.filter(g=>g.followups>0).length,followupMessages:own.reduce((s,g)=>s+g.followups,0),unobservedBursts:own.filter(g=>!g.nextId&&!g.unknownBoundary).length,unobservedMessages:own.filter(g=>!g.nextId&&!g.unknownBoundary).reduce((s,g)=>s+g.messageIds.length,0),
      firstToReplyMedianSeconds:round(percentile(eligible.map(g=>(g.nextTs-g.start)/1000),.5)),lastToReplyMedianSeconds:round(percentile(eligible.map(g=>(g.nextTs-g.end)/1000),.5)),distribution:buckets.map(b=>({label:b.label,count:counts.filter(n=>n>=b.min&&n<=b.max).length}))};
  }
  return {...byActor,segments:groups.filter(g=>g.followups>0||g.messageIds.length>1||!g.nextId).slice(-120).map(g=>({...g,observedReply:Boolean(g.nextId),messages:g.messageIds.length,firstWaitSeconds:g.nextTs?(g.nextTs-g.start)/1000:null,lastWaitSeconds:g.nextTs?(g.nextTs-g.end)/1000:null})),segmentCount:groups.length};
}
export function replyQualityMetrics(events,behavior){
  const out={};for(const actor of ACTORS)out[actor]={total:0,reviewed:0,qualities:Object.fromEntries(Object.keys(REPLY_QUALITIES).map(k=>[k,0])),patterns:Object.fromEntries(Object.keys(REPLY_PATTERNS).map(k=>[k,0])),newTopics:0,newTopicsPerChatDay:null};
  for(const e of events){if(['dismissed','merged'].includes(e.status)||!out[e.actor])continue;const a=out[e.actor];if(e.kind==='new_topic')a.newTopics++;
    if(e.kind==='response'){a.total++;if(e.status==='confirmed')a.reviewed++;a.qualities[e.replyQuality&&Object.hasOwn(REPLY_QUALITIES,e.replyQuality)?e.replyQuality:'unclear']++;for(const pattern of e.responsePatterns||[])if(Object.hasOwn(REPLY_PATTERNS,pattern))a.patterns[pattern]++;}
  }
  for(const actor of ACTORS)out[actor].newTopicsPerChatDay=behavior.chatDays?round(out[actor].newTopics/behavior.chatDays):null;
  return {...out,definition:'回应投入由 AI 结合上下文标注，分类计数来自事件；表情或短句不自动等同敷衍。“认真承接”等标签不是对内心在意程度的测量。'};
}
