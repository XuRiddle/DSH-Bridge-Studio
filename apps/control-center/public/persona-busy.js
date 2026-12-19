import { mountSchedule, scheduleButton, slotSummary } from './busy-schedule.js';
const fields=[
  ['probability','触发概率（%）',100],
  ['minMinutes','最短（分钟）',1440],
  ['maxMinutes','最长（分钟）',1440]
];
const labels={relation:'关系',contact:'联系人',binding:'会话身份'};
const summary=p=>p.probability===0 || p.maxMinutes===0 ? p.probability+'% · 不额外等待' :
  p.probability+'% · '+(p.minMinutes===p.maxMinutes?p.minMinutes:p.minMinutes+'–'+p.maxMinutes)+' 分钟';
const refresh='<button type="button" class="button small" data-personal="refresh">重新读取</button>';

export async function mountPersonaBusy(root,{contact,relation,url,api,esc,ask,toast,safe,setDraft}) {
  let view,refreshSchedule;
  const peer=esc(contact.peer);
  const formFor=scope=>root.querySelector('#busy-'+scope+'-form');
  const forms=()=>[...root.querySelectorAll('form[data-scope]')];
  const inputs=form=>[...form.querySelectorAll('input')];
  const edited=form=>inputs(form).some(input=>input.type==='checkbox'?input.checked:input.value!==input.defaultValue);
  const feedback='<div class="notice error" role="alert" hidden><p></p>'+refresh+'</div>';

  function bindingPanel(b) {
    if(b.ready && b.fixedPeer && b.fixedAccount)return '';
    const qq=b.platform==='qq';
    return `<details class="panel busy-binding" ${b.ready?'':'open'}>
      <summary>${b.ready?'核对或更正会话身份':'补全会话身份'}</summary>
      <form id="busy-binding-form" data-scope="binding">
        <p class="caption">${qq?'仅有字母 UID 时，请核实对方的数字 QQ 号。':
          '请核对本人微信账号目录名。若目录名带后缀，请填写包含后缀的完整名称。同一本人账号下，未指定目录的私聊会沿用唯一已核对目录。已有明确目录的私聊不受影响。'} 只用于匹配忙碌规则，不会授权发送。</p>
        <div class="editor-grid">
          <div class="field"><label for="busy-account">${qq?'本人 QQ 号':'本人微信账号目录名'}</label>
            <input id="busy-account" name="account" required maxlength="160" value="${esc(b.account)}" ${b.fixedAccount?'readonly':''}></div>
          <div class="field"><label for="busy-peer">${qq?'对方 QQ 号':'对方微信 ID'}</label>
            <input id="busy-peer" name="peer" required maxlength="160" value="${esc(b.peer)}" ${b.fixedPeer?'readonly':''} ${qq?'inputmode="numeric" pattern="[1-9][0-9]{4,19}"':''}></div>
        </div>
        <div class="form-footer"><label class="check-field"><input type="checkbox" name="confirm" required>我已核对本人账号和「${peer}」的身份</label>
          <button class="button small primary" type="submit">保存会话身份</button></div>
        ${feedback}
      </form></details>`;
  }

  function ruleCard(scope,groupName) {
    const isGroup=scope==='relation';
    const saved=isGroup?view.group:view.contact;
    const fallback=isGroup?view.global:view.group||view.global;
    const fallbackName=!isGroup && view.group?'关系设置':'全局默认';
    const value=saved||fallback;
    const title=isGroup?'关系 · '+groupName:'联系人 · '+peer;
    if(isGroup && !relation)return `<section class="panel"><h2>关系设置</h2>
      <p class="subtitle">当前联系人未分组。可在上方选择关系，也可以只为这位联系人设置。</p></section>`;
    if(!isGroup && !view.binding.ready)return `<section class="panel"><h2>${title}</h2>
      <p class="subtitle">请先核对会话身份，再设置这个联系人的忙碌规则。</p>
      <button type="button" class="button small" data-schedule="contact" data-reset-only hidden>清除原联系人时段<span data-slot-count></span></button>
      ${saved?`<form id="busy-contact-form" data-scope="contact">
        <p class="notice warning">原联系人设置暂未生效 · ${esc(summary(saved))}</p>
        <button class="button small" type="button" data-inherit="contact">恢复继承</button>${feedback}</form>`:''}</section>`;
    const hint=isGroup?'常规设置适用于本账号下的「'+groupName+'」，已有联系人例外时沿用例外。':
      '此处的常规设置优先于关系和全局的常规设置。';
    return `<form class="panel busy-rule" id="busy-${scope}-form" data-scope="${scope}" aria-labelledby="busy-${scope}-title">
      <div class="panel-header"><h2 id="busy-${scope}-title">${title}</h2>
        <span class="badge ${saved?'running':''}">${saved?'已自定义':'沿用'+fallbackName}</span></div>
      <div class="schedule-link">${scheduleButton(scope)}<span class="caption">${isGroup?'为同组成员设置时段':'只为当前联系人设置时段'}</span></div>
      <p class="caption">${hint}</p>
      <div class="busy-fields">${fields.map(([key,label,max])=>{
        const id='busy-'+scope+'-'+key;
        return `<div class="field"><label for="${id}">${label}</label>
          <input type="number" id="${id}" name="${key}" value="${esc(value[key])}" required step="any" min="0" max="${max}" inputmode="decimal"></div>`;
      }).join('')}</div>
      <div class="busy-rule-note"><span class="caption">${saved?'恢复继承后':'当前沿用'} · ${fallbackName} ${esc(summary(fallback))}</span>
        <span class="busy-edited" hidden>未保存</span></div>
      <div class="button-row">
        <button type="button" class="button small link" data-zero="${scope}">设为 0%</button>
        ${saved?`<button type="button" class="button small" data-inherit="${scope}">恢复继承</button>`:''}
        <button class="button small primary" type="submit">保存${labels[scope]}设置</button>
      </div>${feedback}
    </form>`;
  }

  function effective(current,message) {
    if(!view.binding.ready)return '<strong>会话身份待核对</strong>';
    if(message)return `<span>${esc(message)}</span>`;
    const {window:slot,policy,source}=current||{source:view.source,policy:view.effective};
    const name={contact:'联系人',relation:'关系',global:'全局'}[source];
    if(slot)return `<strong>${esc(slotSummary(slot))}</strong><span>当前使用${name}时段 · ${esc(slot.label)} · ${esc(slot.start)}–${esc(slot.end)}</span>`;
    return `<strong>${esc(summary(policy))}</strong><span>当前使用${source==='global'?'全局默认':name+'设置'}${source==='relation'?' · '+esc(view.relations[relation]):''}</span>`;
  }

  function panel() {
    const b=view.binding;
    if(!b)return `<section class="panel"><h2>无法匹配当前私聊</h2>
      <p class="subtitle">需要带稳定身份的 QQ 或微信私聊记录。此来源只能用于分析，不支持按关系或联系人设置等待。</p></section>`;
    const groupName=esc(view.relations[view.relation]||'未分组');
    return `<section class="panel busy-summary">
      <div class="panel-header"><h2>回复「${peer}」时的随机忙碌</h2>${refresh}</div>
      <div class="busy-effective" id="busy-effective" role="status">
        <div id="busy-current-rule">${effective(view.current)}</div>
        <span class="caption">${esc(view.ownerLabel)}${b.ready?' · '+esc(b.account)+' → '+esc(b.peer):''}</span>
      </div>
      ${b.conflict?`<p class="notice warning">${esc(b.conflict)}</p>`:''}
      ${b.ready && !b.fixedAccount && b.platform==='wechat'?'<p class="caption">若本人微信账号目录带后缀，请在下方更正完整目录名以匹配私聊。</p>':''}
      <p class="caption">先匹配联系人时段、关系时段、全局时段。均未命中时，按相同顺序使用常规设置。规则只跟随实际收件人。</p>
      <div class="busy-default"><span>全局默认 · ${esc(summary(view.global))}</span>
        <button type="button" class="button small link" data-nav="overview" data-section="busy">去服务总览调整</button></div>
    </section>
    ${bindingPanel(b)}
    <div class="busy-rule-grid">${ruleCard('relation',groupName)}${ruleCard('contact',groupName)}</div>
    <p class="caption">常规设置中的 0% 只跳过随机等待。若要暂停自动回复，请在相应时段将自动回复概率设为 0%。常规设置从下一轮生效，无需启用个人资料。</p>`;
  }

  function syncDraft() {
    for(const form of forms()){
      const {minMinutes,maxMinutes}=form.elements;
      if(maxMinutes)maxMinutes.setCustomValidity(maxMinutes.valueAsNumber<minMinutes.valueAsNumber?'最长等待不能短于最短等待。':'');
      const note=form.querySelector('.busy-edited');
      if(note)note.hidden=!edited(form);
    }
    setDraft(forms().some(edited));
  }

  async function save(form,inherit=false) {
    const scope=form.dataset.scope;
    if(inherit && edited(form) && !await ask('恢复继承？','本次未保存的修改会丢失，并移除已有的'+labels[scope]+'设置。','恢复继承',true))return;
    const body={scope,revision:view.revision};
    const fieldsInForm=form.elements;
    if(scope==='binding')Object.assign(body,{account:fieldsInForm.account.value.trim(),peer:fieldsInForm.peer.value.trim(),confirm:fieldsInForm.confirm.checked});
    else body.policy=inherit?null:Object.fromEntries(fields.map(([key])=>[key,fieldsInForm[key].valueAsNumber]));
    // The three forms save separately. Keep other edits while refreshing the
    // effective policy and inherited defaults from the server's response.
    const drafts=forms().filter(other=>other!==form && edited(other)).map(other=>[other.dataset.scope,new FormData(other)]);
    root.inert=true;
    try {
      const next=await api(url,{method:'PUT',body});
      if(!root.isConnected)return;
      view=next;
      root.innerHTML=panel();
      for(const [key,values] of drafts){
        const other=formFor(key);
        if(!other)continue;
        for(const input of inputs(other)){
          if(input.type==='checkbox')input.checked=values.has(input.name);
          else input.value=values.get(input.name);
        }
        if(key==='binding')other.closest('details').open=true;
      }
      syncDraft();
      void refreshSchedule();
      toast(inherit?'已恢复继承':labels[scope]+'设置已保存');
    } catch(error) {
      const box=form.querySelector('[role=alert]');
      box.hidden=false;
      box.querySelector('p').textContent=error.message;
    } finally {root.inert=false;}
  }

  root.innerHTML='<div class="loading-panel"><span class="spinner"></span>读取忙碌设置</div>';
  try {
    view=await api(url);
    if(!root.isConnected)return;
    if(view.datasetId!==contact.id || view.relation!==relation)throw new Error('联系人的关系已变化，请重新读取。');
    root.innerHTML=panel();
    if(!view.binding)return;
    refreshSchedule=mountSchedule(root, {
      api,esc,ask,toast,url:url+'/schedule',relation,
      titles:{contact:'联系人时段 · '+contact.peer,relation:'关系时段 · '+view.relations[relation]},
      onCurrent(current,message){
        const slot=root.querySelector('#busy-current-rule');
        if(slot)slot.innerHTML=effective(current,message);
      }
    });
  } catch(error) {
    if(root.isConnected)root.innerHTML=`<section class="panel"><p class="notice error" role="alert">${esc(error.message)}</p>${refresh}</section>`;
    return;
  }
  root.addEventListener('submit',event=>{
    event.preventDefault();
    event.stopPropagation();
    void safe(()=>save(event.target),event.submitter);
  });
  root.addEventListener('input',syncDraft);
  root.addEventListener('click',event=>{
    const target=event.target.closest('[data-inherit],[data-zero]');
    if(!target)return;
    if(target.dataset.inherit)return void safe(()=>save(target.form,true),target);
    const input=target.form.elements.probability;
    input.value=0;
    syncDraft();
    input.focus();
  });
}
