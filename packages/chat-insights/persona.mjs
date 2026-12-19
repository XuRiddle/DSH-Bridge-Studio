import { isDeepStrictEqual } from 'node:util';
import { hash, json } from './importers.mjs';
import { selectedBehavior, sharedIn, generatedIndex } from './learning-store.mjs';
import { renderProfile } from './personal-context.cjs';
import { syncBusyTarget } from './busy-overrides.mjs';
import { installRelationships, relations, binding, verifyBinding, contacts, getRelation,
  relationPrompt, saveRelationPrompt, assignRelation, setMemoryScope, sharedLibrary,
  recordInputs, revokeInput, borrowers } from './relationships.mjs';

const kinds = ['style','phrase','topic','memory','example'];
const states = ['pending','approved','dismissed'];
const idPattern = /^[a-f0-9]{32}$/;
const invalid = message => { throw new Error(message); };
const clean = text => text.normalize('NFKC').trim().replace(/\s+/gu, ' ');
const now = () => Date.now();

// No chat text is duplicated in the evidence index. A publication is a frozen,
// explicitly approved snapshot, never a view on an in-progress model result.
export function installPersona(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS persona_profiles(
    dataset TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0, base TEXT NOT NULL DEFAULT '',
    platform TEXT, account TEXT, peer TEXT, published TEXT, published_at INTEGER,
    UNIQUE(platform,account,peer));
    CREATE TABLE IF NOT EXISTS persona_items(
      dataset TEXT NOT NULL,id TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,
      state TEXT NOT NULL, origin TEXT NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY(dataset,id));
    CREATE INDEX IF NOT EXISTS persona_by_status ON persona_items(dataset,state,kind);
    CREATE TABLE IF NOT EXISTS persona_evidence(
      dataset TEXT NOT NULL,item TEXT NOT NULL,message TEXT NOT NULL,ts INTEGER NOT NULL,
      PRIMARY KEY(dataset,item,message));
    CREATE TABLE IF NOT EXISTS persona_seen(
      dataset TEXT NOT NULL,message TEXT NOT NULL,run TEXT NOT NULL,
      PRIMARY KEY(dataset,message));
    CREATE TABLE IF NOT EXISTS persona_runs(
      id TEXT PRIMARY KEY,dataset TEXT NOT NULL,version INTEGER NOT NULL,metadata TEXT NOT NULL)`);
  installRelationships(db);
}

export const sensitive = text => /(?:密[码钥]|验证码|身份证|银行卡|私钥|password|api[_ -]?key|bearer\s+|access[_ -]?token|sk-[a-z\d_-]{10}|\d{11,}|[\w.+-]+@[\w.-]+\.[a-z]{2,})/iu.test(text);
export function checkedText(kind,value) {
  if (!kinds.includes(kind) || typeof value !== 'string') invalid('记忆类型或内容无效。');
  const text = value.trim();
  if (!text || text.length > ({phrase:32,topic:48,style:180,memory:280,example:120})[kind] || /[\u0000-\u001f]/u.test(text) || sensitive(text))
    invalid('条目为空、过长或可能包含敏感信息，请修改后再试。');
  return text;
}

function profile(db,id) {
  return db.prepare('SELECT * FROM persona_profiles WHERE dataset=?').get(id) ||
    {dataset:id,revision:0,base:'',published:null};
}

function selectedItems(db,id) {
  return db.prepare(`SELECT p.dataset,p.id,p.kind,p.text,p.updated,s.scope,COUNT(e.message) hits,MAX(e.ts) lastSeen
    FROM persona_items p LEFT JOIN persona_evidence e ON p.id=e.item AND p.dataset=e.dataset
    LEFT JOIN persona_memory_scopes s ON s.dataset=p.dataset AND s.item=p.id
    WHERE p.dataset=? AND p.state='approved' GROUP BY p.id
    ORDER BY hits DESC, lastSeen DESC, updated DESC,p.id`).all(id);
}

const localSelection=id=>({promptSource:id,memorySource:id,includeGeneral:true});
const borrowed=(id,selection)=>selection.promptSource!==id || ![id,'none'].includes(selection.memorySource);

function resolveSelection(group,input) {
  if (input===undefined) return localSelection(group.id);
  const allowed=id=>id===group.id || group.sources.some(row=>row.id===id);
  if (!input || typeof input.includeGeneral!=='boolean' || !allowed(input.promptSource) ||
      (input.memorySource!=='none' && !allowed(input.memorySource)))
    invalid('资料来源无效，只能借用同一平台、同一本人账号下有稳定身份的私聊。');
  return {promptSource:input.promptSource,memorySource:input.memorySource,includeGeneral:input.includeGeneral};
}

function memoryLabel(row,borrowedLibrary) {
  if (!row.dataset) return '同一人跨平台共享';
  if (row.scope==='general') return '账号通用';
  if (row.scope==='relation') return borrowedLibrary?'借用的关系组':'同关系共享';
  return borrowedLibrary?'借用的其他私聊':'当前私聊';
}

function compose(db,group,base,selection) {
  const {id,owner}=group;
  const {promptSource,memorySource,includeGeneral}=selection;
  const voiceItems=selectedItems(db,promptSource);
  const library=memorySource==='none'?[]:memorySource===promptSource?voiceItems:selectedItems(db,memorySource);
  const inputs=[[promptSource,'prompt']];
  if (memorySource!=='none') inputs.push([memorySource,'library']);
  const promptGroup=getRelation(db,promptSource);
  const template=relationPrompt(db,owner,promptGroup);
  const lines = [];
  if (promptSource!==id) base=profile(db,promptSource).base;
  if (template) lines.push('关系共用的表达习惯：'+template);
  if (base) lines.push(base);
  const limits = {style:6,phrase:12,example:6,topic:10};
  const captions = {example:'我的原话样例，只模仿句式、停顿、标点与情绪强度，不照抄、不引用其中事实',style:'我的表达习惯',phrase:'我用过的口头禅，偶尔自然使用',
    topic:memorySource===id?'与这位联系人的常聊话题，不要硬转场':'借用的话题参考，不代表和当前联系人聊过'};
  for (const kind of Object.keys(limits)) {
    const rows=(kind==='topic'?library:voiceItems).filter(i=>i.kind===kind).slice(0,limits[kind]);
    for (const row of rows) inputs.push([row.dataset,row.id]);
    if (rows.length) lines.push(captions[kind] + '：' + JSON.stringify(rows.map(row=>row.text)));
  }
  // A link authorizes exactly one destination. Never forward its incoming
  // memories, a borrowed snapshot, or the source's behavior to a third chat.
  const linked=memorySource===id ? sharedIn(db,id) : [];
  const memoryGroup=memorySource==='none'?'':getRelation(db,memorySource);
  const shared=sharedLibrary(db,group,memoryGroup,includeGeneral);
  const recent=library.filter(row=>row.kind==='memory' && !row.scope).concat(shared,linked)
    .sort((a,b)=>(b.lastSeen||b.updated)-(a.lastSeen||a.updated)).slice(0,250);
  const unique=new Map();
  for (const row of recent) {
    if (row.dataset) inputs.push([row.dataset,row.id]);
    if (!unique.has(row.text)) unique.set(row.text,memoryLabel(row,memorySource!==id));
  }
  const memories=[...unique.keys()];
  // Keep source labels separate so that words like “朋友” can't affect ranking.
  const memoryLabels=shared.length || borrowed(id,selection) ? [...unique.values()] : undefined;
  const examples=voiceItems.filter(i=>i.kind==='example').slice(0,limits.example);
  if (examples.length>=2) {
    const lengths=examples.map(i=>Array.from(i.text).length).sort((a,b)=>a-b);
    lines.push('所选原话的长度中位数约 '+Math.round((lengths[Math.floor((lengths.length-1)/2)]+lengths[Math.floor(lengths.length/2)])/2)+' 字。优先接住对方刚说的具体内容，保留原话的语气和停顿，不必每次都反问或刻意用口头禅。');
  }
  const policy=selectedBehavior(db,id);
  if(policy)lines.push(policy.hint);
  if (lines.length || memories.length) {
    if (promptGroup) lines.unshift('表达风格分组：'+relations[promptGroup]+'。以实际对话为准，不凭分组推断称呼或亲密程度。');
    if (borrowed(id,selection) || shared.some(row=>row.dataset!==id))
      lines.unshift('部分资料来自其他私聊。只参考表达和适用的背景，不套用他人的姓名、身份、约定或共同经历，不把其他人当成当前联系人。');
  }
  const voice=lines.filter(line=>!line.startsWith(captions.topic+'：')).join('\n');
  const draft={prefix:lines.join('\n'),voice,memories,...(memoryLabels?{memoryLabels}:{}),...(policy?{behavior:policy}:{}),selection};
  const previewToken=hash([id,draft,inputs,memoryGroup]);
  return {draft,inputs,previewToken,shared};
}

export function compile(db,id,base) {
  return compose(db,contacts(db,id),base,localSelection(id)).draft;
}

export function personaView(store,id,query={}) {
  const db = store.db, d = store.dataset(id), p = profile(db,id);
  const filters = ['p.dataset=?'], params = [id];
  if (query.kind) { if (!kinds.includes(query.kind)) invalid('无效分类。'); filters.push('p.kind=?'); params.push(query.kind); }
  if (query.state) { if (!states.includes(query.state)) invalid('无效审核状态。'); filters.push('p.state=?'); params.push(query.state); }
  if (query.q) { filters.push('instr(lower(p.text),lower(?))>0'); params.push(query.q.slice(0,100)); }
  const offset = Math.max(0,Math.min(1000000,Math.floor(Number(query.offset)||0)));
  const where = filters.join(' AND ');
  const total = db.prepare('SELECT COUNT(*) n FROM persona_items p WHERE '+where).get(...params).n;
  const items = db.prepare(`SELECT p.*,CASE WHEN p.kind='memory' THEN COALESCE(s.scope,'private') END scope,
      COUNT(e.message) hits,MIN(e.ts) firstSeen,MAX(e.ts) lastSeen,
      SUM(CASE WHEN m.actor='self' THEN 1 ELSE 0 END) selfHits,
      COUNT(DISTINCT CAST((e.ts+28800000)/86400000 AS INTEGER)) days
    FROM persona_items p LEFT JOIN persona_evidence e ON p.dataset=e.dataset AND p.id=e.item
    LEFT JOIN persona_memory_scopes s ON s.dataset=p.dataset AND s.item=p.id
    LEFT JOIN messages m ON m.dataset=e.dataset AND m.id=e.message
    WHERE ${where} GROUP BY p.id
    ORDER BY CASE p.state WHEN 'pending' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END,
      hits DESC,lastSeen DESC,p.updated DESC,p.id LIMIT 40 OFFSET ?`).all(...params,offset);
  const counts = {example:0,style:0,phrase:0,topic:0,memory:0,pending:0,approved:0,dismissed:0};
  for (const row of db.prepare('SELECT kind,state,count(*) n FROM persona_items WHERE dataset=? GROUP BY kind,state').all(id)) {
    counts[row.state] += row.n;
    if (row.state !== 'dismissed') counts[row.kind] += row.n;
  }
  const seen = db.prepare('SELECT count(*) n FROM persona_seen WHERE dataset=?').get(id).n;
  const live=p.published?json(p.published):null;
  const group=contacts(db,id);
  const selection=resolveSelection(group,query.selection===undefined?live?.selection:query.selection);
  const {draft,previewToken,shared}=compose(db,group,p.base,selection);
  const sharedMemories=(selection.memorySource===id && selection.includeGeneral ? shared :
    sharedLibrary(db,group,group.relation,true)).filter(row=>row.dataset!==id);
  const preview = renderProfile(draft,String(query.context || '').slice(0,600));
  const latest = db.prepare('SELECT metadata FROM persona_runs WHERE dataset=? ORDER BY rowid DESC LIMIT 1').get(id);
  const liveSelection=live?.selection||localSelection(id);
  return {datasetId:id,version:d.version,revision:p.revision,base:p.base,counts,items,offset,total,seen,
    relations,relation:group.relation,relationPrompt:relationPrompt(db,group.owner,group.relation),
    canShare:!!group.owner,sources:group.sources,borrowers:borrowers(db,id),sharedMemories,selection,previewToken,
    memoryCount:draft.memories.length,memoryPool:draft.memories,memoryLabels:draft.memoryLabels,
    preview,latest:latest ? json(latest.metadata) : null, binding:binding(d.meta),
    live:live ? {platform:p.platform,account:p.account,peer:p.peer,at:p.published_at,transport:live.transport||'desktop',
      selection:liveSelection,changed:!isDeepStrictEqual({...live,selection:liveSelection},{...draft,...(live.transport?{transport:live.transport}:{})})} : null};
}

export function personaEvidence(store,id,item,offset=0) {
  if (!idPattern.test(item) || !store.db.prepare('SELECT 1 FROM persona_items WHERE dataset=? AND id=?').get(id,item)) invalid('条目不存在。');
  const rows = store.db.prepare(`SELECT m.payload FROM persona_evidence e JOIN messages m ON e.dataset=m.dataset AND e.message=m.id
    WHERE e.dataset=? AND e.item=? ORDER BY e.ts DESC,e.message LIMIT 20 OFFSET ?`).all(id,item,Math.max(0,Math.floor(Number(offset)||0)));
  return rows.map(({payload}) => {
    const {actor,ts,text,id}=json(payload);
    return {actor,ts,text,id};
  });
}

export function updatePersona(store,id,input) {
  const db=store.db;
  return store.transaction(() => {
    const d=store.dataset(id), p=profile(db,id), action=input.action;
    if (p.revision!==input.revision) throw Object.assign(new Error('该联系人的资料已变化，请刷新后再操作。'),{status:409});
    db.prepare('INSERT OR IGNORE INTO persona_profiles(dataset) VALUES(?)').run(id);
    if (action==='relation' || action==='relationPrompt') {
      if (action==='relation') assignRelation(db,id,input.relation);
      else saveRelationPrompt(db,id,input.text);
      const next=profile(db,id);
      return {revision:next.revision,disabled:!!p.published && !next.published};
    }
    if (input.scope!==undefined && !((action==='add' && input.kind==='memory') ||
        (action==='review' && input.state==='approved' && input.ids?.length===1)))
      invalid('只能为单条已确认的长期记忆设置使用范围。');
    let revoke = false;
    if (action==='base') {
      if (typeof input.text!=='string' || input.text.length>12000 || input.text.includes('\0')) invalid('基础 Prompt 不能超过 12000 字符。');
      db.prepare('UPDATE persona_profiles SET base=? WHERE dataset=?').run(input.text.trim(),id);
      revoke = p.base!==input.text.trim();
      if (revoke) revokeInput(db,id,'prompt');
    } else if (action==='example') {
      const m=sampleMessage(store,id,input.messageId);
      const key=itemKey(id,'example',m.text);
      if (!db.prepare("INSERT OR IGNORE INTO persona_items VALUES(?,?,?,?,'approved','sample',?)").run(id,key,'example',m.text,now()).changes)
        invalid('该原话已经添加，可在原话示例列表中查看或恢复。');
      db.prepare('INSERT INTO persona_evidence VALUES(?,?,?,?)').run(id,key,m.id,m.ts);
    } else if (action==='add') {
      const text=checkedText(input.kind,input.text);
      const key=itemKey(id,input.kind,text);
      if (!db.prepare("INSERT OR IGNORE INTO persona_items VALUES(?,?,?,?,'approved','manual',?)").run(id,key,input.kind,text,now()).changes)
        invalid('该条目已存在，可在列表中查看或恢复。');
      if (input.scope!==undefined) setMemoryScope(db,id,key,input.scope);
    } else if (action==='review') {
      if (!states.includes(input.state) || !Array.isArray(input.ids) || !input.ids.length || input.ids.length>40 ||
          input.ids.some(key=>!idPattern.test(key)) || (input.text!==undefined && input.ids.length!==1)) invalid('请选择需要处理的条目。');
      for (const key of new Set(input.ids)) {
        const row=db.prepare(`SELECT p.*,COALESCE(s.scope,'private') scope FROM persona_items p
          LEFT JOIN persona_memory_scopes s ON p.dataset=s.dataset AND p.id=s.item WHERE p.dataset=? AND p.id=?`).get(id,key);
        if (!row) invalid('条目不属于当前联系人。');
        if (input.scope!==undefined && row.kind!=='memory') invalid('只能为长期记忆设置使用范围。');
        const value=input.text===undefined ? row.text : checkedText(row.kind,input.text);
        const scope=input.state!=='approved'?'private':input.scope===undefined?row.scope:input.scope;
        if (row.state==='approved' && (input.state!=='approved'||value!==row.text||scope!==row.scope)) {
          revoke=true;
          revokeInput(db,id,key);
        }
        if (scope!==row.scope) setMemoryScope(db,id,key,scope);
        db.prepare('UPDATE persona_items SET state=?,text=?,updated=? WHERE dataset=? AND id=?').run(input.state,value,now(),id,key);
      }
    } else if (action==='publish') {
      const {platform,account,peer}=verifyBinding(d.meta,input);
      const group=contacts(db,id);
      const selection=resolveSelection(group,input.selection);
      if (borrowed(id,selection) && input.confirmBorrow!==true)
        invalid('请明确确认将其他私聊的资料用于当前收件人。');
      const {draft,inputs,previewToken,shared}=compose(db,group,p.base,selection);
      // Old clients can still publish their existing local-only drafts.
      // Never let a missing selection bypass preview for a new shared scope.
      const previous=p.published && json(p.published).selection;
      const requirePreview=input.selection!==undefined || input.previewToken!==undefined || group.relation ||
        shared.length || (previous && !isDeepStrictEqual(previous,localSelection(id)));
      if (requirePreview && input.previewToken!==previewToken)
        throw Object.assign(new Error('资料来源或预览内容已变化，请重新预览后启用。'),{status:409});
      if(platform==='wechat' && input.transport==='wechaty')draft.transport='wechaty';
      if (!draft.prefix&&!draft.memories.length) invalid('请先保存基础 Prompt 或确认至少一项条目。');
      if (db.prepare('SELECT 1 FROM persona_profiles WHERE platform=? AND account=? AND peer=? AND dataset<>?').get(platform,account,peer,id))
        invalid('这个会话已绑定另一份资料，请先停用原绑定。');
      db.prepare('UPDATE persona_profiles SET platform=?,account=?,peer=?,published=?,published_at=? WHERE dataset=?')
        .run(platform,account,peer,JSON.stringify(draft),Math.max(now(),(p.published_at||0)+1),id);
      recordInputs(db,id,inputs);
      syncBusyTarget(db,id,d.meta);
    } else if (action==='disable') revoke=true;
    else invalid('不支持的记忆操作。');
    if (revoke) db.prepare('UPDATE persona_profiles SET platform=NULL,account=NULL,peer=NULL,published=NULL,published_at=NULL WHERE dataset=?').run(id);
    db.prepare('UPDATE persona_profiles SET revision=revision+1 WHERE dataset=?').run(id);
    return {revision:p.revision+1,disabled:Boolean(revoke && p.published)};
  });
}

const itemKey=(id,kind,text)=>hash([id,kind,clean(text).toLowerCase()]).slice(0,32);

export function saveExtraction(store,run,rows,entries,check) {
  const db=store.db,id=run.dataset;
  return store.transaction(()=>{
    if (store.dataset(id).version!==run.version) invalid('聊天数据已更新，请重新提取。');
    if (getRelation(db,id)!==(run.relation??'')) throw Object.assign(new Error('联系人关系已变化，请重新提取。'),{status:409});
    const put=db.prepare("INSERT OR IGNORE INTO persona_items VALUES(?,?,?,?,'pending','model',?)");
    const link=db.prepare('INSERT OR IGNORE INTO persona_evidence VALUES(?,?,?,?)');
    const mark=db.prepare('INSERT OR IGNORE INTO persona_seen VALUES(?,?,?)');
    let added=0;
    for (const item of entries) {
      check();
      const key=itemKey(id,item.kind,item.text);
      added+=put.run(id,key,item.kind,item.text,now()).changes;
      for (const m of item.evidence) link.run(id,key,m.id,m.ts);
    }
    for (const row of rows) { check(); mark.run(id,row.id,run.id); }
    const meta={...run,added,processed:rows.length};
    db.prepare('INSERT INTO persona_runs VALUES(?,?,?,?)').run(run.id,id,run.version,JSON.stringify(meta));
    db.prepare('INSERT INTO persona_profiles(dataset,revision) VALUES(?,1) ON CONFLICT(dataset) DO UPDATE SET revision=revision+1').run(id);
    check();
    return meta;
  });
}

function eligibleSample(row,wechat) {
  return row.actor==='self' && row.type==='text' && row.origin==='typed' && !row.recalled && !row.system &&
    !row.replyTo && (!wechat || row.personaEligible===true) && row.text.trim().length>=2 && row.text.length<=120 &&
    !sensitive(row.text) && !/https?:\/\/|[\u0000-\u0008\u000b-\u001f]/i.test(row.text);
}
function sampleMessage(store,id,key) {
  const row=store.db.prepare("SELECT payload FROM messages WHERE dataset=? AND id=? AND actor='self'").get(id,key);
  const m=row&&json(row.payload);
  if (!m||generatedIndex(store.db,store.dataset(id))(m)||!eligibleSample(m,store.dataset(id).meta.format==='wechat')) invalid('该消息不是当前联系人的合格本人文字。');
  return m;
}
export function exampleChoices(store,id,offset=0) {
  const wechat=store.dataset(id).meta.format==='wechat';
  const rows=store.db.prepare(`SELECT payload FROM messages WHERE dataset=? AND actor='self'
    ORDER BY ts DESC,rowid DESC LIMIT 100 OFFSET ?`).all(id,Math.min(1e7,Math.max(0,Math.floor(Number(offset)||0))));
  const isGenerated=generatedIndex(store.db,store.dataset(id));
  return {items:rows.map(r=>json(r.payload)).filter(row=>!isGenerated(row)&&eligibleSample(row,wechat)).map(({id,text,ts})=>({id,text,ts})),more:rows.length===100};
}
