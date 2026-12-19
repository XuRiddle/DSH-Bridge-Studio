import { ownerKey } from './learning-store.mjs';

export const relations = Object.freeze({
  friend:'朋友',close:'好朋友',classmate:'同学',partner:'恋人 / 伴侣',family:'家人',colleague:'同事',other:'其他'
});

export function validateRelation(value) {
  if (value!=='' && (typeof value!=='string' || !Object.hasOwn(relations,value)))
    throw new Error('请选择有效的关系分组。');
  return value;
}

// Absence of a grant always means private. Older libraries and frozen
// publications stay intact, with no backfill inferred from names or messages.
export function installRelationships(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS persona_relations(
      dataset TEXT PRIMARY KEY, relation TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS persona_relation_prompts(
      owner TEXT NOT NULL, relation TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(owner,relation));
    CREATE TABLE IF NOT EXISTS persona_memory_scopes(
      dataset TEXT NOT NULL, item TEXT NOT NULL, scope TEXT NOT NULL CHECK(scope IN ('general','relation')),
      relation TEXT NOT NULL, PRIMARY KEY(dataset,item));
    CREATE TABLE IF NOT EXISTS persona_inputs(
      destination TEXT NOT NULL, source TEXT NOT NULL, field TEXT NOT NULL, PRIMARY KEY(destination,source,field));
    CREATE INDEX IF NOT EXISTS persona_by_source ON persona_inputs(source,field);
    CREATE TRIGGER IF NOT EXISTS forget_persona_inputs AFTER UPDATE OF published ON persona_profiles
      WHEN OLD.published IS NOT NULL BEGIN
        DELETE FROM persona_inputs WHERE destination=OLD.dataset;
      END;`);
}

export function getRelation(db,id) {
  return db.prepare('SELECT relation FROM persona_relations WHERE dataset=?').get(id)?.relation || '';
}

export const qqNumber = /^[1-9]\d{4,19}$/;
export const wxId = /^[A-Za-z0-9_-]{1,160}$/;

export function binding(meta) {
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

// Both profile publication and standalone timing rules use the same checks.
// Verifying a timing target never grants permission to send.
export function verifyBinding(meta,input) {
  const hints=binding(meta);
  if (!hints || input.confirm!==true) throw new Error('请核对私聊身份后再启用。');
  const {account,peer}=input;
  if (typeof account!=='string' || typeof peer!=='string' || account===peer ||
      (hints.account && hints.account!==account) || (hints.peer && hints.peer!==peer))
    throw new Error('绑定账号与导入记录不一致。');
  if (hints.platform==='qq') {
    if (!qqNumber.test(peer)) throw new Error('请填写对方的数字 QQ 号，不要使用昵称或 UID。');
  } else if (!wxId.test(account) || !(account===hints.self || account.startsWith(hints.self+'_'))) {
    throw new Error('本人账号目录需要与导出的微信身份相符。');
  }
  return {platform:hints.platform,account,peer};
}

function shareOwner(meta) {
  return meta.selfId && meta.peerId && meta.selfId!==meta.peerId && binding(meta) ? ownerKey(meta) : null;
}

// Use the same exact identity boundary as behavior baselines. Never use
// display names, the cross-platform link graph, or another live selection.
export function contacts(db,id) {
  const meta=JSON.parse(db.prepare('SELECT meta FROM datasets WHERE id=?').get(id).meta);
  const owner=shareOwner(meta), relation=getRelation(db,id), sources=[];
  if (owner) {
    const rows=db.prepare(`SELECT d.id,d.meta,r.relation FROM datasets d LEFT JOIN persona_relations r ON r.dataset=d.id
      WHERE d.id<>? AND json_extract(d.meta,'$.platform')=? AND json_extract(d.meta,'$.selfId')=?
      ORDER BY d.updated DESC,d.id`).all(id,meta.platform,meta.selfId);
    for (const row of rows) {
      const other=JSON.parse(row.meta);
      if (shareOwner(other)===owner) sources.push({id:row.id,platform:other.platform,self:other.selfName,
        peer:other.peerName,peerId:other.peerUin||other.peerId,relation:row.relation||''});
    }
  }
  return {id,owner,relation,sources};
}

export function relationPrompt(db,owner,relation) {
  if (!owner || !relation) return '';
  return db.prepare('SELECT text FROM persona_relation_prompts WHERE owner=? AND relation=?').get(owner,relation)?.text || '';
}

const clearLive='platform=NULL,account=NULL,peer=NULL,published=NULL,published_at=NULL';

// The sharing service already withdraws scheduled sends when published is
// cleared. Invalidate only snapshots that actually used the edited input.
export function revokeInput(db,source,field) {
  return db.prepare(`UPDATE persona_profiles SET revision=revision+1,${clearLive}
    WHERE published IS NOT NULL AND dataset<>? AND dataset IN
      (SELECT destination FROM persona_inputs WHERE source=? AND field=?)`).run(source,source,field).changes;
}

export function recordInputs(db,destination,inputs) {
  const put=db.prepare('INSERT OR IGNORE INTO persona_inputs VALUES(?,?,?)');
  for (const [source,field] of inputs) put.run(destination,source,field);
}

export function borrowers(db,id) {
  return db.prepare(`SELECT destination AS id, MAX(field='prompt') AS prompt, MAX(field='library') AS library
    FROM persona_inputs WHERE source=? AND destination<>? AND field IN ('prompt','library')
    GROUP BY destination ORDER BY destination`).all(id,id);
}

function bump(db,id,revoke) {
  db.prepare(`INSERT INTO persona_profiles(dataset,revision) VALUES(?,1)
    ON CONFLICT(dataset) DO UPDATE SET revision=revision+1${revoke?','+clearLive:''}`).run(id);
}

// All mutations below run inside the caller's IMMEDIATE transaction.
export function assignRelation(db,id,value) {
  const relation=validateRelation(value);
  if (relation===getRelation(db,id)) return false;
  const previous=db.prepare("SELECT item FROM persona_memory_scopes WHERE dataset=? AND scope='relation'").all(id);
  for (const {item} of previous) revokeInput(db,id,item);
  db.prepare("DELETE FROM persona_memory_scopes WHERE dataset=? AND scope='relation'").run(id);
  db.prepare('INSERT INTO persona_relations VALUES(?,?) ON CONFLICT(dataset) DO UPDATE SET relation=excluded.relation').run(id,relation);
  revokeInput(db,id,'prompt');
  revokeInput(db,id,'library');
  bump(db,id,true);
  return true;
}

export function saveRelationPrompt(db,id,value) {
  const {owner,relation,sources}=contacts(db,id);
  if (!owner || !relation) throw new Error('请选择有稳定账号的联系人并设置关系分组。');
  if (typeof value!=='string' || value.length>2000 || value.includes('\0')) throw new Error('关系 Prompt 不能超过 2000 字符。');
  const text=value.trim();
  if (relationPrompt(db,owner,relation)===text) return;
  db.prepare(`INSERT INTO persona_relation_prompts VALUES(?,?,?)
    ON CONFLICT(owner,relation) DO UPDATE SET text=excluded.text`).run(owner,relation,text);
  const members=[id,...sources.filter(row=>row.relation===relation).map(row=>row.id)];
  // Every member can edit the same template. Bump even the unpublished
  // members to prevent a second editor saving over the first.
  const used=db.prepare(`SELECT DISTINCT destination FROM persona_inputs
    WHERE field='prompt' AND source IN (SELECT value FROM json_each(?))`).all(JSON.stringify(members));
  const targets=new Set(used.map(row=>row.destination));
  for (const target of new Set([...members,...targets])) bump(db,target,targets.has(target));
}

export function setMemoryScope(db,id,item,scope) {
  if (!['private','relation','general'].includes(scope)) throw new Error('长期记忆的使用范围无效。');
  if (scope==='private') {
    db.prepare('DELETE FROM persona_memory_scopes WHERE dataset=? AND item=?').run(id,item);
    return;
  }
  const {owner,relation}=contacts(db,id);
  if (!owner) throw new Error('该来源缺少稳定账号，不能跨联系人共享记忆。');
  if (scope==='relation' && !relation) throw new Error('请先设置关系分组，再共享关系记忆。');
  db.prepare(`INSERT INTO persona_memory_scopes VALUES(?,?,?,?) ON CONFLICT(dataset,item)
    DO UPDATE SET scope=excluded.scope,relation=excluded.relation`).run(id,item,scope,scope==='relation'?relation:'');
}

export function sharedLibrary(db,group,relation,includeGeneral) {
  if (!group.owner || (!includeGeneral && !relation)) return [];
  const members=[group.id,...group.sources.map(row=>row.id)];
  return db.prepare(`SELECT p.dataset,p.id,p.text,p.updated,s.scope,json_extract(d.meta,'$.peerName') peer,
      (SELECT MAX(ts) FROM persona_evidence WHERE dataset=p.dataset AND item=p.id) lastSeen
    FROM persona_memory_scopes s JOIN persona_items p ON p.dataset=s.dataset AND p.id=s.item
    JOIN datasets d ON d.id=p.dataset LEFT JOIN persona_relations r ON r.dataset=p.dataset
    WHERE p.state='approved' AND p.kind='memory' AND p.dataset IN (SELECT value FROM json_each(?))
      AND ((s.scope='general' AND ?=1) OR (s.scope='relation' AND s.relation=? AND r.relation=s.relation AND s.relation<>''))
    ORDER BY COALESCE(lastSeen,p.updated) DESC,p.dataset,p.id LIMIT 250`).all(JSON.stringify(members),Number(includeGeneral),relation);
}
