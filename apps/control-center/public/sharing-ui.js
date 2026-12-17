const labels={draft:'待确认',queued:'等待发送',sending:'正在提交',blocked:'未发送',submitted:'已提交',unknown:'结果待核对',expired:'已失效',discarded:'已撤销',simulated:'模拟完成'};
const policyNames={off:'关闭',draft:'只生成草稿',auto:'自动发送'};
const sources={manual:'手写',model:'DSH',scheduled:'主动计划',reaction:'表情触发'};
const brief=t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
const pending=r=>['queued','sending'].includes(r.status);

async function readImage(file){
  if(!file?.size||file.size>4194304||!['image/png','image/jpeg','image/gif'].includes(file.type))
    throw new Error('请选择不超过 4 MB 的 PNG、JPEG 或 GIF。');
  const bitmap=await createImageBitmap(file).catch(()=>{throw new Error('无法解码这个图片文件。');});
  const w=bitmap.width,h=bitmap.height;
  try {
    if(w>8192||h>8192||w*h>24000000)throw new Error('图片超过 2400 万像素，请缩小后再试。');
    // Re-encode still photos locally to avoid transmitting EXIF coordinates.
    if(file.type!=='image/gif'){
      const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
      canvas.getContext('2d').drawImage(bitmap,0,0);
      file=await new Promise(resolve=>canvas.toBlob(resolve,file.type,.92));
    }
  } finally {bitmap.close();}
  if(!file||file.size>4194304)throw new Error('转码后超过 4 MB，请压缩图片。');
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);
    reader.onerror=()=>reject(new Error('图片读取失败。'));reader.readAsDataURL(file);
  });
}

