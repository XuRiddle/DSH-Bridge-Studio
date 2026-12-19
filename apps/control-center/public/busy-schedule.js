const names={global:'全局',relation:'关系',contact:'联系人'};
const week=[1,2,3,4,5,6,7];
const days='一二三四五六日';
const examples={
  custom:{label:'',start:'09:00',end:'10:00',replyProbability:100,probability:50,minMinutes:1,maxMinutes:5},
  class:{label:'上课',start:'08:00',end:'12:00',replyProbability:60,probability:80,minMinutes:5,maxMinutes:20},
  evening:{label:'晚间',start:'19:00',end:'22:30',replyProbability:100,probability:20,minMinutes:0.5,maxMinutes:3},
  sleep:{label:'睡眠',start:'23:00',end:'07:00',replyProbability:0,probability:0,minMinutes:0,maxMinutes:0}
};
const fields=[
  ['replyProbability','自动回复概率（%）',100],['probability','忙碌概率（%）',100],
  ['minMinutes','最短等待（分钟）',1440],['maxMinutes','最长等待（分钟）',1440]
];

export function scheduleButton(scope) {
  return `<button type="button" class="button small" data-schedule="${scope}" aria-haspopup="dialog">
    ${names[scope]}时段<span data-slot-count></span></button>`;
}

export function slotSummary(slot) {
  if(slot.replyProbability===0)return '不自动回复';
  const range=slot.minMinutes===slot.maxMinutes?slot.minMinutes:slot.minMinutes+'–'+slot.maxMinutes;
  const wait=!slot.probability||!slot.maxMinutes?'不额外等待':`忙碌 ${slot.probability}% · ${range} 分钟`;
  return `回复 ${slot.replyProbability}% · ${wait}`;
}

function slotCaption(slot) {
  const repeat=slot.days.length===7?'每天':slot.days.join('')==='12345'?'工作日':
    slot.days.length?'周'+slot.days.map(i=>days[i-1]).join('、'):'未选日期';
  const end=(slot.end<slot.start?'次日 ':'')+(slot.end||'—');
  return `${repeat} · ${slot.start||'—'}–${end}`;
}

function slotForm(slot,esc) {
  const row=document.createElement('details');
  row.className='schedule-slot';
  row.innerHTML=`<summary><strong></strong><span></span><small></small></summary>
    <div class="schedule-editor">
      <div class="schedule-times">
        <label class="field"><span class="label">时段名称</span>
          <input name="label" value="${esc(slot.label)}" maxlength="24" placeholder="例如，下午上课" required></label>
        <label class="field"><span class="label">开始时间</span><input type="time" name="start" value="${esc(slot.start)}" required></label>
        <label class="field"><span class="label">结束时间</span><input type="time" name="end" value="${esc(slot.end)}" required></label>
      </div>
      <fieldset class="schedule-days"><legend>开始日</legend>
        ${week.map(i=>`<label><input type="checkbox" name="days" value="${i}" ${slot.days.includes(i)?'checked':''}><span>周${days[i-1]}</span></label>`).join('')}
      </fieldset>
      <div class="schedule-rates">${fields.map(([key,label,max])=>`
        <label class="field"><span class="label">${label}</span>
          <input type="number" name="${key}" value="${esc(slot[key])}" min="0" max="${max}" step="any" inputmode="decimal" required></label>`).join('')}
      </div>
      <div class="schedule-hint"><span class="caption"></span>
        <button type="button" data-remove-slot class="button small danger">删除时段</button></div>
    </div>`;
  updateRow(row);
  return row;
}

function readSlot(row) {
  const input=key=>row.querySelector(`[name="${key}"]`);
  return {
    label:input('label').value.trim(), start:input('start').value, end:input('end').value,
    days:[...row.querySelectorAll('[name=days]:checked')].map(el=>Number(el.value)),
    ...Object.fromEntries(fields.map(([key])=>[key,input(key).valueAsNumber]))
  };
}

function updateRow(row) {
  const slot=readSlot(row);
  const quiet=slot.replyProbability===0;
  row.querySelector('strong').textContent=slot.label||'新时段';
  row.querySelector('summary span').textContent=slotCaption(slot);
  row.querySelector('summary small').textContent=fields.every(([key])=>Number.isFinite(slot[key]))?slotSummary(slot):'请补全参数';
  row.classList.toggle('schedule-quiet',quiet);
  row.querySelector('.schedule-hint span').textContent=quiet?'此时段不自动回复，也不在结束时补发。':
    '先决定是否进入回复流程，再按忙碌概率随机等待。忙碌设为 0% 可跳过等待。';
  row.querySelector('[name=label]').setCustomValidity(slot.label?'':'请输入时段名称。');
  row.querySelector('[name=end]').setCustomValidity(slot.start===slot.end?'开始和结束不能相同。':'');
  row.querySelector('[name=days]').setCustomValidity(slot.days.length?'':'请选择至少一个开始日。');
  row.querySelector('[name=maxMinutes]').setCustomValidity(slot.maxMinutes<slot.minMinutes?'最长等待不能短于最短等待。':'');
}

