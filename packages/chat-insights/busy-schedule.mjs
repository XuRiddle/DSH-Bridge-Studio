import { hash, json } from './importers.mjs';
import { ownerKey } from './learning-store.mjs';
import control from '../reply-control/core.cjs';

// Keep schedules separate from ordinary policies. Removing a time window
// must not create, copy or reset a contact's normal timing override.
export function installSchedule(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS busy_schedules(
      scope TEXT NOT NULL CHECK(scope IN ('global','relation','contact')),
      owner TEXT NOT NULL,subject TEXT NOT NULL,revision INTEGER NOT NULL,windows TEXT NOT NULL,
      PRIMARY KEY(scope,owner,subject));
    CREATE VIEW IF NOT EXISTS busy_windows AS
      SELECT e.platform,e.account,e.peer,c.windows AS contact_windows,g.windows AS relation_windows
      FROM busy_effective e JOIN busy_targets t ON t.dataset=e.dataset
      LEFT JOIN persona_relations r ON r.dataset=e.dataset
      LEFT JOIN busy_schedules c ON c.scope='contact' AND c.owner=t.owner AND c.subject=e.dataset
      LEFT JOIN busy_schedules g ON g.scope='relation' AND g.owner=t.owner AND g.subject=r.relation;`);
}

const minutes=text=>Number(text.slice(0,2))*60+Number(text.slice(3));
const week=7*1440;
export function validateWindows(input) {
  if (!Array.isArray(input) || input.length>32) throw new Error('每一层最多设置 32 个时段。');
  const segments=[];
  const windows=input.map(row=>{
    if (!control.validWindow(row))
      throw new Error('请填写 1–24 字的时段名称，至少选一天，起止时间不能相同。概率限 0–100%，等待范围限 0–1440 分钟。');
    const {label,days,start,end,replyProbability,probability,minMinutes,maxMinutes}=row;
    const duration=(minutes(end)-minutes(start)+1440)%1440;
    for (const day of days) {
      const from=(day-1)*1440+minutes(start), to=from+duration;
      segments.push([from,Math.min(to,week),label]);
      // Split Sunday-to-Monday wraparound before comparing the intervals.
      if (to>week) segments.push([0,to-week,label]);
    }
    return {label:label.trim(),days:[...days].sort((a,b)=>a-b),start,end,replyProbability,probability,minMinutes,maxMinutes};
  });
  segments.sort((a,b)=>a[0]-b[0]);
  for (let i=1;i<segments.length;i++) {
    if (segments[i][0]<segments[i-1][1])
      throw new Error(`「${segments[i-1][2]}」和「${segments[i][2]}」的时间重叠，请检查星期和跨午夜设置。`);
  }
  return windows;
}

export function scheduleState(db,ordinary,owner,now=Date.now()) {
  const {datasetId,relation='',binding,source,effective}=ordinary;
  const read=db.prepare('SELECT revision,windows FROM busy_schedules WHERE scope=? AND owner=? AND subject=?');
  const global=read.get('global','','');
  const group=binding && relation ? read.get('relation',owner,relation) : null;
  const contact=binding ? read.get('contact',owner,datasetId) : null;
  const schedules={global:json(global?.windows??'[]'),relation:json(group?.windows??'[]'),contact:json(contact?.windows??'[]')};
  const matched=control.activeWindow(binding?.ready?schedules:{global:schedules.global},now);
  const revision=hash([datasetId,owner,relation,binding,global?.revision,group?.revision,contact?.revision]);
  return {revision,schedules,relation,now,current:matched || {source,window:null,policy:{...effective,replyProbability:100}}};
}

export function writeSchedule(db,ordinary,owner,input) {
  const previous=scheduleState(db,ordinary,owner);
  if (previous.revision!==input.revision)
    throw Object.assign(new Error('时段、关系或会话身份已变化，请重新读取后再保存。'),{status:409});
  const {scope}=input;
  const {datasetId,relation,binding}=ordinary;
  if (datasetId ? !binding || !['relation','contact'].includes(scope) : scope!=='global')
    throw new Error('请在对应的全局设置或私聊中编辑时段。');
  if (scope==='relation' && !relation) throw new Error('请先选择联系人关系。');
  const windows=validateWindows(input.windows);
  if (scope==='contact' && !binding.ready && windows.length) throw new Error('请先核对联系人账号。');
  const subject=scope==='global'?'':scope==='contact'?datasetId:relation;
  db.prepare(`INSERT INTO busy_schedules VALUES(?,?,?,1,?) ON CONFLICT(scope,owner,subject)
    DO UPDATE SET revision=revision+1,windows=excluded.windows`).run(scope,owner,subject,JSON.stringify(windows));
  return scheduleState(db,ordinary,owner);
}

export function scheduleView(store,ordinary,input) {
  const owner=ordinary.datasetId?ownerKey(store.dataset(ordinary.datasetId).meta):'';
  return input===undefined ? scheduleState(store.db,ordinary,owner) : writeSchedule(store.db,ordinary,owner,input);
}
