import { hash, json } from './importers.mjs';
import { validateScope } from './metrics.mjs';
import { emojiOnly } from './behavior.mjs';
import { sensitive } from './persona.mjs';
import { compatible, generatedIndex, settings } from './learning-store.mjs';

const HOUR=3600000;
const date=ts=>new Date(ts+8*HOUR).toISOString().slice(0,10);
const hour=ts=>new Date(ts+8*HOUR).getUTCHours();
const round=n=>Number.isFinite(n)?Math.round(n*100)/100:null;
const ratio=(n,d)=>d?round(n*100/d):null;
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
function dist(a) {
  a.sort((l,r)=>l-r);
  const q=p=>{
    if(!a.length)return null;
    const i=(a.length-1)*p,lo=Math.floor(i);
    return round(a[lo]+(a[Math.ceil(i)]-a[lo])*(i-lo));
  };
  return {n:a.length,median:q(.5),p25:q(.25),p75:q(.75),p90:q(.9),mean:round(mean(a))};
}
const kinds={image:'image',photo:'image',emoji:'sticker',face:'sticker',sticker:'sticker',emoticon:'sticker'};
function context(m) {
  if(kinds[m.type])return 'media';
  if(/[?？]|怎么|什么|为啥|为什么|吗[呀呢啊嘛]?$/.test(m.text))return 'question';
  return 'chat';
}
const defaultParams={gapMinutes:240,turnSeconds:120,followupMinutes:30};

export function trainingRequest(store,body) {
  const d=store.dataset(body.datasetId);
  if(body.version!==undefined && body.version!==d.version)throw new Error('聊天记录已更新，请刷新后重新构建。');
  const c=body.config||{}, baseline=c.baseline||[];
  if(!Array.isArray(baseline)||baseline.length>30||new Set(baseline).size!==baseline.length ||
    baseline.some(k=>typeof k!=='string'||!compatible(d,store.dataset(k))))throw new Error('基准只能选择同平台、同一本人账号的其他私聊。');
  const {start,end,gapMinutes,turnSeconds,followupMinutes}=validateScope(c);
  const through=c.trustThrough||null;
  for(const day of [start,end,through])if(day && (typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||
      !Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day))throw new Error('日期无效。');
  if(through && through>date(Date.now()))throw new Error('本人确认的历史截止日不得在未来。');
  if(gapMinutes<=followupMinutes||turnSeconds>=gapMinutes*60)throw new Error('新会话间隔必须大于连发、追发间隔。');
  const old=settings(store.db,d.id).config;
  const auto=c.auto===true;
  // Pin the first authorized data version. Backfilling an older date range
  // must not silently opt an entire legacy archive into continuous learning.
  const futureFrom=auto&&c.learnNew===true?(old.auto&&old.learnNew?old.futureFrom:d.version):null;
  const config={start,end,trustThrough:through,baseline,gapMinutes,turnSeconds,followupMinutes,auto,learnNew:futureFrom!=null,futureFrom};
  const revision=settings(store.db,d.id).revision;
  if(body.settingsRevision!==undefined && revision!==body.settingsRevision)throw new Error('学习设置已更改，请刷新。');
  return {datasetId:d.id,version:d.version,config,settingsRevision:revision};
}

function sourceRows(store,d,c,check,baseline=false) {
  const scope=validateScope(c), rejected={generated:0,unknown:0,unsafe:0,human:0,confirmedRange:0,unverifiedNew:0};
  const generated=generatedIndex(store.db,d);
  const rows=[];
  const stmt=store.db.prepare(`SELECT payload FROM messages WHERE dataset=? AND ts BETWEEN ? AND ? ORDER BY ts,rowid`);
  let count=0;
  for(const row of stmt.iterate(d.id,scope.startMs||0,scope.endMs||8640000000000000)) {
    if(!(count++%400))check();
    const m=json(row.payload);
    if(m.system||m.recalled)continue;
    let actor=m.actor;
    if(actor==='self'){
      if(generated(m)){rejected.generated++;actor='excluded';}
      else if(m.authorKind==='human')rejected.human++;
      else if(c.trustThrough && date(m.ts)<=c.trustThrough)rejected.confirmedRange++;
      else if(!baseline&&c.learnNew && m.importVersion>c.futureFrom)rejected.unverifiedNew++;
      else {rejected.unknown++;actor='excluded';}
    }
    if(m.type==='text'&&d.meta.format==='wechat'&&m.personaEligible!==true){
      rejected.unsafe++;actor='excluded';
    }
    const valid=actor==='self'||actor==='peer';
    const text=valid&&m.type==='text'&&m.origin==='typed'&&!m.replyTo&&!sensitive(m.text)?m.text:'';
    rows.push({actor,id:m.id,ts:m.ts,text,type:m.type});
  }
  return {rows,provenance:rejected};
}