// Record the start day of each interval, including the Sunday -> Monday wrap.
function overlap(slots) {
  const intervals=[];
  const minute=time=>Number(time.slice(0,2))*60+Number(time.slice(3));
  for(const slot of slots) {
    const start=minute(slot.start),end=minute(slot.end);
    for(const day of slot.days) {
      const from=(day-1)*1440+start,until=(day-1)*1440+end+(end<start?1440:0);
      intervals.push({from,until,slot});
      if(until>10080)intervals.push({from:0,until:until-10080,slot});
    }
  }
  intervals.sort((a,b)=>a.from-b.from);
  for(let i=1;i<intervals.length;i++){
    if(intervals[i].from<intervals[i-1].until)return [intervals[i-1].slot.label,intervals[i].slot.label];
  }
}

// Modal drafts are independent of any unsaved regular rule underneath.
let activeEditor;
export const scheduleDirty=()=>activeEditor?.dirty()||false;
export const leaveSchedule=()=>activeEditor?.close()??true;

export function mountSchedule(root,{api,esc,ask,toast,url,titles,relation,onCurrent}) {
  let request=0,timer;
  const buttons=()=>[...root.querySelectorAll('[data-schedule]')];
  function showStatus(data) {
    for(const button of buttons()) {
      const count=data.schedules[button.dataset.schedule].length;
      button.querySelector('[data-slot-count]').textContent=count?' · '+count:'';
      if(button.hasAttribute('data-reset-only'))button.hidden=!count;
    }
    onCurrent(data.current);
  }
  async function refresh() {
    clearTimeout(timer);
    if(!root.isConnected)return;
    const token=++request;
    try {
      const data=await api(url);
      if(!root.isConnected||token!==request)return;
      if(relation!==undefined && data.relation!==relation)throw new Error('关系已更新，请重新读取。');
      showStatus(data);
    } catch(error) {
      if(root.isConnected&&token===request)onCurrent(null,error.message);
    } finally {
      if(root.isConnected&&token===request)timer=setTimeout(refresh,60300-Date.now()%60000);
    }
  }
  async function open(scope,button) {
    if(activeEditor)return;
    if(button.hasAttribute('data-reset-only')){
      button.disabled=true;
      try {
        const data=await api(url);
        if(!button.isConnected)return;
        const count=data.schedules[scope].length;
        if(count && await ask('清除这位联系人的时段？',`将删除${titles.contact}的 ${count} 个时段，已有常规设置保持不变。`,'清除时段',true)){
          await api(url,{method:'PUT',body:{scope,revision:data.revision,windows:[]}});
          toast('联系人时段已清除');
          void refresh();
        }
      } catch(err) {toast(err.message,true);}
      finally {button.disabled=false;}
      return;
    }
    const dialog=document.createElement('dialog');
    dialog.id='busy-schedule-dialog';
    dialog.setAttribute('aria-labelledby','schedule-title');
    dialog.innerHTML=`<form novalidate>
      <div class="schedule-heading"><div class="panel-header"><h2 id="schedule-title">${esc(titles[scope])}</h2>
        <span class="badge">北京时间</span></div>
        <p class="caption">按联系人、关系、全局的顺序匹配时段。没有命中时使用常规设置。</p>
        <p class="caption">跨午夜按开始日计算，同一层时段不能重叠。自动回复概率为 0% 时不回复，也不补发。</p>
      </div>
      <div class="schedule-toolbar button-row">
        <button type="button" class="button small" data-add-slot="custom">添加时段</button>
        <span class="caption">添加示例</span>
        <div class="button-row">${['class','evening','sleep'].map(key=>`<button type="button" class="button small link" data-add-slot="${key}">${examples[key].label}</button>`).join('')}</div>
      </div>
      <div class="schedule-list"></div>
      <div class="schedule-actions">
        <p class="notice error" role="alert" hidden></p>
        <div class="button-row">
          <button class="button small link" type="button" id="schedule-reload">重新读取</button>
          <span class="caption" id="schedule-count"></span>
          <button class="button small" type="button" id="schedule-close">取消</button>
          <button class="button primary small" id="schedule-save" type="submit">保存${names[scope]}时段</button>
        </div>
      </div></form>`;
    const form=dialog.querySelector('form'), list=dialog.querySelector('.schedule-list');
    const rows=()=>[...list.querySelectorAll('.schedule-slot')];
    const warning=dialog.querySelector('[role=alert]');
    const save=dialog.querySelector('#schedule-save');
    let revision,original,saving=false,loading=false;
    const all=()=>rows().map(readSlot);
    const dirty=()=>!!revision&&JSON.stringify(all())!==original;
    function controls() {
      const count=rows().length;
      dialog.querySelector('#schedule-count').textContent=revision?`${count} / 32${dirty()?' · 未保存':''}`:'';
      dialog.querySelectorAll('[data-add-slot]').forEach(button=>{button.disabled=!revision||count>=32||saving||loading;});
      list.inert=saving||loading;
      save.disabled=saving||loading||!dirty();
      save.textContent=saving?'正在保存…':'保存'+names[scope]+'时段';
      dialog.querySelector('#schedule-close').disabled=saving;
      dialog.querySelector('#schedule-reload').disabled=saving||loading;
    }
    function promptEmpty() {
      if(!rows().length)list.innerHTML='<p class="schedule-empty">暂无时段。可以添加自定义时段或选取示例，修改后点击保存。</p>';
    }
    function error(message) {
      warning.hidden=false;
      warning.textContent=message;
    }
    async function close() {
      if(saving)return false;
      if(dirty()&&!await ask('放弃未保存的时段？','本次对时段的增删和编辑将丢失。','放弃修改',true))return false;
      finish();
      return true;
    }
    function finish() {
      dialog.close();
      dialog.remove();
      activeEditor=null;
    }
    async function load() {
      if(dirty()&&!await ask('重新读取时段？','将丢弃未保存的时段修改。','重新读取',true))return;
      loading=true;
      controls();
      if(!revision)list.innerHTML='<div class="loading-panel">读取时段…</div>';
      try {
        const data=await api(url);
        if(!dialog.isConnected)return;
        if(relation!==undefined && data.relation!==relation)throw new Error('联系人关系已变化，请关闭弹窗并重新读取。');
        revision=data.revision;
        list.replaceChildren(...data.schedules[scope].map(slot=>slotForm(slot,esc)));
        original=JSON.stringify(all());
        promptEmpty();
        showStatus(data);
        warning.hidden=true;
      } catch(err) {
        if(!revision)list.replaceChildren();
        error(err.message);
      } finally {loading=false;controls();}
    }
    function change() {warning.hidden=true;controls();}
    dialog.addEventListener('cancel',event=>{event.preventDefault();void close();});
    form.addEventListener('input',event=>{
      const row=event.target.closest('.schedule-slot');
      if(row)updateRow(row);
      change();
    });
    form.addEventListener('click',event=>{
      const button=event.target.closest('button');
      if(!button)return;
      if(button.id==='schedule-close')return void close();
      if(button.id==='schedule-reload')return void load();
      if(button.hasAttribute('data-remove-slot')){
        button.closest('details').remove();
        promptEmpty();change();
        form.querySelector('[data-add-slot=custom]').focus();
      }
      const key=button.dataset.addSlot;
      if(key&&revision&&rows().length<32){
        list.querySelector('.schedule-empty')?.remove();
        for(const other of rows())other.open=false;
        const row=slotForm({...examples[key],days:key==='class'?week.slice(0,5):week},esc);
        list.append(row);row.open=true;
        change();
        row.scrollIntoView({block:'nearest'});
        row.querySelector('[name=label]').focus({preventScroll:true});
      }
    });
    form.addEventListener('submit',async event=>{
      event.stopPropagation();event.preventDefault();
      if(saving||loading||!dirty())return;
      for(const row of rows()){
        const invalid=row.querySelector('input:invalid');
        if(invalid){row.open=true;invalid.reportValidity();return;}
      }
      const windows=all(), conflict=overlap(windows);
      if(conflict)return error(`「${conflict[0]}」与「${conflict[1]}」有重叠，请调整星期或时间。`);
      saving=true;
      controls();
      try {
        const data=await api(url,{method:'PUT',body:{scope,revision,windows}});
        if(!dialog.isConnected)return;
        showStatus(data);
        finish();
        toast(names[scope]+'时段已保存');
        void refresh();
      } catch(err) {error(err.message);}
      finally {saving=false;controls();}
    });
    activeEditor={dirty,close};
    root.append(dialog);
    dialog.showModal();
    void load();
  }
  root.addEventListener('click',event=>{
    const button=event.target.closest('[data-schedule]');
    if(button)void open(button.dataset.schedule,button);
  });
  void refresh();
  return refresh;
}
