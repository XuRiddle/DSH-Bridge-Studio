import { hash, json } from './importers.mjs';
import { ownerKey } from './learning-store.mjs';
import { binding, verifyBinding, getRelation, relations, wxId } from './relationships.mjs';
import control from '../reply-control/core.cjs';
import { scheduleView } from './busy-schedule.mjs';

// Both bridges look up a single real destination. The view deliberately has
// no join to the borrowed Prompt, library, messages or selected behavior.
export function installBusy(db) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='busy_effective'").get()) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS busy_targets(
        dataset TEXT PRIMARY KEY, owner TEXT NOT NULL, platform TEXT NOT NULL,
        account TEXT NOT NULL, peer TEXT NOT NULL, confirmed INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS busy_destination ON busy_targets(platform,account,peer);
      CREATE INDEX IF NOT EXISTS busy_owner ON busy_targets(owner,confirmed,account);
      CREATE TABLE IF NOT EXISTS busy_overrides(
        scope TEXT NOT NULL CHECK(scope IN ('relation','contact')), owner TEXT NOT NULL,
        subject TEXT NOT NULL, revision INTEGER NOT NULL, policy TEXT,
        PRIMARY KEY(scope,owner,subject));
      CREATE VIEW IF NOT EXISTS busy_effective AS
        SELECT t.dataset,t.platform,t.account,t.peer,COALESCE(c.policy,g.policy) AS policy
        FROM busy_targets t
        LEFT JOIN persona_relations r ON r.dataset=t.dataset
        LEFT JOIN busy_overrides c ON c.scope='contact' AND c.owner=t.owner AND c.subject=t.dataset
        LEFT JOIN busy_overrides g ON g.scope='relation' AND g.owner=t.owner AND g.subject=r.relation
        LEFT JOIN persona_profiles live ON live.platform=t.platform AND live.account=t.account AND live.peer=t.peer
        WHERE live.dataset=t.dataset OR (live.dataset IS NULL AND NOT EXISTS (
          SELECT 1 FROM busy_targets other WHERE other.platform=t.platform AND other.account=t.account
            AND other.peer=t.peer AND other.dataset<>t.dataset AND other.confirmed>=t.confirmed));`);
    // One-time upgrade uses only identity metadata. It neither publishes a
    // profile nor changes existing activation, memory or takeover settings.
    for (const row of db.prepare('SELECT id,meta FROM datasets').all()) syncBusyTarget(db,row.id,json(row.meta));
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function identity(meta) {
  const hints=binding(meta);
  if (!hints || !meta.selfId || !meta.peerId || meta.selfId===meta.peerId) return null;
  if (hints.platform==='wechat' && hints.account && (!wxId.test(hints.account) ||
      !(hints.account===hints.self || hints.account.startsWith(hints.self+'_')))) return null;
  if (hints.account && hints.account===hints.peer) return null;
  return hints;
}

function target(db,id) {
  return db.prepare('SELECT * FROM busy_targets WHERE dataset=?').get(id);
}

function liveBinding(db,id) {
  return db.prepare('SELECT account,peer FROM persona_profiles WHERE dataset=? AND published IS NOT NULL').get(id);
}

// A raw WeChat file has a sender ID but may omit the local account directory.
// Reuse an exact verified directory for that owner only if it is unambiguous.
function wechatDirectory(db,owner,self) {
  const known=db.prepare('SELECT DISTINCT account FROM busy_targets WHERE owner=? AND confirmed=1 LIMIT 2').all(owner);
  return known.length===1?known[0].account:self;
}

function alignWechatAccount(db,owner,self) {
  const account=wechatDirectory(db,owner,self);
  db.prepare('UPDATE busy_targets SET account=? WHERE owner=? AND confirmed=0 AND account<>?').run(account,owner,account);
}

// Import, explicit timing confirmation, and profile publication share this
// index. Retain verified IDs across re-imports and profile deactivation.
export function syncBusyTarget(db,id,meta,explicit) {
  const hints=identity(meta);
  const previous=target(db,id);
  if (!hints) {
    if (previous) db.prepare('DELETE FROM busy_targets WHERE dataset=?').run(id);
    if (previous?.confirmed && previous.platform==='wechat') alignWechatAccount(db,previous.owner,meta.selfId);
    return;
  }
  const owner=ownerKey(meta);
  const live=liveBinding(db,id);
  const verified=explicit || live || (previous?.confirmed ? previous : null);
  // Re-importing metadata must not redirect an already published chat.
  const account=live?.account || hints.account || verified?.account || wechatDirectory(db,owner,hints.self);
  const peer=live?.peer || hints.peer || verified?.peer;
  if (!account || !peer) return;
  const confirmed=Number((verified?.account===account && verified?.peer===peer) ||
    (hints.platform==='wechat' && !!hints.account));
  db.prepare(`INSERT INTO busy_targets VALUES(?,?,?,?,?,?) ON CONFLICT(dataset) DO UPDATE SET
    owner=excluded.owner,platform=excluded.platform,account=excluded.account,peer=excluded.peer,confirmed=excluded.confirmed`)
    .run(id,owner,hints.platform,account,peer,confirmed);
  if (hints.platform==='wechat' && confirmed && (!previous?.confirmed || previous.account!==account))
    alignWechatAccount(db,owner,hints.self);
}

function bindingView(db,id,hints) {
  if (!hints) return null;
  const stored=target(db,id),live=liveBinding(db,id);
  const account=stored?.account || hints.account || hints.self || '';
  const peer=stored?.peer || hints.peer;
  // A published target wins over imported duplicates. Otherwise ties are
  // ambiguous and both bridges fall back to the global default.
  const resolved=stored && db.prepare('SELECT dataset FROM busy_effective WHERE platform=? AND account=? AND peer=?')
    .get(hints.platform,account,peer);
  const ready=resolved?.dataset===id;
  const conflict=stored && !ready ? '同一私聊对应多份记录。请核对账号和已启用的会话，避免将规则用于其他联系人。' : '';
  return {...hints,account,peer,fixedAccount:!!(live || hints.account),fixedPeer:!!(live || hints.peer),ready,conflict};
}

function rule(db,scope,owner,subject) {
  if (!subject) return null;
  return db.prepare('SELECT revision,policy FROM busy_overrides WHERE scope=? AND owner=? AND subject=?')
    .get(scope,owner,subject);
}

function ordinaryView(store,id,global) {
  const {db}=store, {meta}=store.dataset(id), owner=ownerKey(meta), relation=getRelation(db,id);
  const destination=bindingView(db,id,identity(meta));
  const byGroup=rule(db,'relation',owner,relation), byContact=rule(db,'contact',owner,id);
  const group=destination && byGroup?.policy ? json(byGroup.policy) : null;
  const contact=destination && byContact?.policy ? json(byContact.policy) : null;
  const source=!destination?.ready?'global':contact?'contact':group?'relation':'global';
  const effective=source==='contact'?contact:source==='relation'?group:global;
  const revision=hash([id,owner,relation,destination,byGroup?.revision,byContact?.revision,global]);
  return {datasetId:id,revision,relations,relation,global,group,contact,source,effective,binding:destination,
    ownerLabel:[meta.platform==='wechat'?'微信':meta.platform==='qq'?'QQ':meta.platform,meta.selfName].join(' · ')};
}

export function busyView(store,id,global) {
  const ordinary=ordinaryView(store,id,global);
  return {...ordinary,current:scheduleView(store,ordinary).current};
}

export function busySchedule(store,id,global,input) {
  const run=()=>{
    const ordinary=id?ordinaryView(store,id,global):{source:'global',effective:global};
    return scheduleView(store,ordinary,input);
  };
  return input===undefined?run():store.transaction(run);
}

export function updateBusy(store,id,body,global) {
  return store.transaction(()=>{
    const {db}=store, {meta}=store.dataset(id), current=ordinaryView(store,id,global);
    if (current.revision!==body.revision)
      throw Object.assign(new Error('分组、账号或忙碌设置已变化，请重新读取后再保存。'),{status:409});
    if (!current.binding) throw new Error('该记录没有可核对的私聊身份，不能设置忙碌规则。');
    const {scope,policy}=body;
    if (scope==='binding') {
      const verified=verifyBinding(meta,body);
      const {account,peer,platform}=verified, live=liveBinding(db,id);
      if (live && (live.account!==account || live.peer!==peer))
        throw new Error('已启用的私聊身份不能在忙碌设置中更改。');
      const duplicate=db.prepare(`SELECT 1 FROM busy_targets WHERE platform=? AND account=? AND peer=? AND dataset<>?
        AND (confirmed=1 OR ?=0)`).get(platform,account,peer,id,Number(current.binding.account===account && current.binding.peer===peer));
      if (duplicate) throw new Error('该私聊账号已对应另一位联系人，请核对后重试。');
      syncBusyTarget(db,id,meta,verified);
    } else {
      if (!['contact','relation'].includes(scope)) throw new Error('忙碌规则范围无效。');
      if (scope==='relation' && !current.relation) throw new Error('请先选择联系人关系。');
      if (scope==='contact' && policy!==null && !current.binding.ready) throw new Error('请先核对当前联系人账号。');
      if (policy!==null && (!policy || !control.validBusy({...policy,revision:0})))
        throw new Error('触发概率应为 0–100%，等待时间应为 0–1440 分钟，最短时间不能超过最长时间。');
      const subject=scope==='contact'?id:current.relation,owner=ownerKey(meta);
      // Retain the revision on reset. A stale editor cannot revive a rule
      // that was added and then removed while the form was open.
      const revision=(rule(db,scope,owner,subject)?.revision||0)+1;
      const value=policy===null?null:JSON.stringify({revision,probability:policy.probability,
        minMinutes:policy.minMinutes,maxMinutes:policy.maxMinutes});
      db.prepare(`INSERT INTO busy_overrides VALUES(?,?,?,?,?) ON CONFLICT(scope,owner,subject)
        DO UPDATE SET revision=excluded.revision,policy=excluded.policy`).run(scope,owner,subject,revision,value);
    }
    return busyView(store,id,global);
  });
}