function observe(rows,c=defaultParams) {
  const data={lengths:[],delays:[],bursts:[],intervals:[],openIntervals:[],openHours:Array(24).fill(0),
    messages:0,days:new Set(),opens:0,peerOpens:0,image:0,sticker:0,imagesAtOpen:0,follow:0,followN:0,
    contexts:{chat:[],media:[],question:[]},replies:[],shares:0,issues:0,shifts:0};
  const gap=c.gapMinutes*60000;
  let last=null,burst=0,lastOpen=null,waiting=null,ownEnd=null;
  function finishBurst(){if(burst)data.bursts.push(burst);burst=0;}
  function finishWait(yes){
    if(!waiting)return;
    const point={context:context(waiting),reply:yes?1:0};
    data.replies.push(point.reply);data.contexts[point.context].push(point.reply);waiting=null;
  }
  for(const m of rows){
    if(!['peer','self'].includes(m.actor)){
      finishBurst();last=null;waiting=null;ownEnd=null;lastOpen=null;continue;
    }
    const diff=last?m.ts-last.ts:null;
    const newChat=last&&diff>gap;
    if(waiting && m.ts-waiting.ts>gap)finishWait(false);
    if(ownEnd && (m.actor==='peer'||m.ts-ownEnd>=c.followupMinutes*60000)){
      data.followN++;
      if(m.actor==='self'&&m.ts-ownEnd<=gap)data.follow++;
      ownEnd=null;
    }
    if(m.actor==='peer'){
      finishBurst();
      if(newChat)data.peerOpens++;
      waiting=m;last=m;continue;
    }
    if(waiting){
      data.delays.push((m.ts-waiting.ts)/1000);
      finishWait(true);
    }
    if(newChat){
      data.opens++;data.openHours[hour(m.ts)]++;
      if(lastOpen!==null)data.openIntervals.push((m.ts-lastOpen)/HOUR);
      lastOpen=m.ts;
      if(kinds[m.type])data.imagesAtOpen++;
    }
    if(last?.actor==='self'&&diff<=c.turnSeconds*1000)data.intervals.push(diff/1000);
    else finishBurst();
    burst++;ownEnd=m.ts;last=m;data.messages++;data.days.add(date(m.ts));
    if(m.text)data.lengths.push([...m.text].length);
    const kind=kinds[m.type];
    if(kind==='image')data.image++;
    if(kind==='sticker'||(!kind&&m.text&&emojiOnly(m)))data.sticker++;
    if(/对了|换个话题|话说|说起来|另外|突然想到/.test(m.text))data.shifts++;
    if(/今天|刚才|刚刚|我去|给你看|分享|哈哈/.test(m.text))data.shares++;
    if(/怎么|问题|解决|为什么|[?？]/.test(m.text))data.issues++;
  }
  // A trailing unanswered message is right-censored, not evidence for silence.
  finishBurst();return data;
}
function summarize(x){
  return {messages:x.messages,days:x.days.size,length:dist(x.lengths),delay:dist(x.delays),
    burst:dist(x.bursts),interval:dist(x.intervals),openInterval:dist(x.openIntervals),
    openHours:x.openHours,opens:x.opens,peerOpens:x.peerOpens,openRate:ratio(x.opens,x.opens+x.peerOpens),
    stickerRate:ratio(x.sticker,x.messages),imageRate:ratio(x.image,x.messages),openMediaRate:ratio(x.imagesAtOpen,x.opens),
    followRate:ratio(x.follow,x.followN),followN:x.followN,replyRate:ratio(x.delays.length,x.replies.length),replyN:x.replies.length,
    topicCues:x.shifts,lifeCues:x.shares,questionCues:x.issues,
    contexts:Object.fromEntries(Object.entries(x.contexts).map(([k,v])=>[k,{n:v.length,replyRate:ratio(v.reduce((a,b)=>a+b,0),v.length)}]))};
}
function merge(target,part){
  for(const key of Object.keys(target)){
    if(key==='openHours')part[key].forEach((n,i)=>target[key][i]+=n);
    else if(key==='days')for(const d of part.days)target.days.add(d);
    else if(key==='contexts')for(const name of Object.keys(target.contexts))target.contexts[name]=target.contexts[name].concat(part.contexts[name]);
    else if(Array.isArray(target[key]))target[key]=target[key].concat(part[key]);
    else target[key]+=part[key];
  }
}
function blend(local,base,n=0,baselineSize=20){
  if(base===null)return local;
  if(local===null)return base;
  const weight=Math.min(20,baselineSize);
  return weight?round((local*n+base*weight)/(n+weight)):local;
}
function policy(local,base) {
  const effective={};
  for(const key of ['length','delay','burst','interval','openInterval']){
    // A single long gap in another contact's history is not an initiative baseline.
    const prior=key==='openInterval'&&base[key].n<3?null:base[key].median;
    effective[key]=blend(local[key].median,prior,local[key].n,base[key].n);
  }
  for(const key of ['stickerRate','imageRate','replyRate','openRate','followRate']){
    const n=key==='replyRate'?local.replyN:key==='openRate'?local.opens+local.peerOpens:key==='followRate'?local.followN:local.messages;
    const size=key==='replyRate'?base.replyN:key==='openRate'?base.opens+base.peerOpens:key==='followRate'?base.followN:base.messages;
    effective[key]=blend(local[key],base[key],n,size);
  }
  const preferred=local.opens>=4?local.openHours:base.openHours;
  const hours=preferred.map((count,h)=>({count,h})).filter(r=>r.h>=9&&r.h<21&&r.count>0)
    .sort((a,b)=>b.count-a.count || a.h-b.h).slice(0,3).map(r=>r.h);
  const enough=local.messages>=10 && local.replyN>=3;
  const hint=['【当前私聊行为参考】按情境自然交流。历史比例只作倾向，不强求复现。'];
  if(effective.length!=null)hint.push('常见句长约 '+Math.round(effective.length)+' 字。');
  if(effective.burst!=null)hint.push('一般每轮 '+Math.max(1,Math.round(effective.burst))+' 条。需要拆句时用自然换行，保留平台发送协议。');
  if(effective.stickerRate!=null)hint.push('表情类发言约 '+effective.stickerRate+'%。不要虚构已发图片。');
  if(effective.followRate!=null && effective.followRate<20)hint.push('对方未回应时倾向等待，避免反复追问。');
  if(local.topicCues*20<local.length.n)hint.push('倾向延续当前话题，避免生硬转场。');
  return {effective,hint:hint.join(''),enough,hours:preferred.reduce((a,b)=>a+b,0)>=4?hours:[],
    period:effective.openInterval==null||Math.max(local.openInterval.n,base.openInterval.n)<3?null:Math.max(24,Math.min(168,Math.ceil(effective.openInterval))),
    quietMs:enough&&effective.delay!=null?Math.min(8000,Math.round(effective.delay*1000)):0,
    burstGapMs:enough&&effective.interval!=null?Math.min(3000,Math.max(400,Math.round(effective.interval*1000))):0,
    burstMax:enough?Math.max(1,Math.min(3,Math.round(effective.burst||1))):1,
    contexts:local.contexts};
}
function replay(rows,c,globalTrain){
  if(rows.length<20)return null;
  const cut=rows[Math.floor(rows.length*.8)].ts;
  const train=rows.filter(m=>m.ts<cut),future=rows.filter(m=>m.ts>=cut);
  const a=summarize(observe(train,c)),b=observe(future,c),derived=policy(a,globalTrain).effective;
  const errors=(values,y,square=false)=>values.length&&y!==null?round(mean(values.map(v=>square?(v-y)**2:Math.abs(v-y)))):null;
  const scores={};
  for(const [key,values] of [['length',b.lengths],['delay',b.delays],['burst',b.bursts],['replyRate',b.replies]]){
    const prob=key==='replyRate',score=value=>errors(values,value===null?null:prob?value/100:value,prob);
    scores[key]={n:values.length,model:score(derived[key]),contactOnly:score(prob?a[key]:a[key].median),baseline:score(prob?globalTrain[key]:globalTrain[key].median)};
  }
  return {cut,train:a.messages,heldOut:b.messages,scores};
}

