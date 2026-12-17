const display=(v,s='')=>v==null?'—':Number(v).toLocaleString('zh-CN')+s;
const when=value=>new Date(value).toLocaleString('zh-CN',{hour12:false});
const rates={replyRate:'换人回复',openRate:'主动开场',followRate:'间隔追发',imageRate:'图片',stickerRate:'表情',openMediaRate:'图片或表情开场'};
const metrics={length:['句长',' 字'],delay:['换人回复间隔',' 秒'],burst:['单轮消息',' 条'],interval:['连发间隔',' 秒'],openInterval:['主动开场间隔',' 小时']};
const scenes={chat:'一般文字',media:'图片和表情',question:'提问线索'};

export async function mountLearning(root,{id,meta,profile,api,esc,ask,icon,toast,reload,tab,job}){
  const url='/api/insights/persona/'+id+'/learning';
  const $=selector=>root.querySelector(selector);
  let status,busy=false;
  const btn=(k,text,cls='',attrs='')=>`<button class="button small ${cls}" type="button" data-learn="${k}" ${attrs}>${text}</button>`;
  const name=d=>esc(String(d.platform).toUpperCase()+' · '+d.self+' / '+d.peer);
  const title=meta.datasets.find(d=>d.id===id);
  const history=()=>status.versions.map(v=>`<option value="${v.id}" ${status.report?.id===v.id?'selected':''}>${esc(when(v.created))} · 数据 v${v.version}${v.id===status.selected?' · 已选':''}</option>`).join('');
  const checked=x=>x?'checked':'';
  const set=(action,body)=>api(url,{method:'PUT',body:{action,revision:status.revision,profileRevision:profile.revision,...body}});
  function form(){
    const cfg=status.config;
    const active=['running','queued','cancelling'].includes(job?.status);
    return `<details class="panel training" ${status.report?'':'open'}><summary>${status.report?'训练范围与持续学习':'构建这个联系人的行为模型'}</summary>
      <form id="training"><p class="subtitle">本机统计，不调用模型 API。排除已识别的代发和未知发言者。默认只用来源标为本人手写的发言。</p>
      <div class="editor-grid">
        <label class="field">开始日期<input type="date" name="start" value="${esc(cfg.start)}"></label>
        <label class="field">结束日期<input type="date" name="end" value="${esc(cfg.end)}"></label>
        <label class="field">我确认手写的旧记录截止日（可选）<input type="date" name="trustThrough" value="${esc(cfg.trustThrough)}"></label>
        <label class="field">新会话间隔（分钟）<input type="number" name="gapMinutes" min="31" max="10080" required value="${cfg.gapMinutes||240}"></label>
      </div>
      <p class="caption">普通导出通常没有人工或代发标记。填写截止日会纳入所选区间内、截至当天的来源不明本人账号消息。仅在确实由你发送时填写。</p>
      <fieldset><legend>同账号个人基准</legend>
        ${status.baselines.map(d=>`<label class="check-field"><input type="checkbox" name="baseline" value="${d.id}" ${checked(cfg.baseline?.includes(d.id))}>${name(d)} · ${display(d.count)} 条</label>`).join('')||'<p class="caption">尚无同一账号的其他联系人。这次只建立当前联系人的模型。</p>'}
        ${status.baselines.length?'<p class="caption">只合并计数和分布，不复制其他人的原话或记忆。日期与来源规则对勾选的私聊同样生效。</p>':''}</fieldset>
      <label class="check-field"><input type="checkbox" name="auto" ${checked(cfg.auto)}>此会话导入新记录后，自动重算并保存候选版本</label>
      <label class="check-field"><input type="checkbox" name="learnNew" ${checked(cfg.learnNew)}>持续学习时也纳入之后新导入的来源不明发言（仍排除已知代发）</label>
      <div class="form-footer"><span>新版本和新发现的口头禅都需审核，学习不会改变自动回复开关。</span><div class="button-row">
        ${cfg.auto?btn('stopLearning','停止自动学习','danger'):''}
        <button class="button primary" ${meta.paused||active?'disabled':''}>${icon('Activity')}${active?'任务处理中':'在本机建模'}</button>
      </div></div></form></details>`;
  }
  function analysis(){
    const r=status.report;
    if(!r)return form();
    const {local:l,baseline:b,policy:p,provenance:q,replay:v}=r;
    const selected=status.selected===r.id;
    const bars=l.openHours,top=Math.max(1,...bars);
    const table=Object.entries(metrics).map(([key,[label,unit]])=>`<tr><th>${label}</th><td>${display(l[key].median,unit)}</td><td>${display(l[key].p25)} – ${display(l[key].p75)}</td><td>${display(b[key].median,unit)}</td><td>${display(p.effective[key],unit)}</td><td>${l[key].n}</td></tr>`).join('');
    return `<div class="panel model-picker">
      <label class="field">历史版本<select id="model-version">${history()}</select></label>
      <div class="button-row">${status.selected?btn('remove','停用模型','danger'):''}
        ${btn('select',selected?'已选此版本':'选择此版本','primary',selected?'disabled':'')}</div>
      <p class="caption">${r.version!==status.version?'已有更新的聊天记录。':''}选择后请到“预览与启用”核对再生效。停用会撤销本会话的已发布资料及自动分享。</p></div>
      <div class="learn-metrics">${[['可用本人消息',display(l.messages)],['回复间隔中位数',display(l.delay.median,' 秒')],['本人开场占比',display(l.openRate,'%')],['表情占比',display(l.stickerRate,'%')]].map(([k,value])=>`<div><span>${k}</span><strong>${value}</strong></div>`).join('')}</div>
      <section class="panel"><div class="panel-header"><h2>${icon('Activity')}主动联系与节奏</h2><span class="caption">北京时间 · ${l.days} 个本人活跃日</span></div>
        <div class="learn-hours" role="img" aria-label="各小时主动开场次数 ${bars.join('、')}">${bars.map((n,h)=>`<div title="${h} 时 · ${n} 次"><b>${n||''}</b><progress max="${top}" value="${n}"></progress><small>${h}</small></div>`).join('')}</div>
        <div class="learn-rates">${Object.entries(rates).map(([k,label])=>`<div><span>${label}</span><strong>${display(l[k],'%')}</strong></div>`).join('')}</div>
        <p class="notice">${p.enough?'额外等待上限 '+p.quietMs/1000+' 秒，参考连发上限 '+p.burstMax+' 条。':'样本少，暂不改变等待与连发。'}${p.enough&&p.period?'已授权的分享计划间隔至少 '+p.period+' 小时。'+(p.hours.length?'优先 '+p.hours.join('、')+' 点。':''):'开场间隔依据不足，保留原计划。'}</p>
        <p class="caption">${l.opens} 次本人开场，${l.peerOpens} 次对方开场。中断超过 ${r.config.gapMinutes} 分钟视为新会话。样本首条和缺失边界不推断开场，回复间隔不表示已读时间。</p></section>
      <section class="panel"><h2>联系人与个人基准</h2>
        <div class="learn-scroll"><table class="insight-table"><thead><tr><th>指标</th><th>本人中位数</th><th>四分位区间</th><th>个人基准</th><th>模型估计</th><th>样本</th></tr></thead><tbody>${table}</tbody></table></div>
        <p class="caption">基准只来自你选择的其他私聊。小样本向基准收缩，缺少基准时保留联系人统计。分布无数据时显示 —。</p>
        <div class="learn-rates">${Object.entries(l.contexts).map(([k,c])=>`<div><span>${scenes[k]} · ${c.n} 次</span><strong>${display(c.replyRate,'%')}</strong></div>`).join('')}</div>
        <p class="caption">上方为不同情境的换人回复占比，未观察完的尾段不计。本人文字中有 ${l.topicCues} 条转场线索、${l.lifeCues} 条生活分享线索、${l.questionCues} 条问题线索，可重叠。</p>
        <p class="subtitle">${r.semantic?`已核对的互动事件 · 话题发起或转移 ${r.semantic.newTopic} 次，生活分享 ${r.semantic.sharing} 次，关心与回访 ${r.semantic.care} 次。`:'如需语义层面的统计，请先在双方互动分析中审核事件，再重新建模。'}</p></section>
      <details class="panel" open><summary>时间回放与数据来源</summary>
        <p class="subtitle">导出标注手写 ${q.human} 条，后续未标注 ${q.unverifiedNew||0} 条，手动确认时间范围内 ${q.confirmedRange} 条。排除已识别代发 ${q.generated} 条、未确认来源 ${q.unknown} 条。频繁表达候选 ${r.candidates} 项。</p>
        ${v?`<p class="caption">按时间在 ${when(v.cut)} 分隔，训练段本人消息 ${v.train} 条，回放段 ${v.heldOut} 条。下表比较预测误差，越小越好。</p>
          <div class="learn-scroll"><table class="insight-table"><thead><tr><th>指标</th><th>分层模型</th><th>仅联系人</th><th>仅基准</th><th>样本</th></tr></thead>
          <tbody>${Object.entries(v.scores).map(([key,row])=>`<tr><th>${key==='replyRate'?'回复概率 · Brier':metrics[key][0]+' MAE'}</th><td>${display(row.model)}</td><td>${display(row.contactOnly)}</td><td>${display(row.baseline)}</td><td>${row.n}</td></tr>`).join('')}</tbody></table></div>`:'<p class="caption">可见记录少于 20 条，暂不做时间回放。</p>'}
        <p class="caption">回放只用前段数据拟合，发布候选会按所选全样本重估。结果用于观察行为误差，不能证明拟人效果。</p></details>
      ${form()}`;
  }

  function links(){
    const pair=status.others.find(d=>d.id===status.pair);
    return `<section class="panel"><div class="panel-header"><h2>${icon('Waypoints')}关联同一个人</h2><span class="badge ${pair?'running':''}">${pair?'已关联':'未关联'}</span></div>
      <p class="subtitle">双方身份需要手动核对。只共享你勾选的已确认记忆。语气、原话、素材、发送计划和行为模型继续分开管理。</p>
      <div class="pair-panel"><div><small>当前私聊</small><strong>${name(title)}</strong></div>${icon('ArrowRight')}
      <div><small>另一平台</small>${pair?`<strong>${name(pair)}</strong>`:status.others.length?`<select id="pair-choice" aria-label="另一平台联系人"><option value="">请选择并核对身份</option>${status.others.map(d=>`<option value="${d.id}">${name(d)}（${d.count} 条）</option>`).join('')}</select>`:'<strong>请先导入另一平台的双人聊天</strong>'}</div></div>
      <div class="button-row">${pair?btn('unlink','解除关联','danger'):status.others.length?btn('link','确认关联','primary'):'<button class="button" data-nav="insights" data-section="import">导入聊天</button>'}</div></section>
      ${pair?`<section class="panel"><h2>允许另一平台参考的记忆</h2>
        <p class="subtitle">共享后需要在目标会话重新预览并启用。撤回共享、修改源条目或解除关联时，会停用受影响的已发布资料。</p>
        ${status.outgoing.map(row=>`<div class="example-row"><p>${esc(row.text)}</p>${btn(row.shared?'revoke':'grant',row.shared?'撤回共享':'共享此条',row.shared?'danger':'',`data-id="${row.id}"`)}</div>`).join('')||'<div class="empty">当前会话还没有已确认的长期记忆。</div>'}</section>
      <section class="panel"><h2>从另一平台共享到这里</h2>${status.incoming.map(row=>`<div class="example-row"><p>${esc(row.text)}</p></div>`).join('')||'<div class="empty">尚未收到共享记忆。可切换到另一端选择条目。</div>'}</section>`:''}`;
  }
  async function draw(key=''){
    status=await api(url+(key?'?version='+encodeURIComponent(key):''));
    if(root.isConnected)root.innerHTML=tab==='links'?links():analysis();
  }
  async function action(b){
    const action=b.dataset.learn;
    if(action==='link'){
      const other=$('#pair-choice').value;
      const peer=status.others.find(d=>d.id===other);
      if(!peer)throw new Error('请先选择另一端联系人。');
      if(!await ask('核对两个会话',title.peer+' 与 '+peer.peer+' 是同一位联系人吗？关联后可逐条共享记忆。','确认关联'))return;
      await set(action,{confirm:true,other});
    }else if(action==='unlink'){
      if(!await ask('解除关联？','撤回双向共享并停用受影响的资料。原始聊天和各自的记忆保留。','解除关联',true))return;
      await set(action,{other:status.pair});
    }else if(['grant','revoke'].includes(action)){
      const yes=action==='grant';
      if(!await ask(yes?'允许另一平台引用此条？':'撤回共享？',yes?'对方平台可在预览和启用后使用此记忆。':'将立刻停用使用它的已发布资料。',yes?'共享':'撤回',!yes))return;
      await set('shareMemory',{item:b.dataset.id,enable:yes,other:status.pair});
    }else if(action==='select'||action==='remove'){
      if(action==='remove'&&!await ask('停用行为模型？','会同时撤销本会话发布的资料及自动计划，版本历史保留。','停用',true))return;
      await set('select',{modelId:action==='remove'?null:status.report.id});
    }else if(action==='stopLearning')await set(action,{});
    toast('设置已更新');await reload();
  }
  async function safe(fn,b){
    if(busy)return;
    busy=true;if(b)b.disabled=true;
    try{await fn();}catch(error){toast(error.message,true);}
    finally{busy=false;if(b?.isConnected)b.disabled=false;}
  }
  root.addEventListener('change',event=>{if(event.target.id==='model-version')void safe(()=>draw(event.target.value),event.target);});
  root.addEventListener('click',event=>{
    const b=event.target.closest('[data-learn]');if(b)void safe(()=>action(b),b);
  });
  root.addEventListener('submit',event=>{
    event.preventDefault();event.stopPropagation();
    const fd=new FormData(event.target);
    void safe(async()=>{
      const config={...Object.fromEntries(fd),baseline:fd.getAll('baseline'),auto:fd.has('auto'),learnNew:fd.has('learnNew')};
      if(config.learnNew && !config.auto)throw new Error('请先勾选自动重算，或取消纳入未标注发言。');
      if(config.learnNew && !await ask('纳入将来导入的未标注发言？','未被系统识别的代发可能混入。仅对之后导入的当前会话生效，不自动发布。','允许纳入'))return;
      if(config.trustThrough && !await ask('确认历史消息来源', '截至 '+config.trustThrough+' 的未标注本人账号发言将参与学习，已识别的代发仍然排除。'+(config.baseline.length?'同一日期范围也会应用于所选基准。':''),'确认并学习'))return;
      await api('/api/insights/jobs',{method:'POST',body:{action:'behavior',datasetId:id,version:status.version,settingsRevision:status.revision,config}});
      await reload();
    },event.submitter);
  });
  root.innerHTML='<div class="loading-panel"><span class="spinner"></span>读取本机行为模型</div>';
  try{await draw();}catch(error){root.innerHTML=`<p class="notice error">${esc(error.message)}。请刷新记忆库。</p>`;}
}
