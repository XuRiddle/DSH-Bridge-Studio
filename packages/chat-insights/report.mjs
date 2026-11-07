import { KIND_NAMES } from './metrics.mjs';
export const escapeHtml = value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function markdownReport(report,messages){
  const {dataset:d,statistics:s,semantic:c,analysis:a}=report,byId=new Map(messages.map(m=>[m.id,m])),names={self:d.meta.selfName,peer:d.meta.peerName};
  const lines=['# 双方互动分析报告','',`对象：${names.self} / ${names.peer}`,`平台：${d.meta.platform}`,`数据版本：${a.version}；报告状态：${a.status}`,`模型：${a.model.model}；提示词：${report.promptVersion}`,'','统计按账号归属，包含 DSH 代发。仅代表所提供记录；消息、分享和回应的差异不等于对方内心或关系亲密程度。','',
    '| 指标 | '+names.self+' | '+names.peer+' |','|---|---:|---:|',...['messages','characters','turns','opens','activeDays'].map((k,i)=>`| ${['消息条数','文本字符','发言次数','主动开场','活跃天数'][i]} | ${s.self[k]} | ${s.peer[k]} |`),'',
    '## 语义事件','',`模型/人工事件合计 ${c.total} 项；待复核 ${c.unreviewed} 项。`,...Object.entries(KIND_NAMES).map(([k,n])=>`- ${n}：${names.self} ${c.self[k]} / ${names.peer} ${c.peer[k]}`),'',
    '## 口径与覆盖','',...Object.values(s.definitions).map(x=>'- '+x),'- '+c.responseDefinition,'- 不能从这些记录确认已读状态、线下活动或现实中实际履约。','',
    '## 事件证据',''];
  for(const event of report.events.filter(e=>!['dismissed','merged'].includes(e.status))){
    lines.push(`### ${KIND_NAMES[event.kind]} · ${names[event.actor]} · ${event.topic}`,`状态：${event.status}；分享类别：${event.spontaneity}`,event.reason,'');
    for(const id of [...event.messageIds,...event.relatedIds]){const m=byId.get(id);if(m)lines.push(`- [${id}] ${new Date(m.ts).toISOString()} ${names[m.actor]||'未知'}：${m.text||'['+m.type+']'}`);}lines.push('');
  }return lines.join('\n');
}
export function htmlReport(report,messages){const markdown=markdownReport(report,messages);return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>双方互动分析报告</title><body><h1>双方互动分析报告</h1><p>本文件含所选聊天证据，请按私人资料保存。</p><pre>'+escapeHtml(markdown)+'</pre></body></html>';}
export function toChatLab(dataset,messages){const m=dataset.meta;return {chatlab:{version:'0.0.2',exportedAt:Math.floor(Date.now()/1000),generator:'DSH-Bridge-Studio chat-insights'},meta:{name:m.peerName,platform:m.platform,type:'private',ownerId:m.selfId},members:[{platformId:m.selfId,accountName:m.selfName},{platformId:m.peerId,accountName:m.peerName}],messages:messages.filter(x=>!x.system&&x.actor!=='unknown').map(x=>({sender:x.actorId,accountName:x.actor==='self'?m.selfName:m.peerName,timestamp:Math.floor(x.ts/1000),type:({text:0,reply:0,image:1,audio:2,video:3,file:4,emoji:5})[x.type]??99,content:x.text||null,platformMessageId:x.id,...(x.replyTo?{replyToMessageId:x.replyTo}:{})}))};}
