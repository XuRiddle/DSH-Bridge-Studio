import { mountLearning } from './learning-ui.js';
import { mountSharing } from './sharing-ui.js';
const kinds = {example:'原话示例',style:'表达习惯', phrase:'口头禅', topic:'常聊话题', memory:'长期记忆'};
const glyphs = {example:'ScrollText',style:'MessageSquareText',phrase:'MessagesSquare',topic:'Layers',memory:'ScrollText'};
const states = {pending:'待审核',approved:'已确认',dismissed:'已排除'};
const jobLabels = {running:'提取中',queued:'排队中',cancelling:'取消中',failed:'提取失败',cancelled:'已取消',interrupted:'已中断',completed:'已完成'};
const active = job => ['queued','running','cancelling'].includes(job?.status);
const date = time => new Date(time).toLocaleDateString('zh-CN');
const line = time => new Date(time).toLocaleString('zh-CN',{hour12:false});

export async function mountPersona(root,{api,esc,toast,ask,icon,datasetId,setDirty}) {
  const endpoint='/api/insights/persona';
  let id=datasetId, meta, data, tab='library', kind='', status='', keyword='', offset=0;
  let dirty=false,busy=false,sequence=0,timer,job;
  const $ = selector=>root.querySelector(selector);
  const btn=(action,label,cls='',attrs='')=>`<button type="button" class="button small ${cls}" data-personal="${action}" ${attrs}>${label}</button>`;
  const opts=(dict,value)=>Object.entries(dict).map(([k,v])=>`<option value="${k}" ${k===value?'selected':''}>${esc(v)}</option>`).join('');
  const route=()=>endpoint+'/'+id;
  const setDraft=value=>{dirty=value;if(root.isConnected)setDirty(value);};
  const leave=async()=>!dirty||await ask('放弃未保存的编辑？','离开后会丢失本次编辑。','放弃修改',true);
  const controller=()=>api(endpoint+'?dataset='+encodeURIComponent(id));
  function errorBox(err) {
    root.innerHTML=`<section class="panel"><p class="notice error">${esc(err.message)}</p>${btn('refresh','重新读取')}</section>`;
  }
  function jobPanel() {
    if (!job) return '';
    const continuing=active(job);
    return `<div class="memory-job ${job.status==='failed'?'failed':''}" role="status">
      <div><strong>${(job.action==='behavior'?'本机学习 · ':'')+esc(jobLabels[job.status]||'任务')}</strong> ${esc(job.message)}
      ${continuing?`<progress max="100" value="${Number(job.progress)||0}" aria-label="提取进度"></progress>`:''}</div>
      ${continuing?btn('cancel','取消任务','',job.status==='cancelling'?'disabled':''):btn('hide-job','收起','link')}</div>`;
  }
  function watch() {
    clearTimeout(timer);
    if (!active(job) || !root.isConnected) return;
    const target=id;
    timer=setTimeout(async()=>{
      if (!root.isConnected || target!==id) return;
      try {
        const next=await controller();
        if (!root.isConnected || target!==id) return;
        job=next.job;
        if (!active(job) && !dirty && !busy && !$('dialog[open]')) return await reload();
        const slot=$('#persona-job');
        if (slot) slot.innerHTML=jobPanel();
        if (!active(job)) toast('后台任务已结束，请刷新资料后继续。');
        else watch();
      } catch(error) {
        if (root.isConnected) toast(error.message,true);
      }
    },2000);
  }

  async function reload() {
    const token=++sequence;
    clearTimeout(timer);
    try {
      meta=await controller();
      if (!root.isConnected || token!==sequence) return;
      if (!meta.datasets.length) {
        root.innerHTML=`<section class="panel memory-empty">${icon('MessagesSquare')}<h2>先导入一段双人聊天</h2>
          <p>在双方互动分析中选择导出文件，核对双方身份后点击“仅导入”。无需先生成 AI 报告。</p>
          <button class="button primary" data-nav="insights" data-section="import">导入聊天</button></section>`;return;
      }
      if (!meta.datasets.some(d=>d.id===id)) {
        id=meta.datasets[0].id;
        meta=await controller();
      }
      job=meta.job;
      const next=await api(route()+'/view',{method:'POST',body:{kind,state:status,q:keyword,offset}});
      if (!root.isConnected || token!==sequence) return;
      data=next;
      if (offset && !data.items.length) { offset=0; return await reload(); }
      render();watch();
    } catch(error) { if (token===sequence && root.isConnected) errorBox(error); }
  }

  function render() {
    const d=meta.datasets.find(row=>row.id===id), c=data.counts;
    const select=meta.datasets.map(row=>`<option value="${row.id}" ${row.id===id?'selected':''}>${esc(String(row.platform).toUpperCase())} · ${esc(row.self)} / ${esc(row.peer)}</option>`).join('');
    root.innerHTML=`<div class="panel memory-head">
      <div class="memory-person">
        <div class="field"><label for="memory-contact">当前联系人</label><select id="memory-contact">${select}</select></div>
        <div class="memory-volume"><span>已导入 ${d.count.toLocaleString()} 条消息</span><span>已提取 ${data.seen.toLocaleString()} 条文字</span></div>
        <span class="badge ${data.live?'running':''}">${data.live?(data.live.changed?'已启用 · 有更新':'已启用'):'未启用'}</span>
        <div class="button-row">${btn('refresh',icon('RefreshCw'),'','aria-label="刷新记忆库" title="刷新记忆库"')}
          ${btn('extract',icon('Zap')+(meta.demo?'模拟提取':'DSH 提取'),'primary',active(job)||meta.paused?'disabled':'')}</div>
      </div>
      <div class="memory-stats" role="group" aria-label="按类型筛选">
        ${Object.entries(kinds).map(([k,name])=>`<button data-personal="kind" data-key="${k}" aria-pressed="${tab==='library'&&kind===k}">
          <span class="memory-icon ${k}">${icon(glyphs[k])}</span><span>${name}</span><strong>${c[k]}</strong></button>`).join('')}
      </div>
    </div>
    ${meta.paused?'<p class="notice warning">分析模块已暂停。请在“双方互动分析”中启用分析后再提取。</p>':''}
    <div id="persona-job">${jobPanel()}</div>
    <div class="memory-tabs">
      <div class="tabs" role="tablist" aria-label="个人记忆功能">
        <button class="tab ${tab==='library'?'active':''}" role="tab" data-personal="library" aria-selected="${tab==='library'}">记忆库 <b>${c.pending} 待审核</b></button>
        <button class="tab ${tab==='behavior'?'active':''}" role="tab" data-personal="behavior" aria-selected="${tab==='behavior'}">行为模型</button>
        <button class="tab ${tab==='links'?'active':''}" role="tab" data-personal="links" aria-selected="${tab==='links'}">跨平台记忆</button>
        <button class="tab ${tab==='prompt'?'active':''}" role="tab" data-personal="prompt" aria-selected="${tab==='prompt'}">Personal Prompt</button>
        <button class="tab ${tab==='publish'?'active':''}" role="tab" data-personal="publish" aria-selected="${tab==='publish'}">预览与启用</button>
        <button class="tab ${tab==='share'?'active':''}" role="tab" data-personal="share" aria-selected="${tab==='share'}">主动分享</button>
      </div>
    </div>
    ${['links','behavior'].includes(tab)?'<div id="learning-root"></div>':tab==='library'?library():tab==='prompt'?editor():tab==='share'?'<div id="share-workbench"></div>':publication()}
    <dialog class="memory-dialog" aria-labelledby="memory-dialog-title"></dialog>`;
    if(['links','behavior'].includes(tab))void mountLearning($('#learning-root'),{id,meta,profile:data,api,esc,ask,icon,toast,reload,tab,job});
    if(tab==='share') void mountSharing($('#share-workbench'),{api,esc,toast,ask,icon,route:route(),data,peer:d.peer,demo:meta.demo,setDraft:value=>{if($('#share-workbench')?.isConnected&&id===d.id)setDraft(value);}});
  }

  function library() {
    const items=data.items.map(row=>{
      const attrs=`data-id="${row.id}"`;
      return `<article class="memory-item">
        <label><input type="checkbox" data-entry="${row.id}" aria-label="选择${esc(row.text)}"></label>
        <div><div class="memory-tags"><span class="memory-label ${row.kind}">${kinds[row.kind]}</span>
        <span class="badge ${row.state==='approved'?'running':row.state==='pending'?'needs-config':''}">${states[row.state]}</span>
        ${row.hits?btn('evidence',`${row.hits} 条证据`,'link',attrs):'<small>手动添加</small>'}
        <small>${row.lastSeen?date(row.lastSeen):date(row.updated)}</small></div>
        <p>${esc(row.text)}</p>
        ${row.kind==='topic' && row.hits ? `<small class="caption">引用覆盖 ${row.days} 天 · 我 ${row.selfHits} 条 · 对方 ${row.hits-row.selfHits} 条</small>` : ''}</div>
        <div class="action-row">
          ${row.state!=='approved'?btn('approve','确认','',attrs):''}
          ${btn('edit','编辑','link',attrs)}
          ${row.state==='dismissed'?btn('restore','恢复待审','link',attrs):btn('dismiss','排除','link',attrs)}
        </div></article>`;
    }).join('');
    const filtered=!!(kind||status||keyword);
    return `<section class="panel memory-library">
      <form id="memory-search">
        <select aria-label="审核状态" id="memory-state">${opts({'':'全部状态',...states},status)}</select>
        <input aria-label="搜索记忆" type="search" maxlength="100" placeholder="搜索这位联系人的资料" value="${esc(keyword)}">
        <button class="button small">搜索</button>
        ${btn('examples','选取原话')}
        ${btn('add',icon('MessageSquareText')+'手动添加')}
      </form>
      <div class="memory-summary"><span>${kind?kinds[kind]:'全部类型'} · ${data.total} 项</span>
        ${filtered?btn('clear','清除筛选','link'):''}
        <span class="memory-note">类型计数不含已排除项，证据数仅统计引用过的消息。</span></div>
      ${items?`<div class="memory-batch"><label><input type="checkbox" id="memory-all"> 全选本页</label>
        ${btn('approve','确认所选','link','disabled') }${btn('dismiss','排除所选','link','disabled')}</div>${items}`:
        `<div class="memory-empty">${icon('Layers')}<h3>${filtered?'没有匹配的资料':'这个联系人还没有记忆条目'}</h3>
        <p>${filtered?'清除筛选条件或试试其他关键词。':'从历史聊天提取候选，回看原文并确认后，再预览私聊效果。'}</p>
        ${filtered?btn('clear','清除筛选'):btn('extract',meta.demo?'模拟提取':'从聊天中提取','primary',active(job)||meta.paused?'disabled':'')}</div>`}
      ${data.total>40?`<div class="memory-pages">${btn('prev','上一页','',offset?'':'disabled')} ${1+Math.floor(offset/40)} / ${Math.ceil(data.total/40)} ${btn('next','下一页','',offset+40<data.total?'':'disabled')}</div>`:''}
    </section>
    ${data.latest?`<p class="caption memory-last">最近一次提取 · ${line(data.latest.at)} · ${data.latest.processed} 条文字，其中本人账号 ${data.latest.self} 条 · ${data.latest.batches} 批，复用 ${data.latest.cached} 批 · ${esc(data.latest.stamp.model)}</p>`:''}`;
  }

  function editor() {
    return `<section class="panel"><div class="panel-header"><h2>基础 Personal Prompt</h2>
        <label class="button small memory-file">从文件载入<input type="file" accept=".txt,.skill,.md" id="memory-file"></label></div>
      <p class="subtitle">可粘贴已有的个人 Prompt，或读取原工具生成的 .txt / .skill 文件。只保存到当前联系人，检查样例中是否有其他人的隐私。</p>
      <textarea id="memory-base" maxlength="12000" rows="12" aria-label="基础 Personal Prompt" placeholder="例如，先回应对方刚才说的内容，用简短口语。无需每句话都附上表情。">${esc(data.base)}</textarea>
      <div class="form-footer"><span>更改基础 Prompt 会停用旧版本。请到“预览与启用”中重新确认。</span>
        ${btn('save-base','保存 Prompt','primary')}</div></section>`;
  }

  function publication() {
    const b=data.binding, live=data.live;
    return `<div class="memory-publish"><section class="panel">
      <div class="panel-header"><h2>私聊预览</h2>${btn('download',icon('ArrowUpRight')+'导出预览')}</div>
      <p class="subtitle">仅使用基础 Prompt 和已确认的资料。输入模拟来信可在本机匹配记忆，不调用模型。</p>
      <form id="memory-probe"><input maxlength="600" aria-label="模拟来信" placeholder="输入一句可能收到的消息"><button class="button small">匹配记忆</button></form>
      <pre id="memory-preview" tabindex="0">${esc(data.preview || '暂无可用内容，请先确认条目或保存基础 Prompt。')}</pre>
      <p class="caption">最多使用 6 条原话、6 项习惯、12 条口头禅和 10 类话题。最近 250 条已确认记忆参与关键词匹配，最多选 5 条。无检索词时展示最近 3 条。</p>
    </section>
    <section class="panel"><h2>仅用于当前私聊</h2>
      ${live?`<p class="notice">已启用 · ${line(live.at)}<br>${esc(live.account)} → ${esc(live.peer)}<br>${live.changed?'有新资料待更新，当前仍使用上次确认的版本。':''}</p>
        ${btn('disable','停用此会话','danger')}`:''}
      ${b?`<form id="memory-publish">
        <div class="field"><label for="memory-owner">${b.platform==='qq'?'本人 QQ 号':'本人微信账号目录名'}</label>
        <input id="memory-owner" name="account" required maxlength="160" value="${esc(b.account||live?.account||'')}" ${b.account?'readonly':''}></div>
        <div class="field"><label for="memory-peer">${b.platform==='qq'?'对方 QQ 号':'对方微信 ID'}</label>
        <input id="memory-peer" name="peer" required maxlength="160" value="${esc(b.peer||live?.peer||'')}" ${b.peer?'readonly':'inputmode="numeric" pattern="[1-9][0-9]{4,19}"'}></div>
        ${b.platform==='wechat'?`<label class="field">微信发送通道<select name="transport"><option value="desktop">Windows 桌面（默认）</option><option value="wechaty" ${live?.transport==='wechaty'?'selected':''}>Wechaty 适配插件</option></select></label><p class="caption">插件需要独立配置已授权的 Wechaty 客户端和相同联系人 ID。未连接时不会回退到桌面发送。</p>`:''}
        ${!b.peer?'<p class="notice warning">导出记录仅有 UID。请核对对方数字 QQ 号，填错会把资料用于其他会话。</p>':''}
        <label class="check-field"><input type="checkbox" required>我已核对本人账号、联系人和预览内容</label>
        <button class="button primary" ${data.preview?'':'disabled'}>${live?'更新已启用的资料':'启用此会话'}</button>
      </form>`:'<p class="notice warning">此来源缺少可核对的账号 ID，仅支持本地预览与导出。</p>'}
      <p class="subtitle">仅追加到已匹配的 QQ 聊天模式私聊或微信个人号 DSH 私聊，跳过 QQ 管理员全权限模式和微信 API 直连，不修改原人物卡、白名单或自动回复开关。更新资料或停用会清除自动分享和表情触发设置。停用会阻止后续注入，既有会话历史仍会保留。</p>
    </section></div>`;
  }

  function dialog(title,body) {
    const box=$(':scope > dialog');
    box.innerHTML=`<div class="panel-header"><h2 id="memory-dialog-title">${title}</h2>${btn('close',icon('X'),'link','aria-label="关闭"')}</div>${body}`;
    if (!box.open) box.showModal();
    box.scrollTop=0;
  }
  function extractDialog() {
    dialog('从私聊提取个人记忆',`<form id="memory-extract"><p class="subtitle">优先选择最近的文字，按原始顺序分批分析。跳过身份不明、引用、媒体、撤回、过长或命中敏感信息规则的内容。</p>
      <div class="editor-grid"><label class="field">开始日期<input name="start" type="date"></label>
      <label class="field">结束日期<input name="end" type="date"></label></div>
      <label class="field">本次文字条数上限<input name="limit" type="number" required min="10" max="2400" value="120"></label>
      <label class="check-field"><input type="checkbox" name="revisit">包含已处理消息，相同批次复用缓存</label>
      <p class="notice warning">${meta.demo?'离线演示使用模拟结果，不调用 DSH。':'选中的双方文字将送至 DSH 桌面所选模型，可能经由云端处理并消耗额度。敏感信息过滤不能保证覆盖全部内容。'} 本人账号的发言可能包含代发消息。提取只生成待审核候选。</p>
      <button class="button primary" type="submit">${meta.demo?'开始模拟提取':'确认调用 DSH'}</button></form>`);
  }
  function entryDialog(item) {
    dialog(item?'编辑并确认':'手动添加',`<form id="memory-edit" data-id="${item?.id||''}">
      <label class="field">类型<select name="kind" ${item?'disabled':''}>${opts(kinds,item?.kind||kind||'memory')}</select></label>
      <label class="field">内容<textarea name="text" required maxlength="280" rows="4">${esc(item?.text)}</textarea></label>
      <p class="caption">口头禅限 32 字，话题限 48 字，表达习惯限 180 字，长期记忆限 280 字。编辑已启用的内容会停用旧版本。</p>
      <button class="button primary" type="submit">保存并确认</button></form>`);
  }
  async function change(body) {
    const result=await api(route(),{method:'PUT',body:{...body,revision:data.revision}});
    if (!root.isConnected) return;
    setDraft(false);
    toast(result.disabled?'旧版本已停用，不再为新消息注入。':'资料已更新');
    if (body.action==='add' || (status==='pending' && body.action==='review' && body.state!=='pending' && body.ids.length>=data.counts.pending)) {
      status='';keyword='';offset=0;
      if(body.action==='add') kind='';
    }
    await reload();
  }
  async function perform(action,button) {
    const key=button.dataset.id,item=key&&data.items.find(row=>row.id===key);
    if (['library','prompt','publish','share','kind','refresh','behavior','links'].includes(action)) {
      if (action===tab || !await leave()) return;
      setDraft(false);
      if (action==='refresh') return reload();
      if (action==='kind') {kind=kind===button.dataset.key?'':button.dataset.key;keyword='';status='';offset=0;tab='library';return reload();}
      tab=action;render();$('.memory-tabs .active').focus({preventScroll:true});return;
    }
    if (action==='clear') {kind='';status='';keyword='';offset=0;return reload();}
    if (action==='next'||action==='prev') {offset+=action==='next'?40:-40;await reload();$('.memory-library')?.scrollIntoView();return;}
    if (action==='close') return $(':scope > dialog').close();
    if (action==='hide-job') return $('#persona-job').replaceChildren();
    if (action==='extract') {
      if (dirty) throw new Error('请先保存当前编辑。');
      return extractDialog();
    }
    if (action==='cancel') {
      job=await api('/api/insights/jobs/'+job.id+'/cancel',{method:'POST',body:{}});
      $('#persona-job').innerHTML=jobPanel();watch();return;
    }
    if (action==='examples') {
      const start=Number(button.dataset.offset||0);
      const {items,more}=await api(route()+'/examples?offset='+start);
      if(!root.isConnected)return;
      const page=(name,n)=>btn('examples',name,'',`data-offset="${n}"`);
      dialog('选取我的原话',`<p class="caption">只在本机查看这一位联系人的本人账号文字，可能包含代发。请选择能代表你语气的句子，避免私密事实。每次翻阅 100 条，最多注入 6 句。</p>
        ${items.map(m=>`<div class="example-row"><div><small>${line(m.ts)}</small><p>${esc(m.text)}</p></div>${btn('example','采用','',`data-message="${esc(m.id)}"`)}</div>`).join('')||'<p class="empty">这一页没有可用的本人纯文字。</p>'}
        <div class="button-row">${start?page('较新',start-100):''}${more?page('更早',start+100):''}</div>`);
      return;
    }
    if(action==='example'){
      kind='example';status='';keyword='';offset=0;
      return change({action:'example',messageId:button.dataset.message});
    }
    if (action==='add'||action==='edit') return entryDialog(item);
    if (action==='evidence') {
      const start=Number(button.dataset.offset||0);
      const {messages}=await api(route()+'/evidence/'+key+'?offset='+start);
      if (!root.isConnected) return;
      const page=(label,n)=>btn('evidence',label,'',`data-id="${key}" data-offset="${n}"`);
      dialog('原文证据',`<p class="subtitle">${esc(item.text)} · ${item.hits} 条引用</p>
        ${messages.map(m=>`<blockquote><small>${m.actor==='self'?'本人账号':'对方'} · ${line(m.ts)}</small><p>${esc(m.text)}</p></blockquote>`).join('')}
        <div class="button-row">${start?page('上一页',start-20):''}${start+20<item.hits?page('下一页',start+20):''}</div>`);
      return;
    }
    if (['approve','dismiss','restore'].includes(action)) {
      const ids=key?[key]:[...root.querySelectorAll('[data-entry]:checked')].map(el=>el.dataset.entry);
      if (!ids.length) return;
      const state={approve:'approved',dismiss:'dismissed',restore:'pending'}[action];
      if (action==='dismiss' && !await ask('排除所选资料？','条目仍可恢复。排除已确认的资料会停用当前版本和分享计划，重新启用前请核对内容。','排除',true)) return;
      return change({action:'review',state,ids});
    }
    if (action==='save-base') return change({action:'base',text:$('#memory-base').value});
    if (action==='disable') return change({action:'disable'});
    if (action==='download') {
      if (!data.preview||$('#memory-preview').dataset.empty==='true') throw new Error('没有可导出的内容。');
      const url=URL.createObjectURL(new Blob([$('#memory-preview').textContent],{type:'text/plain;charset=utf-8'}));
      const a=document.createElement('a');a.download='Personal-Prompt.txt';a.href=url;a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
  }
  async function submit(form) {
    const values=Object.fromEntries(new FormData(form));
    if (form.id==='memory-search') {keyword=form.querySelector('input').value.trim();offset=0;return reload();}
    if (form.id==='memory-edit') {
      const key=form.dataset.id;
      return change(key?{action:'review',ids:[key],state:'approved',text:values.text}:{action:'add',kind:values.kind,text:values.text});
    }
    if (form.id==='memory-extract') {
      await api('/api/insights/jobs',{method:'POST',body:{action:'persona',datasetId:id,version:data.version,
        start:values.start,end:values.end,limit:Number(values.limit),revisit:!!values.revisit}});
      tab='library';offset=0;keyword='';status='pending';kind='';return reload();
    }
    if (form.id==='memory-probe') {
      const view=await api(route()+'/view',{method:'POST',body:{context:form.querySelector('input').value}});
      if (view.revision!==data.revision) throw new Error('资料已变更，请先刷新。');
      $('#memory-preview').textContent=view.preview||'没有匹配的资料。';
      $('#memory-preview').dataset.empty=String(!view.preview);return;
    }
    if (form.id==='memory-publish') return change({action:'publish',account:values.account.trim(),peer:values.peer.trim(),transport:values.transport,confirm:true});
  }
  async function safe(task,control) {
    if (busy) return;
    busy=true;
    if (control) control.disabled=true;
    $('dialog[open] .notice.error')?.remove();
    try { await task(); }
    catch(error) {
      const box=$('dialog[open]');
      if (box) {
        const warning=document.createElement('p');warning.className='notice error';warning.setAttribute('role','alert');
        warning.textContent=error.message;box.append(warning);
      } else toast(error.message,true);
    } finally {busy=false;if(control?.isConnected)control.disabled=false;}
  }
  root.addEventListener('click',event=>{
    const target=event.target.closest('[data-personal]');
    if (target) void safe(()=>perform(target.dataset.personal,target),target);
  });
  root.addEventListener('submit',event=>{
    event.preventDefault();event.stopPropagation();
    void safe(()=>submit(event.target),event.submitter);
  });
  root.addEventListener('input',event=>{if(event.target.id==='memory-base') setDraft(event.target.value!==data.base);});
  root.addEventListener('change',event=>{
    const target=event.target;
    if (target.matches('#memory-all,[data-entry]')) {
      const boxes=[...root.querySelectorAll('[data-entry]')];
      if (target.id==='memory-all') boxes.forEach(box=>box.checked=target.checked);
      const count=boxes.filter(box=>box.checked).length;
      $('#memory-all').indeterminate=count>0&&count<boxes.length;
      $('#memory-all').checked=count===boxes.length;
      root.querySelectorAll('.memory-batch button').forEach(b=>b.disabled=!count);
    }
    if (target.id==='memory-state') {status=target.value;offset=0;void safe(reload,target);}
    if (target.id==='memory-contact') {
      if (busy) {target.value=id;return;}
      void safe(async()=>{
        if (!await leave()) {target.value=id;return;}
        id=target.value;keyword='';status='';kind='';offset=0;setDraft(false);await reload();
      },target);
    }
    if (target.id==='memory-file'&&target.files[0]) void safe(async()=>{
      const file=target.files[0];
      if (file.size>48000) throw new Error('文件过大，请精简后再试。');
      const text=await file.text();
      if (text.length>12000) throw new Error('基础 Prompt 最多 12000 字符。');
      if (!root.isConnected) return;
      $('#memory-base').value=text;setDraft(true);
    },target);
  });
  root.innerHTML='<div class="loading-panel"><span class="spinner"></span>读取本机记忆库</div>';
  await safe(reload);
}
