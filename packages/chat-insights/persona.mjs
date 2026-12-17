import { hash, json } from './importers.mjs';
import { selectedBehavior, sharedIn, generatedIndex } from './learning-store.mjs';
import { renderProfile } from './personal-context.cjs';

const kinds = ['style','phrase','topic','memory','example'];
const states = ['pending','approved','dismissed'];
const idPattern = /^[a-f0-9]{32}$/;
const qqNumber = /^[1-9]\d{4,19}$/;
const wxId = /^[A-Za-z0-9_-]{1,160}$/;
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

function binding(meta) {
  const platform = meta.platform;
  if (meta.importWarning || !['qq','wechat'].includes(platform)) return null;
  if (platform === 'qq') {
    const account = [meta.account,meta.selfId].find(v => qqNumber.test(v));
    if (!account) return null;
    return {platform, account, peer: [meta.peerUin,meta.peerId].find(v => qqNumber.test(v)) || ''};
  }
  if (!wxId.test(meta.selfId || '') || !wxId.test(meta.peerId || '') || meta.peerId.endsWith('@chatroom')) return null;
  const directory = meta.boundExport ? meta.exportAccount : '';
  return {platform, account: directory || '', self: meta.selfId, peer: meta.peerId};
}

function verifyBinding(meta,input) {
  const hints = binding(meta);
  if (!hints || input.confirm !== true) invalid('请核对私聊身份后再启用。');
  const {account,peer} = input;
  if (typeof account !== 'string' || typeof peer !== 'string' || account === peer ||
      (hints.account && hints.account !== account) || (hints.peer && hints.peer !== peer))
    invalid('绑定账号与导入记录不一致。');
  if (hints.platform === 'qq') {
    if (!qqNumber.test(peer)) invalid('请填写对方的数字 QQ 号，不要使用昵称或 UID。');
  } else if (!wxId.test(account) || !(account === hints.self || account.startsWith(hints.self + '_'))) {
    invalid('本人账号目录需要与导出的微信身份相符。');
  }
  return {platform:hints.platform,account,peer};
}

function selectedItems(db,id) {
  return db.prepare(`SELECT p.id,p.kind,p.text,p.updated,COUNT(e.message) hits,MAX(e.ts) lastSeen
    FROM persona_items p LEFT JOIN persona_evidence e ON p.id=e.item AND p.dataset=e.dataset
    WHERE p.dataset=? AND p.state='approved' GROUP BY p.id
    ORDER BY hits DESC, lastSeen DESC, updated DESC,p.id`).all(id);
}
export function compile(db,id,base) {
  const items = selectedItems(db,id);
  const lines = [];
  if (base) lines.push(base);
  const limits = {style:6,phrase:12,example:6,topic:10};
  const captions = {example:'我的原话样例，只模仿句式、停顿、标点与情绪强度，不照抄、不引用其中事实',style:'我的表达习惯',phrase:'我用过的口头禅，偶尔自然使用',topic:'与这位联系人的常聊话题，不要硬转场'};
  for (const kind of Object.keys(limits)) {
    const values = items.filter(i => i.kind === kind).slice(0,limits[kind]).map(i => i.text);
    if (values.length) lines.push(captions[kind] + '：' + JSON.stringify(values));
  }
  const linked=sharedIn(db,id);
  const memories = items.filter(i => i.kind === 'memory').concat(linked).sort((a,b) => (b.lastSeen || b.updated)-(a.lastSeen || a.updated))
    .slice(0,250).map(i => i.text);
  const examples=items.filter(i=>i.kind==='example').slice(0,limits.example);
  if (examples.length>=2) {
    const lengths=examples.map(i=>Array.from(i.text).length).sort((a,b)=>a-b);
    lines.push('所选原话的长度中位数约 '+Math.round((lengths[Math.floor((lengths.length-1)/2)]+lengths[Math.floor(lengths.length/2)])/2)+' 字。优先接住对方刚说的具体内容，保留原话的语气和停顿，不必每次都反问或刻意用口头禅。');
  }
  const policy=selectedBehavior(db,id);
  if(policy)lines.push(policy.hint);
  const voice=lines.filter(line=>!line.startsWith(captions.topic+'：')).join('\n');
  return {prefix:lines.join('\n'),voice,memories:[...new Set(memories)],...(policy?{behavior:policy}:{})};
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
  const items = db.prepare(`SELECT p.*,COUNT(e.message) hits,MIN(e.ts) firstSeen,MAX(e.ts) lastSeen,
      SUM(CASE WHEN m.actor='self' THEN 1 ELSE 0 END) selfHits,
      COUNT(DISTINCT CAST((e.ts+28800000)/86400000 AS INTEGER)) days
    FROM persona_items p LEFT JOIN persona_evidence e ON p.dataset=e.dataset AND p.id=e.item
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
  const draft = compile(db,id,p.base);
  const preview = renderProfile(draft,String(query.context || '').slice(0,600));
  const latest = db.prepare('SELECT metadata FROM persona_runs WHERE dataset=? ORDER BY rowid DESC LIMIT 1').get(id);
  return {datasetId:id,version:d.version,revision:p.revision,base:p.base,counts,items,offset,total,seen,
    preview,latest:latest ? json(latest.metadata) : null, binding:binding(d.meta),
    live:p.published ? {platform:p.platform,account:p.account,peer:p.peer,at:p.published_at,transport:JSON.parse(p.published).transport||'desktop',
      changed:p.published!==JSON.stringify({...draft,...(JSON.parse(p.published).transport?{transport:JSON.parse(p.published).transport}:{})})} : null};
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
    let revoke = false;
    if (action==='base') {
      if (typeof input.text!=='string' || input.text.length>12000 || input.text.includes('\0')) invalid('基础 Prompt 不能超过 12000 字符。');
      db.prepare('UPDATE persona_profiles SET base=? WHERE dataset=?').run(input.text.trim(),id);
      revoke = p.base!==input.text.trim();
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
    } else if (action==='review') {
      if (!states.includes(input.state) || !Array.isArray(input.ids) || !input.ids.length || input.ids.length>40 ||
          input.ids.some(key=>!idPattern.test(key)) || (input.text!==undefined && input.ids.length!==1)) invalid('请选择需要处理的条目。');
      for (const key of new Set(input.ids)) {
        const row=db.prepare('SELECT * FROM persona_items WHERE dataset=? AND id=?').get(id,key);
        if (!row) invalid('条目不属于当前联系人。');
        const value=input.text===undefined ? row.text : checkedText(row.kind,input.text);
        if (row.state==='approved' && (input.state!=='approved'||value!==row.text)) revoke=true;
        db.prepare('UPDATE persona_items SET state=?,text=?,updated=? WHERE dataset=? AND id=?').run(input.state,value,now(),id,key);
      }
    } else if (action==='publish') {
      const {platform,account,peer}=verifyBinding(d.meta,input);
      const draft=compile(db,id,p.base);
      if(platform==='wechat' && input.transport==='wechaty')draft.transport='wechaty';
      if (!draft.prefix&&!draft.memories.length) invalid('请先保存基础 Prompt 或确认至少一项条目。');
      if (db.prepare('SELECT 1 FROM persona_profiles WHERE platform=? AND account=? AND peer=? AND dataset<>?').get(platform,account,peer,id))
        invalid('这个会话已绑定另一份资料，请先停用原绑定。');
      db.prepare('UPDATE persona_profiles SET platform=?,account=?,peer=?,published=?,published_at=? WHERE dataset=?')
        .run(platform,account,peer,JSON.stringify(draft),now(),id);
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
