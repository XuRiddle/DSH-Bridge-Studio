import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { installLearning } from './learning-store.mjs';
import { installPersona } from './persona.mjs';
import { assignRelation, getRelation, validateRelation } from './relationships.mjs';
import { installBusy, syncBusyTarget } from './busy-overrides.mjs';
import { installSchedule } from './busy-schedule.mjs';
import { hash, json } from './importers.mjs';
import { statistics, semanticCounts, validateScope, coverage } from './metrics.mjs';
import { validateEvent, PROMPT_VERSION } from './contract.mjs';
import { behaviorMetrics,replyQualityMetrics } from './behavior.mjs';

export class InsightStore {
  constructor(file,{readOnly=false}={}){if(readOnly){this.db=new DatabaseSync(file,{readOnly:true});this.db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=8000;');this.hasFindings=Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='findings'").get());return;}fs.mkdirSync(path.dirname(file),{recursive:true});this.db=new DatabaseSync(file);this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=8000;
    CREATE TABLE IF NOT EXISTS datasets(id TEXT PRIMARY KEY,meta TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 0,updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages(dataset TEXT NOT NULL,id TEXT NOT NULL,ts INTEGER NOT NULL,actor TEXT NOT NULL,fingerprint TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(dataset,id));
    CREATE INDEX IF NOT EXISTS message_time ON messages(dataset,ts);
    CREATE TABLE IF NOT EXISTS imports(dataset TEXT NOT NULL,digest TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(dataset,digest));
    CREATE TABLE IF NOT EXISTS analyses(id TEXT PRIMARY KEY,dataset TEXT NOT NULL,version INTEGER NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS batches(cache_key TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events(analysis TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(analysis,id));
    CREATE TABLE IF NOT EXISTS corrections(dataset TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(dataset,id));
    CREATE TABLE IF NOT EXISTS findings(analysis TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(analysis,id));`);installPersona(this.db);installLearning(this.db);installBusy(this.db);installSchedule(this.db);this.hasFindings=true;}
  close(){this.db.close();}
  transaction(fn){this.db.exec('BEGIN IMMEDIATE');try{const result=fn();this.db.exec('COMMIT');return result;}catch(error){this.db.exec('ROLLBACK');throw error;}}
  importData(data,options={}){
    const h=data.header,selfId=h.selfId,peerId=h.peerId;
    const relation=options.relation===undefined?'':validateRelation(options.relation);
    const check=()=>{if(options.shouldCancel?.()){const e=new Error('分析已取消。');e.name='AbortError';throw e;}};
    if(!selfId||!peerId||selfId===peerId||![selfId,peerId].every(id=>data.participants.some(p=>p.id===id)))throw new Error('请确认两个不同的发送者 ID，且两人都出现在导出中。');
    if(data.quality.invalidTimes)throw new Error('导出含有无效时间，请修正来源后重新导入。');
    const id=hash([h.platform,h.account||selfId,selfId,peerId]).slice(0,32),old=this.dataset(id,false);
    const meta={...old?.meta,...h,selfName:String(options.selfName||old?.meta?.selfName||'我的账号').slice(0,80),peerName:String(options.peerName||old?.meta?.peerName||h.name||'对方账号').slice(0,80),
      exportAccount:options.exportAccount||old?.meta?.exportAccount||h.account,exportContact:options.exportContact||old?.meta?.exportContact||h.peerId,boundExport:Boolean(options.exportJobId&&options.exportAccount&&options.exportContact||old?.meta?.boundExport),source:data.sources[0].file,quality:data.quality};
    return this.transaction(()=>{
      const prior=this.db.prepare('SELECT 1 FROM imports WHERE dataset=? AND digest=?').get(id,data.digest);
      const priorVersion=this.dataset(id,false)?.version||0;
      if(prior)this.db.prepare('UPDATE datasets SET meta=? WHERE id=?').run(JSON.stringify(meta),id);
      else this.db.prepare('INSERT INTO datasets(id,meta,version,updated) VALUES(?,?,0,?) ON CONFLICT(id) DO UPDATE SET meta=excluded.meta,updated=excluded.updated').run(id,JSON.stringify(meta),new Date().toISOString());
      // Re-importing the same file may set a first relationship. Background imports
      // omit the field and must never move a contact between groups.
      if(relation){
        const current=getRelation(this.db,id);
        if(current && current!==relation)throw new Error('该联系人已有其他关系分组。请留空沿用，或在“个人记忆”中修改关系后再导入。');
        if(!current)assignRelation(this.db,id,relation);
      }
      syncBusyTarget(this.db,id,meta);
      if(prior){check();return {datasetId:id,added:0,reused:true};}
      const find=this.db.prepare('SELECT fingerprint FROM messages WHERE dataset=? AND id=?'),insert=this.db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)');let added=0,duplicates=0;
      for(const m of data.rows){check();const existing=find.get(id,m.id);if(existing){if(existing.fingerprint!==m.fingerprint)throw new Error('同一消息 ID 的内容或身份发生冲突，已回滚导入。');duplicates++;continue;}insert.run(id,m.id,m.ts,m.actor,m.fingerprint,JSON.stringify({...m,importVersion:priorVersion+1}));added++;}
      this.db.prepare('INSERT INTO imports VALUES(?,?,?)').run(id,data.digest,JSON.stringify({sources:data.sources,quality:data.quality,added,duplicates,at:new Date().toISOString()}));
      if(added)this.db.prepare('UPDATE datasets SET version=version+1 WHERE id=?').run(id);
      check();
      return {datasetId:id,added,duplicates,reused:false};
    });
  }
  dataset(id,required=true){const row=this.db.prepare('SELECT * FROM datasets WHERE id=?').get(id);if(!row){if(required)throw new Error('分析对象不存在。');return null;}return {...row,meta:json(row.meta)};}
  list(){return this.db.prepare('SELECT d.*, (SELECT count(*) FROM messages m WHERE m.dataset=d.id) count FROM datasets d ORDER BY updated DESC').all().map(r=>({...r,meta:json(r.meta)}));}
  messages(id,scope=validateScope(),version=Number.MAX_SAFE_INTEGER){this.dataset(id);return this.db.prepare("SELECT payload FROM messages WHERE dataset=? AND ts>=? AND ts<=? AND COALESCE(json_extract(payload,'$.importVersion'),0)<=? ORDER BY ts,rowid").all(id,scope.startMs||0,scope.endMs||8640000000000000,version).map(r=>json(r.payload));}
  overview(id,scope={}){const d=this.dataset(id),s=validateScope(scope),messages=this.messages(id,s),imports=this.db.prepare('SELECT payload FROM imports WHERE dataset=?').all(id).map(r=>json(r.payload));
    return {dataset:d,statistics:statistics(messages,s),behavior:behaviorMetrics(messages,s),quality:coverage(messages),imports,analyses:this.db.prepare('SELECT payload FROM analyses WHERE dataset=? ORDER BY rowid DESC LIMIT 25').all(id).map(r=>json(r.payload))};}
  saveAnalysis(value){this.db.prepare('INSERT INTO analyses VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(value.id,value.datasetId,value.version,JSON.stringify(value));return value;}
  analysis(id){const row=this.db.prepare('SELECT payload FROM analyses WHERE id=?').get(id);if(!row)throw new Error('该分析报告不存在。');return json(row.payload);}
  cache(key,value){if(value===undefined){const row=this.db.prepare('SELECT payload FROM batches WHERE cache_key=?').get(key);return row?json(row.payload):null;}this.db.prepare('INSERT OR REPLACE INTO batches VALUES(?,?)').run(key,JSON.stringify(value));}
  putEvent(analysisId,event){this.db.prepare('INSERT INTO events VALUES(?,?,?) ON CONFLICT(analysis,id) DO UPDATE SET payload=excluded.payload').run(analysisId,event.id,JSON.stringify(event));}
  putFinding(analysisId,value){this.db.prepare('INSERT INTO findings VALUES(?,?,?) ON CONFLICT(analysis,id) DO UPDATE SET payload=excluded.payload').run(analysisId,value.id,JSON.stringify(value));}
  findings(analysisId,events,messages){
    if(!this.hasFindings)return [];const rows=this.db.prepare('SELECT payload FROM findings WHERE analysis=? ORDER BY rowid').all(analysisId).map(r=>json(r.payload));
    if(!events){const a=this.analysis(analysisId);events=this.events(analysisId);messages=this.messages(a.datasetId,validateScope(a.scope),a.version);}
    const answered=new Set(events.filter(e=>e.kind==='response'&&!['dismissed','merged'].includes(e.status)).flatMap(e=>e.answeredIds||[])),times=new Map(messages.map(m=>[m.id,m.ts])),end=messages.reduce((a,m)=>Math.max(a,m.ts),0);
    return rows.map(f=>f.kind!=='open_question'?f:{...f,resolution:f.evidenceIds.some(id=>answered.has(id))?'answered_later':f.evidenceIds.every(id=>end-(times.get(id)||end)>=86400000)?'no_answer_observed':'insufficient_followup'});
  }
  events(analysisId){
    const a=this.analysis(analysisId),rows=this.db.prepare('SELECT payload FROM events WHERE analysis=?').all(analysisId).map(r=>json(r.payload));
    const corrections=this.db.prepare('SELECT payload FROM corrections WHERE dataset=?').all(a.datasetId).map(r=>json(r.payload));
    const messages=this.messages(a.datasetId,validateScope(a.scope),a.version),ids=new Set(messages.map(m=>m.id)),byId=new Map(rows.map(r=>[r.id,r]));
    for(const c of corrections)if(c.messageIds.every(id=>ids.has(id))&&(byId.has(c.id)||c.manual))byId.set(c.id,c);
    const times=new Map(messages.map(m=>[m.id,m.ts])),values=[...byId.values()],confirmed=values.filter(e=>e.status==='confirmed');
    // A later model may agree with a human reclassification but assign the
    // new kind's different ID. Keep that proposal visible without counting it twice.
    const effective=values.map(e=>{if(e.status!=='proposed')return e;const prior=confirmed.find(c=>c.id!==e.id&&c.kind===e.kind&&c.actor===e.actor&&c.messageIds.some(id=>e.messageIds.includes(id)));return prior?{...e,status:'merged',mergedInto:prior.id,reason:'已由人工校正事件覆盖；'+e.reason}:e;});
    return effective.map(e=>({...e,revision:hash(e)})).sort((x,y)=>(times.get(x.messageIds[0])||0)-(times.get(y.messageIds[0])||0));
  }
  report(id){const a=this.analysis(id),d=this.dataset(a.datasetId),scope=validateScope(a.scope),messages=this.messages(d.id,scope,a.version),events=this.events(id);
    const behavior=behaviorMetrics(messages,scope),findings=this.findings(id,events,messages),inputHash=hash([a.version,scope,events,findings,d.meta.selfName,d.meta.peerName]);
    return {analysis:a,dataset:d,statistics:statistics(messages,scope,{legacyIdTieOrder:a.model?.promptVersion==='interaction-events-v1'}),quality:coverage(messages),behavior,responseQuality:replyQualityMetrics(events,behavior),semantic:semanticCounts(events,messages),events,findings,inputHash,narrativeStale:Boolean(a.narrative&&a.narrativeInputHash!==inputHash),stale:d.version!==a.version,promptVersion:a.model?.promptVersion||PROMPT_VERSION};}
  review(analysisId,id,body){
    return this.transaction(()=>{const a=this.analysis(analysisId),events=this.events(analysisId),old=events.find(e=>e.id===id),messages=this.messages(a.datasetId,validateScope(a.scope),a.version);
      if(!old)throw new Error('事件不存在。');if(body.revision!==old.revision)throw Object.assign(new Error('此事件已被其他窗口修改，请重新读取。'),{status:409});
      const save=e=>{const {revision,...value}=e;this.db.prepare('INSERT OR REPLACE INTO corrections VALUES(?,?,?)').run(a.datasetId,e.id,JSON.stringify(value));return {...value,revision:hash(value)};};
      if(body.mergeInto){const target=events.find(e=>e.id===body.mergeInto);if(!target||target.id===id||target.actor!==old.actor||target.kind!==old.kind||['dismissed','merged'].includes(target.status))throw new Error('只能合并同一发送者、同一类型的有效事件。');
        const merged=validateEvent({...target,messageIds:[...target.messageIds,...old.messageIds],relatedIds:[...target.relatedIds,...old.relatedIds]},messages,{manual:true});save({...merged,id:target.id});return save({...old,status:'merged',mergedInto:target.id});}
      const value=validateEvent({...old,...body,id:old.id},messages,{manual:true});
      if((body.status||'confirmed')==='confirmed'&&events.some(e=>e.id!==old.id&&e.status==='confirmed'&&e.kind===value.kind&&e.actor===value.actor&&e.messageIds[0]===value.messageIds[0]))throw new Error('已有同一锚点的人工确认事件，请使用合并功能。');
      if(!['confirmed','dismissed'].includes(body.status||'confirmed'))throw new Error('复核状态无效。');return save({...value,status:body.status||'confirmed',reviewedAt:new Date().toISOString()});
    });
  }
  addManual(analysisId,body){const a=this.analysis(analysisId),messages=this.messages(a.datasetId,validateScope(a.scope),a.version),value=validateEvent(body,messages,{manual:true});
    const prior=this.events(analysisId).find(e=>e.id===value.id||!['dismissed','merged'].includes(e.status)&&e.kind===value.kind&&e.actor===value.actor&&e.messageIds[0]===value.messageIds[0]);if(prior)throw new Error('同一锚点的事件已存在，请编辑或合并已有事件。');
    this.db.prepare('INSERT INTO corrections VALUES(?,?,?)').run(a.datasetId,value.id,JSON.stringify(value));return value;}
  evidence(analysisId,eventId){const a=this.analysis(analysisId),events=this.events(analysisId),event=events.find(e=>e.id===eventId);if(!event)throw new Error('事件不存在。');
    const messages=this.messages(a.datasetId,validateScope(a.scope),a.version),selected=new Set([...event.messageIds,...event.relatedIds]),indices=messages.map((m,i)=>selected.has(m.id)?i:-1).filter(i=>i>=0),wanted=new Set();
    for(const i of indices)for(let n=Math.max(0,i-3);n<=Math.min(messages.length-1,i+3);n++)wanted.add(n);
    return {event,messages:[...wanted].sort((a,b)=>a-b).map(i=>messages[i]),links:[...selected]};}
}
