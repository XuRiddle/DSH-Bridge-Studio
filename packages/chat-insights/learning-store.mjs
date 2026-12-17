import { hash } from './importers.mjs';

export function installLearning(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS behavior_settings(
    dataset TEXT PRIMARY KEY, config TEXT NOT NULL DEFAULT '{}', selected TEXT, revision INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS behavior_versions(
      id TEXT PRIMARY KEY,dataset TEXT NOT NULL,created INTEGER NOT NULL,version INTEGER NOT NULL,report TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS behavior_history ON behavior_versions(dataset,created);
    CREATE TABLE IF NOT EXISTS generated_sends(
      platform TEXT NOT NULL,account TEXT NOT NULL,peer TEXT NOT NULL,ts INTEGER NOT NULL,digest TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS behavior_authorship ON generated_sends(platform,account,ts);
    CREATE TABLE IF NOT EXISTS person_links(qq TEXT PRIMARY KEY,wechat TEXT NOT NULL UNIQUE,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS shared_memories(
      source TEXT NOT NULL,destination TEXT NOT NULL,item TEXT NOT NULL,PRIMARY KEY(source,destination,item));
    CREATE TRIGGER IF NOT EXISTS remove_shared_after_edit AFTER UPDATE OF state,text ON persona_items
      WHEN OLD.kind='memory' AND (NEW.state<>'approved' OR NEW.text<>OLD.text)
      BEGIN DELETE FROM shared_memories WHERE source=OLD.dataset AND item=OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS revoke_shared_memory AFTER DELETE ON shared_memories
      BEGIN
        UPDATE persona_profiles SET revision=revision+1,platform=NULL,account=NULL,peer=NULL,published=NULL,published_at=NULL
          WHERE dataset=OLD.destination;
      END;
    CREATE TRIGGER IF NOT EXISTS unlink_person AFTER DELETE ON person_links
      BEGIN DELETE FROM shared_memories WHERE source IN (OLD.qq,OLD.wechat); END;`);
}

export function settings(db,id){
  const row=db.prepare('SELECT * FROM behavior_settings WHERE dataset=?').get(id);
  return {revision:row?.revision||0,selected:row?.selected||null,config:JSON.parse(row?.config||'{}')};
}

export function ownerKey(meta) {
  return JSON.stringify([meta.platform,meta.account||meta.selfId,meta.selfId]);
}

export function compatible(a,b) {
  return a.id!==b.id && !!a.meta.selfId && !a.meta.importWarning && !b.meta.importWarning &&
    ownerKey(a.meta)===ownerKey(b.meta) && a.meta.peerId!==b.meta.peerId;
}

export function modelById(db,id,modelId){
  if(!modelId)return null;
  const row=db.prepare('SELECT report FROM behavior_versions WHERE dataset=? AND id=?').get(id,modelId);
  if(!row)throw new Error('该版本不属于当前联系人。');
  return JSON.parse(row.report);
}
export function selectedBehavior(db,id) {
  const v=modelById(db,id,settings(db,id).selected);
  return v ? {version:v.id,...v.policy} : null;
}
export function linkedId(db,id){
  const pair=db.prepare('SELECT * FROM person_links WHERE qq=? OR wechat=?').get(id,id);
  return pair ? (id===pair.qq?pair.wechat:pair.qq) : null;
}
export function sharedIn(db,id) {
  return db.prepare(`SELECT p.id,p.text,p.updated FROM shared_memories s JOIN persona_items p
    ON p.id=s.item AND p.dataset=s.source WHERE s.destination=? AND p.kind='memory' AND p.state='approved'
    ORDER BY p.updated DESC,p.id`).all(id);
}

export function modelView(store,id,requested) {
  const db=store.db,d=store.dataset(id),s=settings(db,id);
  const list=store.list(),pair=linkedId(db,id);
  const title=row=>({id:row.id,platform:row.meta.platform,peer:row.meta.peerName,self:row.meta.selfName,count:row.count});
  const other=d.meta.platform==='qq'?'wechat':d.meta.platform==='wechat'?'qq':null;
  const versions=db.prepare('SELECT id,created,version FROM behavior_versions WHERE dataset=? ORDER BY created DESC,rowid DESC').all(id);
  const incoming=sharedIn(db,id);
  const outgoing=pair ? db.prepare(`SELECT p.id,p.text,EXISTS(SELECT 1 FROM shared_memories s WHERE s.source=p.dataset AND s.item=p.id AND s.destination=?) shared
    FROM persona_items p WHERE p.dataset=? AND p.kind='memory' AND p.state='approved' ORDER BY updated DESC`).all(pair,id):[];
  return {...s,versions,report:modelById(db,id,requested||versions[0]?.id),
    baselines:list.filter(row=>compatible(d,row)).map(title),pair,
    others:list.filter(row=>other && row.meta.platform===other && !row.meta.importWarning).map(title),
    incoming,outgoing,version:d.version};
}

function bump(db,id) {
  db.prepare('INSERT INTO behavior_settings(dataset,revision) VALUES(?,1) ON CONFLICT(dataset) DO UPDATE SET revision=revision+1').run(id);
  db.prepare('INSERT INTO persona_profiles(dataset,revision) VALUES(?,1) ON CONFLICT(dataset) DO UPDATE SET revision=revision+1').run(id);
}
export function updateLearning(store,id,body) {
  const db=store.db;
  return store.transaction(()=>{
    const d=store.dataset(id),previous=settings(db,id),pair=linkedId(db,id);
    if(body.revision!==previous.revision || body.profileRevision!==(db.prepare('SELECT revision FROM persona_profiles WHERE dataset=?').get(id)?.revision||0))
      throw Object.assign(new Error('资料已变化，请刷新后重试。'),{status:409});
    if(body.action==='select'){
      if(body.modelId!==null) modelById(db,id,body.modelId);
      bump(db,id);
      db.prepare('UPDATE behavior_settings SET selected=? WHERE dataset=?').run(body.modelId,id);
      if(!body.modelId)db.prepare('UPDATE persona_profiles SET published=NULL,published_at=NULL,platform=NULL,account=NULL,peer=NULL WHERE dataset=? AND published IS NOT NULL').run(id);
      return {ok:true};
    }
    if(body.action==='stopLearning'){
      bump(db,id);
      db.prepare('UPDATE behavior_settings SET config=? WHERE dataset=?').run(JSON.stringify({...previous.config,auto:false}),id);
      return {ok:true};
    }
    if(body.action==='link'){
      const alt=store.dataset(body.other);
      if(body.confirm!==true || d.meta.importWarning || alt.meta.importWarning ||
         [d.meta.platform,alt.meta.platform].sort().join(',')!=='qq,wechat')throw new Error('请核对同一人的 QQ 和微信私聊，不能使用纯文本昵称绑定。');
      if(pair||linkedId(db,alt.id))throw new Error('其中一个会话已有关联，请先解除原关联。');
      const [qq,wx]=d.meta.platform==='qq'?[id,alt.id]:[alt.id,id];
      db.prepare('INSERT INTO person_links VALUES(?,?,?)').run(qq,wx,Date.now());
      bump(db,alt.id);
    }else if(body.action==='unlink' && pair && body.other===pair){
      db.prepare('DELETE FROM person_links WHERE qq=? OR wechat=?').run(id,id);
      bump(db,pair);
    }else if(body.action==='shareMemory' && pair && body.other===pair){
      if(typeof body.enable!=='boolean')throw new Error('请选择共享或撤回。');
      const item=db.prepare("SELECT id FROM persona_items WHERE dataset=? AND id=? AND kind='memory' AND state='approved'").get(id,body.item);
      if(!item)throw new Error('只能共享此会话已确认的长期记忆。');
      if(body.enable)db.prepare('INSERT OR IGNORE INTO shared_memories VALUES(?,?,?)').run(id,pair,item.id);
      else db.prepare('DELETE FROM shared_memories WHERE source=? AND destination=? AND item=?').run(id,pair,item.id);
      bump(db,pair);
    }else throw new Error('该联系人未关联，或操作参数无效。');
    bump(db,id);return {ok:true};
  });
}

// Missing sender provenance is never evidence of human authorship. Match
// Studio's outgoing hashes conservatively, including uncertain submissions.
export function generatedIndex(db,d) {
  const {platform,account,selfId,exportAccount}=d.meta;
  const live=db.prepare('SELECT account FROM persona_profiles WHERE dataset=?').get(d.id);
  const accounts=[...new Set([account,selfId,exportAccount,live?.account].filter(Boolean))];
  if(platform==='wechat'&&selfId){
    for(const {account:name} of db.prepare("SELECT DISTINCT account FROM generated_sends WHERE platform='wechat'").all())
      if(name.startsWith(selfId+'_')&&!accounts.includes(name))accounts.push(name);
  }
  const rows=db.prepare('SELECT digest,ts,peer FROM generated_sends WHERE platform=? AND account=?');
  const exactPeer=platform==='wechat'?d.meta.peerId:d.meta.peerUin||(/^[1-9]\d{4,19}$/.test(d.meta.peerId)?d.meta.peerId:null);
  const index=new Map();
  for(const owner of accounts)for(const {digest,ts,peer} of rows.iterate(platform,owner)){
    if(exactPeer && exactPeer!==peer)continue;
    if(!index.has(digest))index.set(digest,new Set());
    index.get(digest).add(Math.floor(ts/60000));
  }
  return m=>{
    if(m.actor!=='self')return false;
    if(m.authorKind==='ai')return true;
    if(!index.size)return false;
    const times=index.get(hash((m.text||'').trim()||'[media]'));
    if (!times)return false;
    const minute=Math.floor(m.ts/60000);
    return [-2,-1,0,1,2].some(delta=>times.has(minute+delta));
  };
}
