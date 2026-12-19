'use strict';
const path=require('node:path');
const fs=require('node:fs');
const crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');

async function dispatchShare({gate,account,deliver}){
  const wx=gate.channel==='wechat-wechaty';
  if(!gate.valid() || (!wx&&!/^qq-(main|small)$/.test(gate.channel)))return;
  const file=path.join(gate.root,'.local/chat-insights/insights.sqlite');
  if(!fs.existsSync(file))return;
  const db=new DatabaseSync(file);
  let task,attempted=false;
  try {
    db.exec('PRAGMA busy_timeout=150');
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='share_outbox'").get())return;
    const next=db.prepare("SELECT id FROM share_outbox WHERE channel=? AND account=? AND status='queued' ORDER BY created LIMIT 1").get(gate.channel,String(account));
    if(!next)return;
    task=db.prepare("UPDATE share_outbox SET status='sending',updated=? WHERE id=? AND status='queued' RETURNING *").get(Date.now(),next.id);
    if(!task)return;
    const key=wx?task.peer:'private:'+task.peer;
    const check=()=>{
      gate.assert();
      if(task.origin==='reaction' && gate.quietNow(key,account))throw Error('quiet');
      if((wx?!/^[a-zA-Z0-9_-]{1,160}$/.test(task.peer):(!/^[1-9]\d{4,15}$/.test(task.peer)||!Number.isSafeInteger(Number(task.peer))))||
          task.account===task.peer || task.epoch!==gate.state().epoch || Date.now()>=task.expires)throw Error('expired');
      const current=db.prepare(`SELECT p.published FROM persona_profiles p JOIN share_outbox o ON p.dataset=o.dataset
        WHERE o.id=? AND o.status='sending' AND p.platform=? AND p.published IS NOT NULL AND p.published_at=o.published_at
        AND o.account=p.account AND o.peer=p.peer`).get(task.id,wx?'wechat':'qq');
      if(!current||(wx&&JSON.parse(current.published).transport!=='wechaty'))throw Error('binding');
      const meta=JSON.parse(fs.readFileSync(path.join(gate.conversation(key),'meta.json'),'utf8'));
      if(meta.pending||meta.count!==task.activity)throw Error('changed');
    };
    check();
    let image,mime;
    if(task.media) {
      const item=db.prepare('SELECT content,digest,mime FROM share_media WHERE dataset=? AND id=? AND archived=0').get(task.dataset,task.media);
      if(!item||crypto.createHash('sha256').update(item.content).digest('hex')!==item.digest)throw Error('media');
      image=Buffer.from(item.content);mime=item.mime;
    }
    if(!image&&!task.body)throw Error('empty');
    const mark=()=>{check();attempted=true;};
    await deliver({key,body:task.body,image,mime,check,mark,origin:task.origin});
    if(!attempted)throw Error('not submitted');
    db.prepare("UPDATE share_outbox SET status='submitted',updated=?,note=? WHERE id=? AND status='sending'").run(Date.now(),wx?'Wechaty 已提交':'QQ 网关已接受',task.id);
    return 'submitted';
  } catch(error) {
    if(!task)throw error;
    const status=attempted?'unknown':'blocked';
    db.prepare("UPDATE share_outbox SET status=?,updated=?,note=? WHERE id=? AND status='sending'")
      .run(status,Date.now(),attempted?'发送结果未确认，请检查客户端，未自动重发':'未发送，请检查会话、白名单及接管状态',task.id);
    return status;
  } finally {db.close();}
}
module.exports={dispatchShare};