function phrases(rows){
  const byText=new Map();
  for(const m of rows){
    if(m.actor!=='self'||!m.text||m.text.length>100||/https?:|[0-9]{4}|[@#]|[\\/]/.test(m.text))continue;
    const pieces=m.text.split(/[，。！？!?,~～\n…]+/);
    for(const text of new Set([m.text.trim(),pieces[0].trim(),pieces.at(-1).trim()])){
      if(text.length<2||text.length>12||sensitive(text)||!/[\p{L}\p{Extended_Pictographic}]/u.test(text))continue;
      const entry=byText.get(text)||{text,days:new Set(),messages:[]};
      entry.days.add(date(m.ts));entry.messages.push(m);byText.set(text,entry);
    }
  }
  return [...byText.values()].filter(x=>x.days.size>=2&&x.messages.length>=3)
    .sort((a,b)=>b.days.size-a.days.size||b.messages.length-a.messages.length).slice(0,16);
}
function semanticSummary(store,d,rows){
  const latest=store.db.prepare("SELECT id FROM analyses WHERE dataset=? AND version=? AND json_extract(payload,'$.status')='completed' ORDER BY rowid DESC LIMIT 1").get(d.id,d.version);
  if(!latest)return null;
  const ids=new Set(rows.filter(m=>m.actor==='self').map(m=>m.id));
  const own=store.events(latest.id).filter(e=>e.actor==='self'&&e.status==='confirmed'&&e.messageIds.every(key=>ids.has(key)));
  if(!own.length)return null;
  return {analysis:latest.id,total:own.length,sharing:own.filter(e=>e.kind==='life_share').length,
    newTopic:own.filter(e=>e.kind==='new_topic'||e.responsePatterns?.includes('topic_shift')).length,
    care:own.filter(e=>e.kind==='care').length};
}

export function trainBehavior(store,body,{check=()=>{},progress=()=>{}}={}) {
  const {datasetId:id,config:c,settingsRevision}=trainingRequest(store,body);
  const d=store.dataset(id);
  progress({message:'核对发送来源和时间范围',progress:5});
  const {rows,provenance}=sourceRows(store,d,c,check);
  const local=summarize(observe(rows,c));
  if(!local.messages)throw new Error('没有可用于学习的本人消息。若旧导出没有来源标签，请仅确认你实际手写的历史日期范围。');
  const cutoff=rows[Math.floor(rows.length*.8)]?.ts;
  const all=observe([]),early=observe([]),sources=[];
  for(const key of c.baseline){
    check();
    const other=store.dataset(key);
    const {rows:background}=sourceRows(store,other,c,check,true);
    merge(all,observe(background,c));
    merge(early,observe(background.filter(m=>m.ts<cutoff),c));
    sources.push({id:key,version:other.version});
  }
  progress({message:'计算个人基准、联系人习惯与时间回放',progress:68});
  const baseline=summarize(all),applied=policy(local,baseline);
  const validation=replay(rows,c,summarize(early));
  const candidates=phrases(rows);
  const semantic=semanticSummary(store,d,rows);
  if(semantic)applied.hint+=' 已审核互动中生活分享 '+semantic.sharing+' 次，话题发起或转移 '+semantic.newTopic+' 次，关心与回访 '+semantic.care+' 次。';
  const report={method:'behavior-v1',dataset:id,version:d.version,config:c,provenance,local,baseline,sources,semantic,
    start:rows[0]?.ts,end:rows.at(-1)?.ts,policy:applied,replay:validation,candidates:candidates.length};
  const key=hash(report).slice(0,32);
  report.id=key;
  const db=store.db;
  return store.transaction(()=>{
    check();
    if(settings(db,id).revision!==settingsRevision||store.dataset(id).version!==d.version ||
        sources.some(src=>store.dataset(src.id).version!==src.version))throw new Error('学习期间资料已更新，本轮未保存。');
    const created=Date.now();
    const inserted=db.prepare('INSERT OR IGNORE INTO behavior_versions VALUES(?,?,?,?,?)').run(key,id,created,d.version,JSON.stringify(report)).changes;
    db.prepare(`INSERT INTO behavior_settings(dataset,revision,config) VALUES(?,1,?)
       ON CONFLICT(dataset) DO UPDATE SET revision=revision+1,config=excluded.config`).run(id,JSON.stringify(c));
    const put=db.prepare("INSERT OR IGNORE INTO persona_items VALUES(?,?, 'phrase',?,'pending','local',?)");
    const ref=db.prepare('INSERT OR IGNORE INTO persona_evidence VALUES(?,?,?,?)');
    let added=0;
    for(const row of candidates){
      check();
      const item=hash([id,'phrase',row.text.normalize('NFKC').replace(/\s+/gu,' ').toLowerCase()]).slice(0,32);
      added+=put.run(id,item,row.text,created).changes;
      for (const m of row.messages)ref.run(id,item,m.id,m.ts);
    }
    db.prepare('INSERT INTO persona_profiles(dataset,revision) VALUES(?,1) ON CONFLICT(dataset) DO UPDATE SET revision=revision+1').run(id);
    check();
    return {modelId:key,datasetId:id,messages:local.messages,added,reused:!inserted};
  });
}
