let api, toast, esc, root, onSubmitted;
const S = { qq: { contacts: [] }, wx: { accounts: [], contacts: [] }, forms: {}, jobs: [], loading: false };
const statuses = { pending: '等待中', queued: '排队中', running: '处理中', finalizing: '正在清理临时缓存', cancelling: '正在取消', completed: '已完成', cancelled: '已取消', failed: '未完成', interrupted: '进程已中断' };
const terminal = value => ['completed', 'cancelled', 'failed', 'interrupted'].includes(value);
function selectContacts(rows, idKey = 'id') { return '<option value="">请选择会话</option>' + rows.map(row => `<option value="${esc(row[idKey])}">${esc(row.name || row.username)}${row.chatType === 2 || row.is_group ? ' · 群聊' : ''}</option>`).join(''); }
function media(channel) {
  return `<div class="export-checks">${[['image','图片'],['audio','语音'],['video','视频'],['file','文件']].map(([key,label]) => `<label><input type="checkbox" name="${key}" checked> ${label}</label>`).join('')}${channel === 'wechat' ? '<label><input type="checkbox" name="transcribeVoices"> 语音本地转文字</label>' : ''}</div>`;
}
function remember() {
  if (!root) return;
  for (const form of root.querySelectorAll('form')) S.forms[form.id] = Object.fromEntries([...form.elements].filter(e => e.name).map(e => [e.name, e.type === 'checkbox' ? e.checked : e.value]));
}
function restore() {
  for (const form of root.querySelectorAll('form')) for (const element of form.elements) if (element.name && S.forms[form.id]?.[element.name] !== undefined) {
    if (element.type === 'checkbox') element.checked = S.forms[form.id][element.name]; else element.value = S.forms[form.id][element.name];
  }
}
function render() {
  if (!root?.isConnected) return;
  remember();
  root.innerHTML = `<div class="export-columns"><form id="qq-export-form" class="panel"><div class="panel-header"><h3>QQ 对话导出</h3><button type="button" class="button small" data-export-action="qq-list">读取 QQ 联系人</button></div><p class="readiness">${esc(S.qq.account ? '当前提取账号：' + S.qq.account : '先启动实时提取器，并在其 QQ 窗口登录。')}</p>${S.qq.error ? `<p class="notice warning">${esc(S.qq.error)}</p>` : ''}<div class="editor-grid"><div class="field wide"><label for="qq-export-contact">选择好友或群聊</label><select id="qq-export-contact" name="contactId" required>${selectContacts(S.qq.contacts)}</select></div><div class="field wide"><label for="qq-export-format">导出格式</label><select id="qq-export-format" name="format"><option>JSON</option><option>TXT</option><option>HTML</option><option value="EXCEL">Excel</option><option value="STREAMING_JSONL">完整 JSONL 分片目录</option><option value="STREAMING_ZIP">HTML 与媒体 ZIP</option></select></div><div class="field"><label for="qq-start">开始时间（留空为全部）</label><input id="qq-start" name="startTime" type="datetime-local"></div><div class="field"><label for="qq-end">结束时间</label><input id="qq-end" name="endTime" type="datetime-local"></div></div><p class="caption">一并下载的媒体</p>${media('qq')}<label class="check-field"><input type="checkbox" name="includeRecalled"> 包含可读取的撤回消息</label><div class="form-footer"><span>导出保存在 Studio 的 QQ 导出目录。</span><button class="button primary" type="submit">创建 QQ 导出</button></div></form>
    <form id="wechat-export-form" class="panel"><div class="panel-header"><h3>微信对话导出</h3><button type="button" class="button small" data-export-action="wx-accounts">读取本机账号</button></div>${S.wx.error ? `<p class="notice warning">${esc(S.wx.error)}</p>` : ''}<div class="field"><label for="wechat-export-account">微信账号</label><select id="wechat-export-account" name="accountIndex"><option value="">请选择账号</option>${S.wx.accounts.map((row,i) => `<option value="${i}">${esc(row.wxid || row.account)} · ${esc(row.account)}</option>`).join('')}</select></div><div class="form-footer compact"><span>会核对实际连接的账号，防止串号。</span><button type="button" class="button small" data-export-action="wx-list">读取此账号会话</button></div><div class="field"><label for="wechat-export-contact">选择要导出的会话</label><select id="wechat-export-contact" name="contactId" required>${selectContacts(S.wx.contacts,'username')}</select></div><p class="caption">导出媒体选项</p>${media('wechat')}<p class="readiness">${S.wx.localAsr === false ? '本地语音模型尚未就绪，转文字暂不可用。' : '语音识别使用本机模型。导出包含 JSON、TXT 与 Markdown。'}</p><div class="form-footer"><span>每次写入新的任务目录，保留已有记录。</span><button class="button primary" type="submit">创建微信导出</button></div></form></div><div id="export-jobs" class="panel export-jobs"></div>`;
  restore(); renderJobs();
}
function renderJobs() {
  const container = root?.querySelector('#export-jobs'); if (!container) return;
  const content = `<div class="panel-header"><h3>导出任务</h3><button class="button small" data-export-action="refresh" type="button">刷新任务</button></div>${S.jobs.length ? S.jobs.map(job => `<article class="export-job"><div class="panel-header"><strong>${job.channel === 'qq' ? 'QQ' : '微信'} · ${esc(job.contactName || job.format || '聊天导出')}</strong><span class="badge ${job.status === 'completed' ? 'running' : ''}">${esc(statuses[job.status] || job.status)}</span></div>${Number.isFinite(job.progress) ? `<progress max="100" value="${Math.max(0, Math.min(100, job.progress))}" aria-label="导出进度"></progress>` : ''}<p class="readiness">${esc(job.message || '')}</p>${job.connectionNotice ? `<p class="notice warning">${esc(job.connectionNotice)}</p>` : ''}${job.result?.sensitive_cache_cleanup === false ? '<p class="notice warning">导出文件已保留，但临时敏感缓存尚未完全清理，请在本机查看工具日志。</p>' : ''}<div class="action-row">${!terminal(job.status) ? `<button class="button small" type="button" data-export-action="cancel" data-export-id="${esc(job.id)}">取消任务</button>` : ''}${job.outputDir ? `<button class="button small" type="button" data-export-action="open" data-export-id="${esc(job.id)}">打开输出目录 ↗</button>` : ''}<small>${esc(job.createdAt ? new Date(job.createdAt).toLocaleString('zh-CN') : '')}</small></div></article>`).join('') : '<div class="empty">尚未通过统一页面创建导出任务。</div>'}`;
  if (container.dataset.rendered && S.lastJobs === content) return;
  container.innerHTML = content; container.dataset.rendered = 'true'; S.lastJobs = content;
}
async function refresh() {
  if (!root?.isConnected || S.loading) return;
  S.loading = true;
  try { S.jobs = (await api('/api/exports/jobs')).jobs || []; renderJobs(); }
  catch (error) { const target = root.querySelector('#export-jobs'); if (target) { delete target.dataset.rendered; target.innerHTML = `<div class="notice warning">${esc(error.message)}</div>`; } }
  finally { S.loading = false; }
}
async function action(button) {
  const name = button.dataset.exportAction; button.disabled = true;
  try {
    remember();
    if (name === 'qq-list') {
      const next = await api('/api/exports/qq/contacts');
      if (!button.isConnected) return;
      if (next.account !== S.qq.account) root.querySelector('#qq-export-contact').value = '';
      S.qq = { ...next, error: '' }; render(); if (S.qq.hasMore) toast('联系人较多，已读取当前页；其余可在原导出页面选择。'); }
    if (name === 'wx-accounts') {
      const data = await api('/api/exports/wechat/accounts');
      if (!button.isConnected) return;
      // The ordering of account directories can change between scans.
      S.wx = { ...data, contacts: [], loadedAccount: '', error: '' };
      root.querySelector('#wechat-export-account').value = '';
      root.querySelector('#wechat-export-contact').value = '';
      render();
    }
    if (name === 'wx-list') {
      const selected = S.wx.accounts[Number(S.forms['wechat-export-form']?.accountIndex)];
      if (!selected || S.forms['wechat-export-form']?.accountIndex === '') throw new Error('请先选择微信账号。');
      const result = await api('/api/exports/wechat/contacts', { method: 'POST', body: { account: selected.account, dbDir: selected.dbDir } });
      if (!button.isConnected || selected !== S.wx.accounts[S.forms['wechat-export-form'].accountIndex]) return;
      S.wx.contacts = result.contacts; S.wx.loadedAccount = selected.account + ':' + selected.dbDir; S.wx.error = ''; render();
    }
    if (name === 'cancel') { await api('/api/exports/jobs/' + button.dataset.exportId + '/cancel', { method: 'POST', body: {} }); toast('已请求取消，等待当前步骤结束和缓存清理'); await refresh(); }
    if (name === 'open') await api('/api/exports/jobs/' + button.dataset.exportId + '/open', { method: 'POST', body: {} });
    if (name === 'refresh') await refresh();
  } catch (error) {
    if (name === 'qq-list') S.qq.error = error.message;
    if (name.startsWith('wx-')) S.wx.error = error.message;
    render(); toast(error.message, true);
  } finally { if (button.isConnected) button.disabled = false; }
}
async function submit(form) {
  remember(); const values = S.forms[form.id], channel = form.id === 'qq-export-form' ? 'qq' : 'wechat';
  const button = form.querySelector('[type=submit]'); button.disabled = true;
  try {
    const body = { channel, contactId: values.contactId, media: Object.fromEntries(['image','audio','video','file'].map(key => [key, values[key] === true])) };
    if (channel === 'qq') {
      Object.assign(body, { account: S.qq.account, format: values.format, includeRecalled: values.includeRecalled === true });
      for (const name of ['startTime','endTime']) if (values[name]) body[name] = Math.floor(new Date(values[name]).getTime()/1000);
    } else {
      const selected = S.wx.accounts[Number(values.accountIndex)];
      if (!values.accountIndex || !selected || selected.account + ':' + selected.dbDir !== S.wx.loadedAccount) throw new Error('微信账号已变化，请重新读取此账号会话。');
      Object.assign(body, { account: selected.account, dbDir: selected.dbDir, transcribeVoices: values.transcribeVoices === true });
    }
    if (body.startTime && body.endTime && body.startTime > body.endTime) throw new Error('结束时间不能早于开始时间。');
    await api('/api/exports/jobs', { method: 'POST', body });
    if (form.isConnected && root.dataset.channel === channel) onSubmitted();
    toast('已提交导出，可在导出任务中查看进度'); await refresh();
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
}
export function mountExports(element, dependencies) {
  if (!element) return;
  remember(); root = element; ({ api, toast, esc, onSubmitted } = dependencies); render(); void refresh();
  root.addEventListener('click', event => { const button = event.target.closest('[data-export-action]'); if (button) void action(button); });
  root.addEventListener('submit', event => { event.preventDefault(); void submit(event.target); });
  root.addEventListener('change', event => {
    remember();
    if (event.target.name === 'accountIndex') { S.wx.contacts = []; S.wx.loadedAccount = ''; S.forms['wechat-export-form'].contactId = ''; render(); }
  });
}
setInterval(() => { if (!document.hidden) void refresh(); }, 2200);
