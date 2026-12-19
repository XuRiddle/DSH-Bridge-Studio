import { renderStyle,renderRhythm,renderTopicFrequency,renderNarrative,renderFindings,replyQualities,responsePatternNames } from './insights-visuals.js';
import { renderUpload,bindUpload } from './insights-upload.js';
let root,api,toast,esc,timer;
const S={status:null,sources:null,preview:null,datasetId:'',overview:null,report:null,tab:'overview',scope:{},selectedAnalysis:'',lastJobs:'',question:null,manualImports:new Set(),previewJob:null};
const tabs=[['overview','互动总览'],['initiative','主动联系与话题'],['sharing','生活分享与关心'],['style','说话风格'],['response','回应与支持'],['timeline','互动时间线'],['report','AI报告'],['evidence','证据与校正']];
const kinds={new_topic:'新话题',life_share:'生活分享',care:'关注与回访',response:'回应承接',invitation:'邀约',support:'支持与帮助',repair:'分歧修复'};
const spont={spontaneous:'自发分享',prompted:'被问后分享',mixed:'混合分享',uncertain:'无法判断',na:'不适用'};
const statuses={queued:'等待中',running:'处理中',cancelling:'正在取消',completed:'已完成',cancelled:'已取消',failed:'失败',interrupted:'已中断'};
const terminal=s=>['completed','cancelled','failed','interrupted'].includes(s);
const sameScope=(a={},b={})=>(a.start||'')===(b.start||'')&&(a.end||'')===(b.end||'')&&Number(a.gapMinutes||240)===Number(b.gapMinutes||240)&&Number(a.turnSeconds||120)===Number(b.turnSeconds||120)&&Number(a.followupMinutes||30)===Number(b.followupMinutes||30);
const options=(values,selected)=>values.map(([value,label])=>`<option value="${esc(value)}" ${String(value)===String(selected)?'selected':''}>${esc(label)}</option>`).join('');
const button=(action,label,extra='')=>`<button class="button ${action==='analyze'?'primary':'small'}" type="button" data-insight="${action}" ${extra}>${label}</button>`;
const field=(id,label,type='text',value='',attrs='')=>`<div class="field"><label for="${id}">${label}</label><input id="${id}" name="${id}" type="${type}" value="${esc(value)}" ${attrs}></div>`;
function names(){return {self:S.overview?.dataset.meta.selfName||'我的账号',peer:S.overview?.dataset.meta.peerName||'对方账号'};}
function pickedScope(){const f=root?.querySelector('#insight-scope');return f?Object.fromEntries(new FormData(f)):S.scope;}
function chart(rows){
  if(!rows.length)return '<div class="empty">所选范围没有可显示的数据。</div>';
  const max=Math.max(1,...rows.flatMap(r=>[r.self||0,r.peer||0])),n=names();
  return `<div class="insight-chart" role="img" aria-label="${esc(n.self)}与${esc(n.peer)}的双向比较"><div class="insight-legend"><span class="insight-self">● ${esc(n.self)}</span><span class="insight-peer">● ${esc(n.peer)}</span></div>${rows.map(r=>`<div class="insight-chart-row"><span>${esc(r.label||r.month)}</span><svg viewBox="0 0 260 38" aria-hidden="true"><rect class="insight-bar-self" x="0" y="3" width="${Math.round((r.self||0)/max*258)}" height="12" rx="3"/><rect class="insight-bar-peer" x="0" y="21" width="${Math.round((r.peer||0)/max*258)}" height="12" rx="3"/></svg><b>${r.self||0} / ${r.peer||0}</b></div>`).join('')}</div>`;
}
function renderModelSettings(cfg){return `<details class="panel insight-settings"><summary>模型设置</summary><form id="insight-provider"><div class="editor-grid"><div class="field"><label for="insight-mode">分析模型来源</label><select id="insight-mode" name="mode">${options([['dsh','连接本机 DSH'],['api','OpenAI 兼容 API / 本地模型']],cfg.mode)}</select></div>${field('insight-api-url','API地址','url',cfg.baseUrl||'','placeholder="https://…/v1"')}${field('insight-api-model','模型名称','text',cfg.model||'')}<div id="insight-saved-key" class="field"><label>已保存的API Key</label><code>${esc(cfg.apiKeyMasked||'未设置')}</code></div>${field('insight-api-key','API Key','password','','autocomplete="off" placeholder="'+(cfg.hasApiKey?'留空保留原值':'填写API Key')+'"')}</div><details class="insight-model-advanced"><summary>高级参数</summary><div class="editor-grid">${field('insight-cache-tag','缓存版本','text',cfg.cacheTag||'initial')}${field('insight-timeout','请求超时（秒）','number',cfg.timeoutSeconds||240,'min="15" max="900"')}${field('insight-batch-messages','每批最多消息数','number',cfg.batchMessages||60,'min="10" max="160"')}${field('insight-batch-chars','每批正文字符上限','number',cfg.batchChars||11000,'min="4000" max="30000"')}${field('insight-max-tokens','API输出tokens上限','number',cfg.maxTokens||8192,'min="1024" max="32000"')}</div><label class="check-field"><input type="checkbox" name="clearKey">清除已保存的API Key</label></details><div class="form-footer"><span>使用所选模型服务分析聊天片段</span><div class="button-row"><button class="button" type="button" data-insight="test">测试连接</button><button class="button primary" type="submit">保存配置</button></div></div></form></details>`;}
function mountShell(){
  const cfg=S.status.settings.provider;
  root.innerHTML=`<div class="insight-toolbar">${S.status.settings.paused?'<span class="badge insight-paused">分析已暂停</span>':''}<div class="button-row">${button('control',S.status.settings.paused?'启用分析':'暂停分析')}<button class="button small" data-nav="persona">个人记忆</button><a class="button small" href="#tools" data-nav="tools">聊天导出</a></div></div>
    ${renderModelSettings(cfg)}
    <details class="panel" id="insight-import-panel"><summary>导入聊天</summary>${renderUpload()}<details class="insight-existing-files"><summary>项目内已有文件</summary><form id="insight-source"><div class="editor-grid"><div class="field wide"><label for="insight-source-select">聊天导出文件</label><select id="insight-source-select"><option value="">选择文件，或在下方填写项目内路径</option>${(S.sources?.files||[]).map(f=>`<option value="${esc(f.path)}">${esc(f.path)}</option>`).join('')}</select></div><div class="field wide"><label for="insight-source-path">文件路径（JSON / ZIP / manifest.json）</label><input id="insight-source-path" name="source" placeholder="从上方选择，或填写本项目聊天导出目录内的路径"></div><div class="field wide"><label for="insight-export-job">已完成的导出任务</label><select id="insight-export-job" name="exportJobId"><option value="">使用上面的文件路径</option>${(S.sources?.exportJobs||[]).map(j=>`<option value="${esc(j.id)}">${esc(j.channel+' · '+(j.contactName||j.format||'导出')+' · '+new Date(j.createdAt).toLocaleString('zh-CN'))}</option>`).join('')}</select></div></div><div class="button-row"><button class="button primary" type="submit">检查身份</button>${button('sources','刷新文件列表')}</div></form></details><div id="insight-preview"></div></details>
    <section class="panel"><div class="editor-grid"><div class="field wide"><label for="insight-dataset">选择分析对象</label><select id="insight-dataset"><option value="">请先导入一段双人聊天</option>${options(S.status.datasets.map(d=>[d.id,`${d.meta.platform.toUpperCase()} · ${d.meta.selfName} / ${d.meta.peerName} · ${d.count} 条`]),S.datasetId)}</select></div></div><form id="insight-scope" class="insight-scope"><details class="scope-options"><summary>日期与统计口径</summary><div class="editor-grid">${field('start','开始日期','date',S.scope.start||'')}${field('end','结束日期','date',S.scope.end||'')}${field('gapMinutes','会话间隔（分钟）','number',S.scope.gapMinutes||240,'min="5" max="10080"')}${field('turnSeconds','短句间隔（秒）','number',S.scope.turnSeconds||120,'min="1" max="600"')}${field('followupMinutes','追发间隔（分钟）','number',S.scope.followupMinutes||30,'min="1" max="10080"')}</div></details><div class="button-row"><button type="submit" class="button">更新基础统计</button>${button('analyze','生成AI报告')}</div></form></section>
    <div class="tabs insight-tabs" role="tablist">${tabs.map(([id,label])=>`<button role="tab" aria-selected="${S.tab===id}" class="tab ${S.tab===id?'active':''}" data-insight-tab="${id}">${label}</button>`).join('')}</div>
    <div id="insight-report-select"></div><section class="panel" id="insight-content"><div class="empty">请选择聊天记录</div></section><div id="insight-auto"></div><section class="panel" id="insight-jobs"></section><div id="insight-dialog-host"></div>`;
  providerVisibility();renderPreview();renderContent();renderJobs();renderAuto();
  bindUpload(root,{api,toast,esc,onSources:async()=>{S.sources=await api('/api/insights/sources');const select=root.querySelector('#insight-source-select');if(select)select.innerHTML='<option value="">选择文件</option>'+S.sources.files.map(f=>`<option value="${esc(f.path)}">${esc(f.path)}</option>`).join('');},onPreview:startPreview});
}
function providerVisibility(){const apiMode=root.querySelector('#insight-mode')?.value==='api';for(const id of ['insight-api-url','insight-api-model','insight-api-key','insight-saved-key'])root.querySelector('#'+id)?.closest('.field')?.classList.toggle('is-hidden',!apiMode);}
function renderPreview(){
  const target=root.querySelector('#insight-preview');if(!target)return;if(!S.preview){target.innerHTML='';return;}
  const p=S.preview,n=p.header;
  const participants=p.participants.map(x=>[x.id,(x.name||x.id)+' · '+x.count+' 条']);
  target.innerHTML=`<form id="insight-identities" class="insight-preview"><h3>确认双方身份</h3>
    ${n.importWarning?`<p class="notice warning">${esc(n.importWarning)}</p>`:''}
    <p class="caption">格式：${esc(n.format)}；原始记录 ${p.quality.rawRows} 条；未解析发送者 ${p.quality.unknownSenders} 条。</p>
    <div class="editor-grid">
    <div class="field"><label for="insight-self-id">我的发送者 ID</label><select id="insight-self-id" name="selfId" required>${options(participants,n.selfId)}</select></div>
    <div class="field"><label for="insight-peer-id">对方发送者 ID</label><select id="insight-peer-id" name="peerId" required>${options(participants,n.peerId)}</select></div>
    ${field('selfName','我的显示名称')}${field('peerName','对方显示名称')}
    <div class="field wide">
      <label for="insight-relation">与对方的关系（可选）</label>
      <select id="insight-relation" name="relation" aria-describedby="insight-relation-hint">
        <option value="">暂不分组或沿用已有关系</option>${options(Object.entries(S.status.relations),'')}
      </select>
      <small id="insight-relation-hint">关系会影响个人记忆提取和回复风格。首次分组会停用受影响的已启用资料和自动分享。已有分组请到“个人记忆”修改。</small>
    </div>
    </div><div class="button-row"><button class="button" type="submit">仅导入</button><button class="button primary" type="submit" data-import-and-analyze>导入并生成AI报告</button></div></form>`;
  const fields=target.querySelector('form').elements,drafts=new Map(),initialPeer=fields.peerId.value;
  let previous;
  function fillIdentity(){
    // Keep edits per sender pair so swapping IDs cannot move names or relationship
    // to another conversation. On re-import prefer saved names over file names.
    if(previous) drafts.set(previous,{self:fields.selfName.value,peer:fields.peerName.value,relation:fields.relation.value});
    const self=fields.selfId.value,peer=fields.peerId.value,key=JSON.stringify([self,peer]);
    const draft=drafts.get(key);
    const existing=S.status.datasets.find(({meta})=>meta.platform===n.platform && meta.selfId===self &&
      meta.peerId===peer && (meta.account||meta.selfId)===(n.account||self))?.meta;
    const peerName=peer===initialPeer?n.name:'';
    fields.selfName.value=draft?.self??existing?.selfName??'我的账号';
    fields.peerName.value=draft?.peer??existing?.peerName??(peerName||'对方账号');
    fields.relation.value=draft?.relation||'';
    previous=key;
  }
  fillIdentity();
  fields.selfId.addEventListener('change',fillIdentity);
  fields.peerId.addEventListener('change',fillIdentity);
}
function semanticNotice(){return S.report?`<div class="notice ${S.report.analysis.status==='completed'?'':'warning'}">语义分析：${esc(statuses[S.report.analysis.status]||S.report.analysis.status)}，${S.report.analysis.completedBatches}/${S.report.analysis.batches} 批；${S.report.semantic.unreviewed} 项待复核。${S.report.stale?'数据已有更新，此报告保留旧范围，请重新分析。':''}${S.report.analysis.textTruncated?' 部分超长消息仅分析前1400字，详见覆盖提示。':''}</div>`:'<div class="notice">尚未生成AI报告</div>';}
function compareTable(rows){const n=names();return `<div class="insight-table-wrap"><table class="insight-table"><thead><tr><th>观察维度</th><th>${esc(n.self)}</th><th>${esc(n.peer)}</th></tr></thead><tbody>${rows.map(([label,a,b,kind])=>`<tr><th>${esc(label)}</th><td>${kind?`<button class="button link" data-insight-filter="${kind}" data-actor="self">${a??'未分析'}</button>`:esc(a??'—')}</td><td>${kind?`<button class="button link" data-insight-filter="${kind}" data-actor="peer">${b??'未分析'}</button>`:esc(b??'—')}</td></tr>`).join('')}</tbody></table></div>`;}
function eventsPanel(filter,actor){
  if(!S.report)return semanticNotice();const events=S.report.events.filter(e=>(!filter||filter.includes(e.kind))&&(!actor||e.actor===actor));
  return `<div class="insight-event-list">${events.length?events.slice(0,200).map(e=>`<article class="insight-event ${['dismissed','merged'].includes(e.status)?'insight-muted':''}"><div class="panel-header"><strong>${esc(kinds[e.kind])} · ${esc(names()[e.actor])}</strong><span class="badge">${esc(({confirmed:'已复核',proposed:'模型识别 · 待复核',dismissed:'已排除',merged:'已合并'})[e.status]||e.status)}</span></div><h3>${esc(e.topic||'未命名事件')}</h3><p>${esc(e.reason)}</p><div class="action-row"><span class="caption">${esc(e.kind==='response'?(replyQualities[e.replyQuality]||'无法判断'):spont[e.spontaneity])} · ${e.messageIds.length} 条原文</span>${button('evidence','查看原文与校正',`data-event-id="${e.id}"`)}</div></article>`).join(''):'<div class="empty">没有匹配的事件</div>'}${events.length>200?'<p class="caption">当前展示前200项，可通过类型和方向缩小范围。</p>':''}</div>`;
}
function renderContent(){
  if(!root?.isConnected)return;const target=root.querySelector('#insight-content'),selector=root.querySelector('#insight-report-select');if(!target||!selector)return;
  if(!S.overview){target.innerHTML='<div class="empty">请选择聊天记录</div>';selector.innerHTML='';return;}
  const s=S.report?.statistics||S.overview.statistics,c=S.report?.semantic,n=names(),quality=S.report?.quality||S.overview.quality||S.overview.dataset.meta.quality;
  selector.innerHTML=`<div class="insight-report-toolbar"><div class="field"><label for="insight-analysis">语义报告版本</label><select id="insight-analysis"><option value="">只看基础统计</option>${options(S.overview.analyses.map(a=>[a.id,`${new Date(a.createdAt).toLocaleString('zh-CN')} · ${statuses[a.status]||a.status} · 数据v${a.version}`]),S.selectedAnalysis)}</select></div>${S.report?`<div class="button-row"><a class="button small" href="/api/insights/reports/${S.report.analysis.id}/download?format=md">下载 Markdown</a><a class="button small" href="/api/insights/reports/${S.report.analysis.id}/download?format=html">下载 HTML</a><a class="button small" href="/api/insights/reports/${S.report.analysis.id}/download?format=json">下载结构化数据</a></div>`:''}<a class="button small" href="/api/insights/datasets/${S.datasetId}/chatlab?${new URLSearchParams(S.scope)}">导出 ChatLab JSON</a></div>`;
  let body='';
  if(S.tab==='overview'){
    body=`<div class="panel-header"><h2>互动总览</h2><span class="caption">${esc(n.self)} / ${esc(n.peer)}</span></div>${semanticNotice()}${compareTable([['消息条数',s.self.messages,s.peer.messages],['文本字符',s.self.characters,s.peer.characters],['发言次数',s.self.turns,s.peer.turns],['主动开场次数',s.self.opens,s.peer.opens],['活跃天数',s.self.activeDays,s.peer.activeDays],['图片消息',s.self.types.image||0,s.peer.types.image||0],['语音（已转写）',(s.self.types.audio||0)+'（'+s.self.voiceTranscripts+'）',(s.peer.types.audio||0)+'（'+s.peer.voiceTranscripts+'）'],['表情／贴纸消息',s.self.types.emoji||0,s.peer.types.emoji||0],['新话题事件',c?.self.new_topic,c?.peer.new_topic,'new_topic'],['自发生活分享',c?.self.spontaneousShares,c?.peer.spontaneousShares,'life_share'],['关注与回访',c?.self.care,c?.peer.care,'care'],['回应承接事件',c?.self.response,c?.peer.response,'response']])}<h3>按月消息量</h3>${chart(s.monthly.slice(-12))}`;
  }else if(S.tab==='initiative'){
    body=`<h2>主动联系与话题</h2>${renderTopicFrequency(S.report?.behavior||S.overview.behavior,S.report,{compareTable,chart})}${compareTable([['主动开场',s.self.opens,s.peer.opens],['新话题',c?.self.new_topic,c?.peer.new_topic,'new_topic']])}<h3>不同静默间隔下的开场次数</h3>${chart(s.gapSensitivity.map(x=>({...x,label:x.minutes+' 分钟'})))}<details><summary>查看开场依据</summary>${s.openerEvents.slice(0,100).map(e=>`<p>${esc(new Date(e.ts).toLocaleString('zh-CN'))} · ${esc(n[e.actor])} · 静默 ${e.gapMinutes} 分钟 · <code>${esc(e.id)}</code></p>`).join('')||'<p>没有满足当前间隔的开场。</p>'}</details><h3>具体新话题</h3>${eventsPanel(['new_topic'])}`;
  }else if(S.tab==='sharing'){
    body=`<h2>生活分享与关心</h2>${semanticNotice()}${compareTable([['自发分享',c?.self.spontaneousShares,c?.peer.spontaneousShares],['被问后分享',c?.self.promptedShares,c?.peer.promptedShares],['混合分享',c?.self.mixedShares,c?.peer.mixedShares],['无法判断是否自发',c?.self.uncertainShares,c?.peer.uncertainShares],['关注与回访',c?.self.care,c?.peer.care,'care']])}${eventsPanel(['life_share','care'])}`;
  }else if(S.tab==='style'){
    body=renderStyle(S.report?.behavior||S.overview.behavior,S.report,n,{esc,compareTable});
  }else if(S.tab==='report'){
    body=renderNarrative(S.report,n,{esc})+renderFindings(S.report,n,{esc});
  }else if(S.tab==='response'){
    const fraction=a=>c?`${c[a].sharesWithResponse} / ${c[a].responseEligible}`:null;
    body=`<h2>回应与支持</h2>${semanticNotice()}${renderRhythm(S.report?.behavior||S.overview.behavior,S.report,n,{esc,compareTable,chart})}${compareTable([['分享获回应（次数／样本）',fraction('self'),fraction('peer')],['待观察的分享',c?.self.responseCensored,c?.peer.responseCensored],['支持与帮助',c?.self.support,c?.peer.support,'support'],['换人间隔中位数（秒）',s.self.replyMedianSeconds,s.peer.replyMedianSeconds],['换人间隔样本数',s.self.replySamples,s.peer.replySamples]])}${eventsPanel(['response','support','repair'])}`;
  }else if(S.tab==='timeline'){
    body=`<h2>互动时间线</h2><h3>月度联系频率</h3>${chart(s.monthly)}${S.report?`<h3>月度生活分享事件</h3>${chart(c.monthly.map(x=>({month:x.month,self:x.self.life_share||0,peer:x.peer.life_share||0})))}<h3>邀约、回访与支持</h3>${eventsPanel(['invitation','care','support','repair'])}`:semanticNotice()}`;
  }else{
    body=`<h2>证据与校正</h2><div class="insight-filter-row"><label>事件类型 <select id="insight-kind-filter"><option value="">全部</option>${options(Object.entries(kinds),S.eventFilter||'')}</select></label><label>发送方 <select id="insight-actor-filter">${options([['','双方'],['self',n.self],['peer',n.peer]],S.actorFilter||'')}</select></label>${S.report?button('manual','补录事件'):''}${button('messages','检索原文')}</div>${eventsPanel(S.eventFilter?[S.eventFilter]:null,S.actorFilter)}`;
  }
  target.innerHTML=body+`<details class="insight-quality"><summary>数据覆盖与统计口径</summary><p>${esc(quality.coverage)}</p><p>所选范围 ${quality.selectedRows??quality.rawRows} 条；未知发送者 ${s.unknownSenders} 条；缺少稳定 ID ${quality.missingStableIds} 条；未转写语音 ${quality.untranscribedAudio} 条；图片内容未分析 ${quality.unexaminedImages} 条；其他未解析 ${quality.otherUnparsed||0} 条。</p>${Object.values(s.definitions).map(x=>`<p>${esc(x)}</p>`).join('')}${Object.values((S.report?.behavior||S.overview.behavior)?.definitions||{}).map(x=>`<p>${esc(x)}</p>`).join('')}${c?.responseDefinition?`<p>${esc(c.responseDefinition)}</p>`:''}${S.report?.responseQuality?`<p>${esc(S.report.responseQuality.definition)}</p>`:''}<p>时区：Asia/Shanghai（UTC+8）。来源与 SHA-256 保存在本机分析库中。</p></details>${S.report?`<form id="insight-question" class="insight-question"><label for="insight-question-text">就这份报告追问</label><textarea id="insight-question-text" name="question" maxlength="1500" required placeholder="例如：最近谁更常主动联系？对方有没有跟进我之前分享的事情？"></textarea><button class="button" type="submit">结合统计与证据回答</button></form><div id="insight-answer"></div>`:''}`;
  renderAnswer();
}
function renderAnswer(){const el=root.querySelector('#insight-answer');if(el&&S.question)el.innerHTML=`<article class="insight-answer"><h3>报告追问</h3><p class="preserve-lines">${esc(S.question.answer)}</p>${(S.question.citations||[]).map(m=>`<blockquote><small>${esc(m.id)} · ${esc(names()[m.actor])}</small><p>${esc(m.text||'['+m.type+']')}</p></blockquote>`).join('')}</article>`;}
function renderAuto(){const el=root.querySelector('#insight-auto');if(!el)return;if(!S.overview){el.innerHTML='';return;}const rule=S.status.settings.rules.find(r=>r.datasetId===S.datasetId);el.innerHTML=`<details class="panel"><summary>自动分析</summary><form id="insight-auto-form"><label class="check-field"><input type="checkbox" name="enabled" ${rule?.enabled?'checked':''}> 导出完成后自动更新</label><label class="check-field"><input type="checkbox" name="semantic" ${rule?.semantic?'checked':''}> 同时生成AI报告</label><p class="caption">仅限同账号、同会话的新导出。</p><button type="submit" class="button small">保存此联系人规则</button></form>${(S.status.settings.receipts||[]).filter(r=>r.datasetId===S.datasetId).slice(-3).map(r=>`<p class="caption">自动任务：${esc(statuses[r.status]||r.status)} ${esc(r.error||'')}</p>`).join('')}</details>`;}
function renderJobs(){const el=root?.querySelector('#insight-jobs');if(!el)return;el.innerHTML=`<div class="panel-header"><h3>本机分析任务</h3>${button('refresh','刷新')}</div>${S.status.jobs.length?S.status.jobs.slice(0,10).map(j=>`<article class="export-job"><div class="panel-header"><strong>${esc(({behavior:'本机行为建模',persona:'提取个人记忆',preview:'检查导出',import:'导入记录',analyze:'AI综合分析',report:'更新文字报告',question:'报告追问',test:'AI 连接测试'})[j.action])}</strong><span class="badge">${esc(statuses[j.status]||j.status)}</span></div><p>${esc(j.message)}</p>${!terminal(j.status)?`<progress max="100" value="${j.progress||0}" aria-label="分析进度"></progress>`:''}<div class="button-row">${!terminal(j.status)?button('cancel','取消',`data-job-id="${j.id}"`):['failed','cancelled','interrupted'].includes(j.status)?button('retry','重试',`data-job-id="${j.id}"`):''}${(j.result?.analysisId||j.analysisId)?button('open-report','查看报告',`data-report-id="${j.result?.analysisId||j.analysisId}"`):''}</div></article>`).join(''):'<div class="empty">尚无分析任务。</div>'}`;}
async function loadDataset(id,{keepAnalysis=false,scope}={}){
  S.datasetId=id;S.scope=scope||pickedScope();if(scope){const form=root.querySelector('#insight-scope');for(const key of ['start','end','gapMinutes','turnSeconds','followupMinutes'])if(form?.elements[key])form.elements[key].value=scope[key]||'';}if(!id){S.overview=null;S.report=null;renderContent();renderAuto();return;}
  S.overview=await api(`/api/insights/datasets/${id}?${new URLSearchParams(S.scope)}`);
  if(!keepAnalysis||!S.overview.analyses.some(a=>a.id===S.selectedAnalysis&&sameScope(a.scope,S.scope)))S.selectedAnalysis=S.overview.analyses.find(a=>a.status==='completed'&&a.version===S.overview.dataset.version&&sameScope(a.scope,S.scope))?.id||'';
  if(S.selectedAnalysis)S.report=await api('/api/insights/reports/'+S.selectedAnalysis);else S.report=null;S.question=null;renderContent();renderAuto();
}
async function refresh(){
  if(!root?.isConnected||S.polling)return;S.polling=true;
  try{
    const before=S.status?.jobs||[],next=await api('/api/insights/status');S.status=next;
    for(const job of next.jobs){const previous=before.find(j=>j.id===job.id);
      if(job.action==='import' && terminal(job.status) && job.status!=='completed' && S.manualImports.delete(job.id))toast(job.message,true);
      if(job.status!=='completed'||previous?.status==='completed')continue;
      if(job.action==='preview'&&job.id===S.previewJob){S.preview=job.result;S.importSource=job.result.exportJobId?{exportJobId:job.result.exportJobId}:{source:job.result.source};renderPreview();root.querySelector('#insight-preview')?.scrollIntoView({block:'nearest'});}
      if(job.action==='import'){
        const mine=S.manualImports.has(job.id);S.manualImports.delete(job.id);
        if(mine||!S.datasetId){S.datasetId=job.result.datasetId;mountShell();await loadDataset(S.datasetId);}
        else if(S.datasetId===job.result.datasetId)await loadDataset(S.datasetId);
        toast('已导入，原始导出保留');
      }
      if(job.action==='analyze'||job.action==='report'){const result=await api('/api/insights/reports/'+job.result.analysisId);if(result.dataset.id===S.datasetId&&sameScope(result.analysis.scope,S.scope)){S.selectedAnalysis=job.result.analysisId;await loadDataset(S.datasetId,{keepAnalysis:true});}if(job.action==='analyze'){S.tab='report';selectTab();renderContent();}toast('AI报告已完成');}
      if(job.action==='question'&&S.report?.analysis.id===job.result.analysisId){S.question=job.result;renderAnswer();}
      if(job.action==='test')toast(S.status.demo?'离线演示连接成功，未调用真实模型':'模型连接与 JSON 输出检查通过');
    }
    const select=root.querySelector('#insight-dataset');if(select&&document.activeElement!==select){select.innerHTML='<option value="">请先导入一段双人聊天</option>'+options(S.status.datasets.map(d=>[d.id,`${d.meta.platform.toUpperCase()} · ${d.meta.selfName} / ${d.meta.peerName} · ${d.count} 条`]),S.datasetId);}
    renderJobs();
  }catch(error){const el=root.querySelector('#insight-jobs');if(el)el.innerHTML=`<div class="notice warning">${esc(error.message)}</div>`;}
  finally{S.polling=false;}
}
function selectTab(){root.querySelectorAll('[data-insight-tab]').forEach(b=>{b.classList.toggle('active',b.dataset.insightTab===S.tab);b.setAttribute('aria-selected',String(b.dataset.insightTab===S.tab));});}
async function startPreview(source){S.importSource=source;S.preview=null;renderPreview();const job=await api('/api/insights/jobs',{method:'POST',body:{action:'preview',...source}});S.previewJob=job.id;await refresh();}
function sourceBody(){return Object.fromEntries(new FormData(root.querySelector('#insight-source')));}
async function submit(form,submittedBy){
  const submitters=[...form.querySelectorAll('[type=submit]')];for(const button of submitters)button.disabled=true;
  try{
    const formData=new FormData(form),data=Object.fromEntries(formData);
    if(form.id==='insight-source')await startPreview(sourceBody());
    if(form.id==='insight-identities'){const job=await api('/api/insights/jobs',{method:'POST',body:{action:'import',...S.importSource,...data,analyzeAfterImport:submittedBy?.hasAttribute('data-import-and-analyze')}});S.manualImports.add(job.id);}
    if(form.id==='insight-provider'){
      const settings=await api('/api/insights/settings');S.status.settings=await api('/api/insights/settings',{method:'PUT',body:{revision:settings.revision,clearApiKey:data.clearKey==='on',provider:{mode:data.mode,baseUrl:data['insight-api-url'],model:data['insight-api-model'],apiKey:data['insight-api-key'],timeoutSeconds:Number(data['insight-timeout']),batchMessages:Number(data['insight-batch-messages']),batchChars:Number(data['insight-batch-chars']),maxTokens:Number(data['insight-max-tokens']),cacheTag:data['insight-cache-tag']}}});form.querySelector('#insight-api-key').value='';form.querySelector('#insight-saved-key code').textContent=S.status.settings.provider.apiKeyMasked||'未设置';form.querySelector('#insight-api-key').placeholder=S.status.settings.provider.hasApiKey?'留空保留原值':'填写新API Key';toast('分析连接已保存，凭据仅保留在本机');
    }
    if(form.id==='insight-scope')await loadDataset(S.datasetId);
    if(form.id==='insight-auto-form'){const settings=await api('/api/insights/settings');S.status.settings=await api('/api/insights/settings',{method:'PUT',body:{revision:settings.revision,rule:{datasetId:S.datasetId,enabled:data.enabled==='on',semantic:data.semantic==='on'}}});renderAuto();toast('自动分析规则已保存');}
    if(form.id==='insight-question')await api('/api/insights/jobs',{method:'POST',body:{action:'question',analysisId:S.report.analysis.id,question:data.question}});
    if(form.id==='insight-review-form'){
      const event=S.editEvent,body={...data,messageIds:data.messageIds.split(/[,\s]+/).filter(Boolean),relatedIds:data.relatedIds.split(/[,\s]+/).filter(Boolean),answeredIds:(data.answeredIds||'').split(/[,\s]+/).filter(Boolean),replyQuality:data.replyQuality,responsePatterns:formData.getAll('responsePattern'),revision:event?.revision};
      await api('/api/insights/reports/'+S.report.analysis.id+'/events'+(event?'/'+event.id:''),{method:event?'PUT':'POST',body});closeDialog();S.report=await api('/api/insights/reports/'+S.report.analysis.id);renderContent();toast('事件已保存，统计已重新汇总');
    }
    await refresh();
  }catch(error){toast(error.message,true);}finally{for(const button of submitters)if(button.isConnected)button.disabled=false;}
}
function closeDialog(){root.querySelector('dialog')?.close();root.querySelector('#insight-dialog-host').innerHTML='';S.editEvent=null;}
async function openEvidence(id){const v=await api(`/api/insights/reports/${S.report.analysis.id}/events/${id}`);showEditor(v.event,v.messages);}
function showEditor(event,messages=[]){
  S.editEvent=event;const host=root.querySelector('#insight-dialog-host'),e=event||{kind:'life_share',actor:'self',spontaneity:'uncertain',messageIds:[],relatedIds:[],topic:'',reason:'',status:'confirmed'};
  host.innerHTML=`<dialog class="insight-dialog" aria-label="事件原文与校正"><div class="panel-header"><h2>${event?'原文与事件校正':'人工补录事件'}</h2>${button('close-dialog','关闭')}</div><div class="insight-bubbles">${messages.map(m=>`<article class="insight-bubble ${m.actor==='self'?'self':''}"><small>${esc(names()[m.actor]||'未知发送者')} · ${esc(new Date(m.ts).toLocaleString('zh-CN'))}</small><p class="preserve-lines">${esc(m.text||'['+m.type+']')}</p><details class="insight-source"><summary>消息来源</summary><code>${esc(m.id)}</code><small>${esc(m.origin)} · ${esc(m.source.file)} : ${m.source.row}</small></details></article>`).join('')}</div><form id="insight-review-form"><div class="editor-grid"><div class="field"><label for="review-kind">事件类型</label><select id="review-kind" name="kind">${options(Object.entries(kinds),e.kind)}</select></div><div class="field"><label for="review-actor">发送方</label><select id="review-actor" name="actor">${options(Object.entries(names()),e.actor)}</select></div><div class="field"><label for="review-spont">分享类别</label><select id="review-spont" name="spontaneity">${options(Object.entries(spont),e.spontaneity)}</select></div><div class="field"><label for="review-status">复核状态</label><select id="review-status" name="status">${options([['confirmed','确认并计入'],['dismissed','排除，不计入']],e.status==='dismissed'?'dismissed':'confirmed')}</select></div>${field('topic','话题标题','text',e.topic)}<div class="wide insight-response-fields ${e.kind==='response'?'':'is-hidden'}"><div class="field"><label for="review-quality">回应投入</label><select id="review-quality" name="replyQuality">${options(Object.entries(replyQualities),e.replyQuality||'unclear')}</select></div><div class="insight-patterns">${Object.entries(responsePatternNames).map(([v,label])=>`<label class="check-field"><input type="checkbox" name="responsePattern" value="${v}" ${(e.responsePatterns||[]).includes(v)?'checked':''}>${label}</label>`).join('')}</div><div class="field"><label for="review-answered">已明确回答的问题ID</label><textarea id="review-answered" name="answeredIds">${esc((e.answeredIds||[]).join('\n'))}</textarea></div></div><div class="field wide"><label for="review-reason">判定理由</label><textarea id="review-reason" name="reason">${esc(e.reason)}</textarea></div><div class="field wide"><label for="review-message-ids">本方原文 ID（逗号或换行分隔）</label><textarea id="review-message-ids" name="messageIds" required>${esc(e.messageIds.join('\n'))}</textarea></div><div class="field wide"><label for="review-related-ids">关联对方原文 ID</label><textarea id="review-related-ids" name="relatedIds">${esc(e.relatedIds.join('\n'))}</textarea></div></div><div class="form-footer"><button class="button primary" type="submit">保存并重算</button></div></form>${event?`<details><summary>合并重复事件</summary><select id="insight-merge-target"><option value="">选择合并目标</option>${options(S.report.events.filter(x=>x.id!==e.id&&x.kind===e.kind&&x.actor===e.actor&&!['dismissed','merged'].includes(x.status)).map(x=>[x.id,x.topic+' · '+x.id.slice(0,8)]))}</select>${button('merge','合并并重算')}</details>`:''}</dialog>`;
  const dialog=host.querySelector('dialog');dialog.showModal();dialog.addEventListener('cancel',()=>closeDialog(),{once:true});
}
async function showCitations(ids){
  const result=await api(`/api/insights/reports/${S.report.analysis.id}/citations?${new URLSearchParams({ids:JSON.stringify(ids)})}`),host=root.querySelector('#insight-dialog-host');
  host.innerHTML=`<dialog class="insight-dialog" aria-label="报告原文证据"><div class="panel-header"><h2>报告原文</h2>${button('close-dialog','关闭')}</div>${result.messages.map(m=>`<article class="insight-bubble ${m.actor==='self'?'self':''}"><small>${esc(names()[m.actor]||'未知')} · ${esc(new Date(m.ts).toLocaleString('zh-CN'))}</small><p class="preserve-lines">${esc(m.text||'['+m.type+']')}</p><details class="insight-source"><summary>消息来源</summary><code>${esc(m.id)}</code></details></article>`).join('')}</dialog>`;host.querySelector('dialog').showModal();
}
async function showMessages(query=''){
  const value=await api(`/api/insights/datasets/${S.datasetId}/messages?${new URLSearchParams({...S.scope,q:query})}`),host=root.querySelector('#insight-dialog-host');
  host.innerHTML=`<dialog class="insight-dialog" aria-label="检索聊天原文"><div class="panel-header"><h2>原文检索</h2>${button('close-dialog','关闭')}</div><form id="insight-search-form">${field('search','内容关键词或消息 ID','text',query)}<button class="button small" type="submit">检索</button></form><p class="caption">找到 ${value.total} 条，显示前80条。补录事件时可复制原文 ID。</p>${value.messages.map(m=>`<article class="insight-bubble"><small>${esc(names()[m.actor]||'未知')} · ${esc(new Date(m.ts).toLocaleString('zh-CN'))}</small><p>${esc(m.text||'['+m.type+']')}</p><code>${esc(m.id)}</code></article>`).join('')}</dialog>`;host.querySelector('dialog').showModal();
}
async function click(target){
  if(target.dataset.insightTab){S.tab=target.dataset.insightTab;root.querySelectorAll('[data-insight-tab]').forEach(b=>{b.classList.toggle('active',b.dataset.insightTab===S.tab);b.setAttribute('aria-selected',String(b.dataset.insightTab===S.tab));});renderContent();return;}
  if(target.dataset.insightFilter){S.tab='evidence';S.eventFilter=target.dataset.insightFilter;S.actorFilter=target.dataset.actor;root.querySelectorAll('[data-insight-tab]').forEach(b=>{b.classList.toggle('active',b.dataset.insightTab===S.tab);b.setAttribute('aria-selected',String(b.dataset.insightTab===S.tab));});renderContent();return;}
  const action=target.dataset.insight;target.disabled=true;
  try{
    if(action==='sources'){S.sources=await api('/api/insights/sources');mountShell();}
    if(action==='refresh')await refresh();
    if(action==='control'){S.scope=pickedScope();S.status.settings=await api('/api/insights/control',{method:'POST',body:{enabled:S.status.settings.paused}});mountShell();toast(S.status.settings.paused?'已暂停分析与自动任务，已有报告保留':'分析已启用');}
    if(action==='test')await api('/api/insights/jobs',{method:'POST',body:{action:'test'}});
    if(action==='regenerate-report'){if(!S.report)throw new Error('请先选择报告。');await api('/api/insights/jobs',{method:'POST',body:{action:'report',analysisId:S.report.analysis.id}});toast('文字报告已排队');}
    if(action==='claim-source')await showCitations(JSON.parse(target.dataset.citationIds));
    if(action==='analyze'){if(!S.datasetId)throw new Error('请先导入并选择双人聊天。');S.scope=pickedScope();await api('/api/insights/jobs',{method:'POST',body:{action:'analyze',datasetId:S.datasetId,scope:S.scope}});toast('AI分析已排队');}
    if(action==='cancel'||action==='retry')await api(`/api/insights/jobs/${target.dataset.jobId}/${action}`,{method:'POST',body:{}});
    if(action==='open-report'){S.selectedAnalysis=target.dataset.reportId;S.report=await api('/api/insights/reports/'+S.selectedAnalysis);S.datasetId=S.report.dataset.id;S.tab='report';selectTab();await loadDataset(S.datasetId,{keepAnalysis:true,scope:S.report.analysis.scope});root.querySelector('#insight-dataset').value=S.datasetId;}
    if(action==='evidence')await openEvidence(target.dataset.eventId);
    if(action==='close-dialog')closeDialog();
    if(action==='manual')showEditor(null);
    if(action==='messages')await showMessages();
    if(action==='merge'){const into=root.querySelector('#insight-merge-target').value;if(!into)throw new Error('请选择一个合并目标。');await api(`/api/insights/reports/${S.report.analysis.id}/events/${S.editEvent.id}`,{method:'PUT',body:{revision:S.editEvent.revision,mergeInto:into}});closeDialog();S.report=await api('/api/insights/reports/'+S.report.analysis.id);renderContent();}
    await refresh();
  }catch(error){toast(error.message,true);}finally{if(target.isConnected)target.disabled=false;}
}
export async function mountInsights(element,deps){
  if(timer)clearInterval(timer);root=element;({api,toast,esc}=deps);root.innerHTML='<div class="loading-panel"><span class="spinner"></span>读取本机分析库</div>';
  try{
    const [status,sources]=await Promise.all([api('/api/insights/status'),api('/api/insights/sources')]);
    if(root!==element||!element.isConnected)return;
    S.status=status;S.sources=sources;if(!S.status.datasets.some(d=>d.id===S.datasetId))S.datasetId=S.status.datasets[0]?.id||'';S.overview=null;S.report=null;mountShell();if(S.datasetId)await loadDataset(S.datasetId);}
  catch(error){if(root!==element||!element.isConnected)return;root.innerHTML=`<section class="panel"><div class="notice error">${esc(error.message)}</div><button class="button" data-action="reload-page">重试</button></section>`;return;}
  if(root!==element||!element.isConnected)return;
  root.addEventListener('click',event=>{const target=event.target.closest('[data-insight],[data-insight-tab],[data-insight-filter]');if(target)void click(target);});
  root.addEventListener('submit',event=>{event.preventDefault();event.stopPropagation();if(event.target.id==='insight-search-form')void showMessages(event.target.querySelector('[name=search]').value).catch(e=>toast(e.message,true));else void submit(event.target,event.submitter);});
  root.addEventListener('change',event=>{const el=event.target;
    if(el.id==='insight-source-select'){root.querySelector('#insight-source-path').value=el.value;root.querySelector('#insight-export-job').value='';}
    if(el.id==='insight-mode')providerVisibility();
    if(el.id==='review-kind')root.querySelector('.insight-response-fields')?.classList.toggle('is-hidden',el.value!=='response');
    if(el.id==='insight-dataset')void loadDataset(el.value).catch(e=>toast(e.message,true));
    if(el.id==='insight-analysis'){S.selectedAnalysis=el.value;if(el.value)void api('/api/insights/reports/'+el.value).then(v=>loadDataset(v.dataset.id,{keepAnalysis:true,scope:v.analysis.scope})).catch(e=>toast(e.message,true));else{S.report=null;renderContent();}}
    if(el.id==='insight-kind-filter'){S.eventFilter=el.value;renderContent();}
    if(el.id==='insight-actor-filter'){S.actorFilter=el.value;renderContent();}
  });
  timer=setInterval(()=>{if(!document.hidden&&root?.isConnected)void refresh();},1800);
}