export async function mountSharing(root,{api,esc,toast,ask,icon,route,data,peer,demo,setDraft}){
  const url=route+'/share', $=s=>root.querySelector(s), send=body=>api(url,{method:'POST',body:{...body,revision:data.revision}});
  let info,busy=false,timer;
  const button=(action,text,id='',cls='')=>`<button type="button" data-share="${action}" data-key="${id}" class="button small ${cls}">${text}</button>`;
  const pic=(id,label='所选素材')=>id?`<img src="${url}/${id}" alt="${esc(label)}" loading="lazy">`:'';
  const mediaOptions=id=>`<option value="">不配图</option>${info.media.map(m=>`<option value="${m.id}" ${id===m.id?'selected':''}>${m.kind==='sticker'?'表情包':'图片'} · ${esc(m.label)}</option>`).join('')}`;
  const seedName=s=>`${s.kind==='memory'?'记忆':'话题'} · ${esc(s.text)}`;
  function render(){
    const {media,drafts,seeds,enabled,plan}=info;
    root.innerHTML=`<section class="panel share-compose">
      <div class="panel-header"><h2>${icon('MessagesSquare')}给${esc(peer)}的分享</h2>
        <span class="badge ${enabled?'running':''}">${enabled?'已绑定私聊':'仅草稿'}</span></div>
      <form id="share-editor">
        <label class="field">想从哪件事聊起<select name="seed"><option value="">手写消息或只配图</option>${seeds.map(s=>`<option value="${s.id}">${seedName(s)}</option>`).join('')}</select></label>
        <label class="field">配图或表情包<select name="media">${mediaOptions()}</select></label>
        <div class="share-attachment"></div>
        <label class="field">消息内容<textarea name="text" maxlength="400" rows="3" placeholder="写一句想分享的话，也可以让 DSH 根据上面选的内容起草。"></textarea></label>
        <div class="action-row"><button class="button" value="compose">${icon('Zap')}${demo?'模拟起草':'DSH 起草'}</button>
          <button class="button primary" value="write">存为草稿</button></div>
      </form>
      <p class="caption">DSH 根据语气示例、选定的资料和图片描述起草，不读取图片内容或输入框里的文字。手写内容请用“存为草稿”。</p>
    </section>
    <section class="panel share-gallery">
      <div class="panel-header"><h2>${icon('Layers')}专属素材 <small>${media.length}/60</small></h2>${button('upload','添加素材','','primary')}</div>
      <p class="caption">仅当前联系人可用。支持 PNG、JPEG、GIF，每张最多 4 MB。微信将表情包作为图片发送。</p>
      <div class="share-assets">${media.map(m=>`<button data-share="detail" aria-label="查看素材 ${esc(m.label)}" data-key="${m.id}">${pic(m.id,m.label)}<strong>${esc(m.label)}</strong><small>${m.trigger_text?'已设触发语':m.tags?.approved?'已标注':m.tags?'待复核':m.kind==='image'?'图片':'表情包'} · ${m.uses} 次</small></button>`).join('')}</div>
      ${media.length?`<form id="share-recommend"><label class="field">按对话情境推荐素材<input name="context" required maxlength="600" placeholder="输入一句来信，在本机匹配已确认标签"></label><div class="action-row"><button class="button small">推荐素材</button>${enabled?'<button class="button small" value="latest" formnovalidate>匹配最近来信</button>':''}</div></form><div class="vision-results" aria-live="polite"></div>`:''}
      ${media.length?'':`<div class="share-placeholder">${icon('FolderOutput')}<strong>还没有素材</strong><span>加入你平常会发给这位朋友的图片或表情包。</span></div>`}
    </section>
    <section class="panel share-wide">
      <div class="panel-header"><h2>${icon('Activity')}主动分享计划</h2><div class="button-row">
      <span class="badge ${plan.mode==='off'?'':'running'}">${policyNames[plan.mode]}</span>
      ${plan.mode!=='off'?button('stop','关闭计划','','danger'):''}${button('plan','设置计划')}</div></div>
      <p class="caption">从已授权的话题和记忆轮换起草。只在 9–21 点、私聊安静至少 2 小时后检查，每次至少间隔 24 小时。对方没有新发言时，不连续自动分享。</p>
      ${plan.mode!=='off'?`<p class="subtitle">每 ${plan.period} 小时 · ${plan.seeds.length} 项素材来源 · ${plan.media?'固定配图':'文字开场'} · 间隔结束时间 ${brief(Math.max(plan.changed,plan.last_attempt)+Math.max(plan.period,info.behavior?.enough&&info.behavior?.period||0)*3600000)}</p>`:''}
      ${info.behavior?.enough&&info.behavior.period?`<p class="caption">行为模型限制 · 实际间隔不低于 ${Math.max(info.behavior.period,plan.period)} 小时${info.behavior.hours?.length?'，仅在 '+info.behavior.hours.join('、')+' 点时段检查':''}。</p>`:''}
      ${plan.notice?`<p class="subtitle">${esc(plan.notice)}</p>`:''}
      ${!enabled?'<p class="notice">在“预览与启用”中先绑定双方账号。发送还需要对应桥接在线、已开启全局自动回复和有效的私聊记录。</p>':''}
    </section>
    <section class="panel share-wide"><div class="panel-header"><h2>待确认的草稿</h2>${button('reload','刷新')}</div>
      ${drafts.map(row=>`<article class="share-row">${pic(row.media)}<div><small>${sources[row.origin]} · ${brief(row.updated)}</small>
        <p>${esc(row.body||'仅发送图片')}</p></div><div class="action-row">${button('discard','丢弃',row.id,'link')}
        ${enabled?button('review','核对并发送',row.id,'primary'):''}</div></article>`).join('')||'<p class="caption">还没有草稿。可以手写，也可以从记忆或配图起草。</p>'}
    </section>
    <section class="panel share-wide"><h2>最近投递</h2><div id="share-recent">${history()}</div></section>
    <dialog class="memory-dialog share-dialog" aria-labelledby="share-title"></dialog>`;
    watch();
  }
  function history(){
    return info.records.map(row=>`<article class="share-row"><div><strong>${sources[row.origin]} · ${labels[row.status]}</strong>
      <small> ${brief(row.updated)}</small><p>${esc(row.note||row.body||'图片消息')}</p></div>
      ${row.status==='queued'?button('discard','取消发送',row.id):''}</article>`).join('')||'<p class="subtitle">暂无发送记录。</p>';
  }
  function watch(){
    clearTimeout(timer);
    if(!info.records.some(pending))return;
    timer=setTimeout(async()=>{
      if(!root.isConnected)return;
      try{
        const updated=await api(url);
        if(!root.isConnected)return;
        info.records=updated.records;$('#share-recent').innerHTML=history();watch();
      }catch(e){toast(e.message,true);}
    },2500);
  }
  async function load(clear=false){
    const edit=$('#share-editor');
    const fields=edit&&!clear?Object.fromEntries(new FormData(edit)):null;
    info=await api(url);
    if(!root.isConnected)return;
    if(info.revision!==data.revision)throw new Error('当前联系人资料已变化，请刷新记忆库。');
    render();
    if(fields){
      const next=$('#share-editor');
      for(const name of ['text','media','seed']) next.elements[name].value=fields[name];
      next.querySelector('.share-attachment').innerHTML=pic(next.elements.media.value);
    }
    setDraft(Boolean(fields?.text));
  }
  function dialog(title,body){
    const box=$('dialog');
    box.innerHTML=`<div class="panel-header"><h2 id="share-title">${esc(title)}</h2>${button('close',icon('X')+'关闭','','link')}</div>${body}<p role="alert"></p>`;
    box.showModal();
  }
  function planDialog(){
    if(!info.enabled)throw new Error('请先在“预览与启用”中确认私聊身份。');
    if(!info.seeds.length)throw new Error('请先在记忆库中确认一条长期记忆或常聊话题。');
    const plan=info.plan;
    dialog('主动分享计划',`<form id="share-plan"><label class="field">目标私聊 <strong>${esc(data.live.account)} → ${esc(data.live.peer)}</strong></label>
      <div class="editor-grid"><label class="field">发送方式<select name="mode">
        <option value="draft">只生成草稿</option><option value="auto" ${plan.mode==='auto'?'selected':''}>自动发送</option></select></label>
        <label class="field">最短间隔<select name="period">${[24,48,72,168].map(h=>`<option value="${h}" ${plan.period===h?'selected':''}>${h} 小时</option>`).join('')}</select></label></div>
      <fieldset><legend>允许主动提起的内容（最多 20 项）</legend>
      ${info.seeds.map(s=>`<label class="check-field"><input type="checkbox" name="seeds" value="${s.id}" ${plan.seeds.includes(s.id)?'checked':''}>${seedName(s)}</label>`).join('')}</fieldset>
      <label class="field">固定配图（每次使用同一张）<select name="media">${mediaOptions(plan.media)}</select></label><div class="share-attachment">${pic(plan.media)}</div>
      <p class="notice warning">控制台和桥接须在线，且总开关已开启。到时会调用 DSH，可能消耗额度。自动发送无需逐条确认。更新资料会清除计划。</p>
      <label class="check-field"><input type="checkbox" required>已核对收件人和授权范围</label>
      <button class="button primary">保存计划</button></form>`);
  }
  function openDraft(row){
    dialog(demo?'模拟发送':'发送前核对',`<form id="share-send" data-key="${row.id}">
      <p>${esc(peer)} · ${esc(data.live.platform)}<br>${esc(data.live.account)} → ${esc(data.live.peer)}</p>
      <label class="field">消息内容<textarea name="text" maxlength="400" rows="4">${esc(row.body)}</textarea></label>
      <label class="field">配图<select name="media">${mediaOptions(row.media)}</select></label>
      <div class="share-attachment">${pic(row.media)}</div>
      <p class="caption">确认后立即入队，45 秒内未开始会失效。结果不明时请检查客户端，避免重复发送。</p>
      <label class="check-field"><input type="checkbox" required>我已核对收件人、文字和图片</label>
      <button class="button primary">${demo?'确认模拟':'确认发送'}</button></form>`);
  }
  function visionForm(m) {
    const v=m.tags?.info||{};
    const controls=[['meaning','含义'],['emotion','情绪与语气'],['usage','适合的场景'],['audience','适用关系'],['avoid','不适合的场景']];
    const fields=controls.map(([key,label])=>`<label class="field">${label}<input name="${key}" required maxlength="120" value="${esc(v[key])}"></label>`).join('');
    return `<details class="vision-tags" ${m.tags?'open':''}><summary>语义与场景 · ${m.tags?.approved?'已确认':m.tags?'待审核':'未标注'}</summary>
      ${!m.tags?`<form id="share-vision" data-key="${m.id}">
        <label class="field">图像识别服务<select name="source"><option value="ollama">本机 Ollama</option><option value="api">分析设置中的兼容 API</option></select></label>
        <label class="field">Ollama 视觉模型名<input name="model" maxlength="100" placeholder="已安装模型的名称，使用 API 时留空"></label>
        <p class="caption">${demo?'演示只返回模拟标签，不调用视觉模型。':'只发送本图和标注说明。兼容 API 可能在云端处理。GIF 动图部分帧可能未被识别。也可以直接在下面手工标注。'}</p>
        <label class="check-field"><input type="checkbox" required>确认将本图交给所选服务处理</label>
        <button class="button primary">${demo?'模拟图片识别':'识别这张图'}</button></form>`:''}
      <form id="share-label" data-key="${m.id}"><div class="editor-grid">${fields}</div>
        <label class="field">来信关键词（用逗号分隔）<input name="keywords" required value="${esc(v.keywords?.join('，'))}"></label>
        <label class="check-field"><input type="checkbox" name="standalone" ${v.standalone?'checked':''}>适合只发一张表情</label>
        <p class="caption">确认后才用于本机推荐和起草参考。不会自动添加触发规则。</p>
        <div class="action-row">${m.tags?.approved?'<button class="button" value="pause">暂停推荐</button>':''}<button class="button primary" value="approve">确认标注</button></div>
      </form></details>`;
  }
  function openAsset(m){
    dialog(m.label,`<div class="share-attachment">${pic(m.id,m.label)}</div>${visionForm(m)}
      ${m.kind==='sticker'?`<form id="share-reaction" data-key="${m.id}">
        <label class="field">表情触发语<input name="trigger" maxlength="32" value="${esc(m.trigger_text)}" placeholder="留空关闭，整句匹配"></label>
        <p class="caption">这位好友新发的文字完全匹配时自动补发此图。每位联系人 30 分钟内最多一张，不取代原有文字回复。要求私聊已启用和自动回复开启。</p>
        <label class="check-field"><input name="agree" type="checkbox">允许对当前联系人自动发送这张表情包</label>
        <button class="button">保存规则</button>
      </form>`:''}
      <div class="form-footer">${button('archive','移出素材库',m.id,'danger')}${button('choose','选作配图',m.id,'primary')}</div>`);
  }
  function upload(){
    dialog('添加专属素材',`<form id="share-upload">
      <label class="field">图片文件<input type="file" required name="file" accept="image/png,image/jpeg,image/gif"></label>
      <label class="field">素材类型<select name="kind"><option value="image">图片</option><option value="sticker">表情包</option></select></label>
      <label class="field">描述<input name="label" required maxlength="60" placeholder="例如，猫猫点头表示赞同"></label>
      <p class="caption">上传后只保存在这位联系人的本机素材库。请检查图片隐私，GIF 保留原文件。</p>
      <button class="button primary">加入素材库</button></form>`);
  }
  async function act(action,key){
    if(action==='close')return $('dialog').close();
    if(action==='plan')return planDialog();
    if(action==='upload')return upload();
    if(action==='review')return openDraft(info.drafts.find(d=>d.id===key));
    if(action==='detail')return openAsset(info.media.find(m=>m.id===key));
    if(action==='choose'){
      if($('dialog').open)$('dialog').close();const field=$('#share-editor select[name=media]');
      field.value=key;field.dispatchEvent(new Event('change',{bubbles:true}));field.focus();return;
    }
    if(action==='archive'){
      $('dialog').close();
      if(!await ask('移出这张素材？','将停用它的触发规则、相关草稿和计划，保留本机存档。','移出',true))return;
      await send({action,media:key});
    }
    if(action==='stop')await send({action:'plan',mode:'off'});
    if(action==='discard')await send({action,id:key});
    await load();
  }
  async function submit(form,submitter){
    const fd=new FormData(form), input=Object.fromEntries(fd);
    let result;
    if(form.id==='share-vision'||form.id==='share-label'){
      const m=info.media.find(asset=>asset.id===form.dataset.key);
      const args={media:m.id,labelRevision:m.tags?.revision||0};
      if(form.id==='share-vision') {
        const tags=await send({...args,action:'vision',confirm:true,source:input.source,model:input.model.trim()});
        if(!root.isConnected)return;
        m.tags=tags;
        if($('dialog').open)$('dialog').close();
        openAsset(m);return;
      }
      const detail={...input,keywords:input.keywords.split(/[,，\n]/).map(s=>s.trim()).filter(Boolean),standalone:fd.has('standalone')};
      result=await send({...args,action:'label',info:detail,approve:submitter?.value==='approve'});
    }
    if(form.id==='share-recommend'){
      const {matches}=await send(submitter?.value==='latest'?{action:'latest'}:{action:'recommend',context:input.context});
      if(!root.isConnected)return;
      $('.vision-results').innerHTML=matches.map(row=>{
        const m=info.media.find(item=>item.id===row.media);if(!m)return '';
        return `<article class="share-row">${pic(row.media,m.label)}<div><strong>${esc(m.label)}</strong><small>${esc(row.hits.join('、'))} · ${row.standalone?'可考虑单发表情':'建议先用文字回应'}</small><small>${esc(m.tags?.info.usage)} · 避免 ${esc(m.tags?.info.avoid)}</small></div>${button('choose','选用',m.id)}</article>`;
      }).join('')||'<p class="caption">暂无合适的素材。请先点击图片确认标签，或换一种表述。</p>';
      return;
    }
    if(form.id==='share-upload'){
      const content=await readImage(input.file);
      result=await send({action:'upload',content,kind:input.kind,label:input.label});
    }
    if(form.id==='share-editor'){
      const action=submitter?.value||'write';
      if(action==='compose'&&!demo&&!await ask('用 DSH 起草？','所选素材描述、记忆及语气参考将交给 DSH 桌面所选模型，可能经由云端处理。不会自动发送。','生成草稿'))return;
      result=await send({action,...input});
      if(result.skipped)return toast('DSH 判断暂不适合分享，未生成草稿。');
    }
    if(form.id==='share-send')result=await send({action:'send',id:form.dataset.key,...input,account:data.live.account,peer:data.live.peer,confirm:true});
    if(form.id==='share-reaction')result=await send({action:'reaction',trigger:input.trigger,confirm:!!input.agree,media:form.dataset.key});
    if(form.id==='share-plan')result=await send({action:'plan',mode:input.mode,period:Number(input.period),seeds:fd.getAll('seeds'),media:input.media,confirm:true});
    if(!root.isConnected)return;
    toast(result.status==='queued'?'已入队，请查看最近投递':result.status==='draft'?'已保存到下方的待确认草稿':result.status==='simulated'?'演示完成，没有真实发送':'已保存');
    await load(form.id==='share-editor'&&(submitter?.value==='write'||!input.text));
  }
  async function safe(fn,control){
    if(busy)return;
    busy=true;
    const original=control?.textContent;
    if(control){control.disabled=true;if(control.value==='compose')control.textContent='正在起草…';}
    try{await fn();}
    catch(err){const box=$('dialog[open] [role=alert]');if(box)box.textContent=err.message;else toast(err.message,true);}
    finally{busy=false;if(control?.isConnected){control.disabled=false;if(control.value==='compose')control.textContent=original;}}
  }
  root.addEventListener('submit',e=>{e.preventDefault();e.stopPropagation();void safe(()=>submit(e.target,e.submitter),e.submitter);});
  root.addEventListener('click',e=>{
    const b=e.target.closest('[data-share]');if(!b)return;
    void safe(()=>act(b.dataset.share,b.dataset.key),b);
  });
  root.addEventListener('change',e=>{
    if(e.target.name==='media')e.target.form.querySelector('.share-attachment').innerHTML=pic(e.target.value);
  });
  root.addEventListener('input',e=>{if(e.target.form?.id==='share-editor')setDraft(!!$('#share-editor textarea').value);});
  root.innerHTML='<div class="loading-panel"><span class="spinner"></span>读取素材与草稿</div>';
  try{await load();}catch(error){root.innerHTML=`<div class="notice error">${esc(error.message)} ${button('reload','重新读取')}</div>`;}
}
