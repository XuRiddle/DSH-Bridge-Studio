import { mountExports } from './exports-ui.js';
const main = document.getElementById('main');
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
const clone = value => JSON.parse(JSON.stringify(value));
const pageNames = { overview: '总览', 'qq-main': 'QQ 大号代聊', 'qq-small': 'QQ 小号助手', snowluma: 'SnowLuma', wechat: '微信个人号', weixin: '微信机器人', logs: '运行日志', tools: '导出与个人 Prompt' };
const state = { page: 'overview', status: null, selected: new Set(), selectionLoaded: false, loadingStatus: false, document: null, draft: null, tab: 'common', role: null, roleDocument: null, pollingQr: null };
try { const saved = JSON.parse(localStorage.getItem('bridge-selected') || 'null'); if (Array.isArray(saved)) { state.selected = new Set(saved); state.selectionLoaded = true; } } catch {}
async function api(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options, headers: { 'content-type': 'application/json', 'x-control-request': '1', ...options.headers }, ...(options.body && typeof options.body !== 'string' ? { body: JSON.stringify(options.body) } : {}) });
  const value = await response.json().catch(() => ({ error: '服务器返回了无效响应。' }));
  if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`);
  return value;
}
function toast(message, error = false) {
  const item = document.createElement('div'); item.className = `toast${error ? ' error' : ''}`; item.textContent = message;
  document.getElementById('toast-region').append(item); setTimeout(() => item.remove(), 6500);
}
const busy = () => state.status?.jobs?.some(job => job.state === 'running');
const service = id => state.status?.services?.find(item => item.id === id);
const badge = item => `<span class="badge ${esc(item.state)}">${esc(({ running: '运行中', stopped: '未启动', starting: '连接中', 'needs-config': '待配置', failed: '异常' })[item.state] || item.state)}</span>`;
function nativeLink(url, label) { return /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(url || '') ? `<a class="button small" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)} ↗</a>` : ''; }
function heading(title, subtitle, actions = '') { return `${state.status?.demo ? '<div class="demo-banner">离线演示模式 · 所有账号、配置和进程均为模拟数据，不会启动真实桥接。</div>' : ''}<div class="page-heading"><div><p class="eyebrow">YOUR LOCAL BRIDGE WORKSPACE</p><h1>${esc(title)}</h1><p class="subtitle">${esc(subtitle)}</p></div><div class="top-actions">${actions}</div></div>`; }
function failure(error, retry = 'reload-page') { main.innerHTML = heading(pageNames[state.page], '本机管理服务暂时不可用') + `<div class="panel"><div class="notice error">${esc(error.message)}</div><div class="error-actions button-row"><button class="button" data-action="${retry}">重新读取</button>${state.page === 'wechat' ? '<button class="button" data-tool="wechat-config">打开本机配置文件</button>' : ''}</div></div>`; }
function jobsHtml() {
  const jobs = state.status?.jobs || [], latest = jobs[jobs.length - 1];
  if (!latest) return '';
  return `<div class="job-panel"><h3>${latest.state === 'running' ? '<span class="spinner"></span>' : ''}${esc(latest.label)} · ${esc(({ running: '处理中', done: '已完成', failed: '未完成', partial: '部分完成' })[latest.state] || latest.state)}</h3><p>${esc(latest.detail)}</p>${(latest.results || []).map(item => `<div class="job-result ${item.ok ? '' : 'error'}">${item.ok ? '✓' : '○'} ${esc(service(item.id)?.name || item.id)} — ${esc(item.error || item.detail || '已处理')}</div>`).join('')}</div>`;
}
function overview() {
  const focused = document.activeElement?.closest('#main') ? document.activeElement : null;
  const focusSelector = focused?.dataset.selectService ? `[data-select-service="${focused.dataset.selectService}"]` : focused?.dataset.action ? `[data-action="${focused.dataset.action}"]${focused.dataset.service ? `[data-service="${focused.dataset.service}"]` : ''}` : null;
  const services = state.status?.services || [], running = services.filter(item => item.state === 'running').length, attention = services.filter(item => ['needs-config', 'starting', 'failed'].includes(item.state)).length;
  main.innerHTML = heading('通讯桥接控制台', '把 QQ、微信与 DSH 放在一个工作台，按你的节奏启停和配置。', `<button class="button" data-action="stop-all" ${busy() ? 'disabled' : ''}>□ 停止桥接</button><button class="button primary" data-action="start-all" ${busy() ? 'disabled' : ''}>▶ 一键启动</button>`)
    + jobsHtml() + `<div class="stats-grid"><div class="stat-card"><div><div class="stat-label">服务运行中</div><div class="stat-value">${running}<small>/ ${services.length}</small></div></div><span class="stat-icon">↗</span></div><div class="stat-card"><div><div class="stat-label">需要处理</div><div class="stat-value">${attention}<small>项</small></div></div><span class="stat-icon">◷</span></div><div class="stat-card"><div><div class="stat-label">一键启动范围</div><div class="stat-value">${state.selected.size}<small>个服务</small></div></div><span class="stat-icon">◫</span></div></div>`
    + `<div class="section-heading"><h2>桥接服务</h2><span class="caption">勾选服务，按依赖顺序启动 <span class="footer-separator">·</span> <button class="button link" data-action="select-all">全选</button></span></div><div class="services-grid">`
    + services.map(item => `<article class="service-card"><div class="service-top"><span class="service-logo ${item.id}">${esc(({ dsh: 'D', snowluma: 'S', 'qq-main': 'QQ', 'qq-small': 'QQ', 'wechat-personal': '微' })[item.id])}</span>${badge(item)}</div><h3>${esc(item.name)}</h3><p class="service-description">${esc(item.description)}</p><p class="service-meta ${item.state === 'running' ? 'good' : ''}"><span class="dot"></span>${esc(item.operation ? item.operation === 'starting' ? '正在启动…' : '正在停止…' : item.detail)}</p><div class="service-actions"><label class="select-service"><input type="checkbox" data-select-service="${item.id}" ${state.selected.has(item.id) ? 'checked' : ''}>纳入一键启动</label><button class="button small" data-action="${item.state === 'running' || item.state === 'starting' ? 'stop-service' : 'start-service'}" data-service="${item.id}" ${(item.id === 'dsh' && item.state !== 'stopped') || item.operation || busy() || (!item.canStart && item.state === 'needs-config') ? 'disabled' : ''}>${item.state === 'running' || item.state === 'starting' ? item.id === 'dsh' ? '基础服务' : '停止' : '启动'}</button><button class="button link" data-nav="${item.id === 'wechat-personal' ? 'wechat' : item.id === 'dsh' ? 'weixin' : item.id}">管理 →</button></div></article>`).join('')
    + `<article class="service-card tool-card"><div class="service-top"><span class="service-logo weixin">↗</span><span class="badge">DSH 插件</span></div><h3>微信机器人入口</h3><p class="service-description">扫码绑定，在手机微信中远程使用 DSH。</p><p class="service-meta"><span class="dot"></span>随 DSH 加载，无需单独启动进程</p><div class="service-actions"><button class="button small" data-nav="weixin">连接与设置 →</button><button class="button link" data-nav="tools">导出工具 →</button></div></article></div>`
    + `<div class="lower-grid"><section class="panel"><div class="panel-header"><h2>最近动态</h2><button class="button link" data-nav="logs">查看日志 →</button></div>${eventsHtml()}</section><section class="panel"><div class="panel-header"><h2>启动顺序</h2><span class="caption">已有实例会自动复用</span></div><div class="flow"><span class="flow-number">1</span><div>DeepSeek Harness<small>基础服务及微信机器人插件</small></div></div><div class="flow"><span class="flow-number">2</span><div>SnowLuma → QQ 双账号桥接<small>首次接入仍需本人确认 QQ 登录</small></div></div><div class="flow"><span class="flow-number">3</span><div>微信个人号代聊<small>账号、联系人与受限通道就绪后启动</small></div></div></section></div>`
    + `<div class="notice">启动不会重复创建已运行的实例。停止桥接会按顺序关闭微信代聊、QQBridge 和 SnowLuma，DSH 与 QQ/微信客户端继续保留。</div>`;
  if (focusSelector) main.querySelector(focusSelector)?.focus({ preventScroll: true });
}
function eventsHtml() { const rows = (state.status?.events || []).slice(-5).reverse(); return rows.length ? rows.map(item => `<div class="event ${item.level}"><time>${new Date(item.time).toLocaleTimeString('zh-CN', { hour12: false })}</time><span class="event-dot"></span><span>${esc(item.message)}</span></div>`).join('') : '<div class="empty">还没有启停记录，服务变化将在这里显示。</div>'; }
async function refresh(force = false) {
  if (state.loadingStatus) return;
  state.loadingStatus = true;
  try {
    const previousTools = JSON.stringify({ tools: state.status?.tools, jobs: state.status?.jobs });
    state.status = await api('/api/status' + (force ? '?refresh=1' : ''));
    if (!state.selectionLoaded) { state.selected = new Set(state.status.services.filter(item => item.canStart).map(item => item.id)); state.selectionLoaded = true; }
    document.getElementById('last-updated').textContent = `最近更新 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
    renderHandoff();
    if (state.page === 'overview') overview();
    if (state.page === 'tools' && (force || previousTools !== JSON.stringify({ tools: state.status.tools, jobs: state.status.jobs }))) toolsPage();
  } catch (error) { if (!state.status) failure(error, 'refresh'); else if (force) toast(error.message, true); }
  finally { state.loadingStatus = false; }
}
const get = (object, key) => key.split('.').reduce((value, field) => value?.[field], object);
function set(object, key, value) { const names = key.split('.'); if (names.some(name => ['__proto__', 'constructor', 'prototype'].includes(name))) throw new Error('字段名称无效。'); let target = object; for (const name of names.slice(0, -1)) target = target[name] ||= {}; target[names[names.length - 1]] = value; }
function field(label, key, options = {}) {
  const value = get(state.draft, key), wide = options.wide ? ' wide' : '', id = `field-${key.replaceAll('.', '-')}`;
  if (options.check) return `<label class="check-field"><input type="checkbox" data-field="${key}" data-kind="check" ${value ? 'checked' : ''}>${esc(label)}</label>`;
  const attrs = `id="${id}" data-field="${key}" data-kind="${options.list ? 'list' : options.number ? 'number' : 'text'}" ${options.readonly ? 'readonly' : ''}`;
  return `<div class="field${wide}"><label for="${id}">${esc(label)}</label>${options.list || options.area ? `<textarea ${attrs} ${options.rows ? `rows="${options.rows}"` : ''}>${esc(Array.isArray(value) ? value.join('\n') : value || '')}</textarea>` : options.select ? `<select ${attrs}>${options.select.map(item => `<option value="${esc(item)}" ${String(value) === String(item) ? 'selected' : ''}>${esc(item || '跟随默认')}</option>`).join('')}</select>` : `<input ${attrs} type="${options.number ? 'number' : 'text'}" value="${esc(value ?? '')}" placeholder="${esc(options.placeholder || '')}" ${options.min !== undefined ? `min="${options.min}"` : ''}>`}${options.help ? `<small>${esc(options.help)}</small>` : ''}</div>`;
}
function tabs(items) { return `<div class="tabs" role="tablist">${items.map(([id, label]) => `<button class="tab ${state.tab === id ? 'active' : ''}" role="tab" aria-selected="${state.tab === id}" data-tab="${id}">${esc(label)}</button>`).join('')}</div>`; }
function formFooter(message = '配置修改后需点击保存；连接参数可能需要重启对应桥接。') { return `<div class="form-footer"><p>${esc(message)}</p><div class="button-row"><button class="button" data-action="reload-config">重新读取</button><button class="button primary" data-action="save-config">保存修改</button></div></div><div id="save-result" class="inline-status" aria-live="polite"></div>`; }
async function loadDocument(id) { state.document = await api('/api/config/' + id); state.draft = clone(state.document.value); }
function rawEditor() { return `<div class="field"><label for="raw-config">完整参数 · JSON 编辑</label><textarea id="raw-config" class="code-editor" spellcheck="false">${esc(JSON.stringify(state.draft, null, 2))}</textarea><small>凭据显示为掩码并保留在后端。保存会检查版本并备份，避免覆盖其他窗口的新修改。</small></div>`; }
async function qqPage(id, loading = true) {
  if (loading) { main.innerHTML = heading(pageNames[id], '账号、人设与回复参数分别管理。') + '<div class="loading-panel"><span class="spinner"></span>读取桥接配置</div>'; await loadDocument(id); }
  const active = service(id), native = active?.url ? nativeLink(active.url, '原生 QQBridge 控制台') : '';
  let body;
  if (state.tab === 'common') body = `<div class="editor-grid">${field('接入账号', 'snowluma.expectedSelfQQ', { readonly: true, help: '此实例固定的 QQ 身份，避免大号与小号串号。' })}${field('管理员账号', 'ownerQQ', { readonly: true })}${field('允许代聊的好友', 'allow.private', { list: true, help: '每行一个 QQ 号；大号仅处理白名单好友，小号只允许管理员。' })}${field('不回复的好友', 'deny.private', { list: true })}${field('DSH 提供方', 'dsh.provider')}${field('模型', 'dsh.model')}${field('思考强度', 'dsh.reasoningEffort', { select: ['', 'low', 'medium', 'high', 'max'] })}${field('连续发送间隔 / ms', 'sendDelayMs', { number: true, min: 0 })}${field('二代轮询间隔 / ms', 'socialV2.autoReplyCheckMs', { number: true, min: 1000 })}${field('人物卡注入上限 / 字符', 'role.maxInjectChars', { number: true, min: 1000 })}</div>${formFooter()}`;
  else if (state.tab === 'persona') {
    const roles = await api(`/api/qq/${id}/roles`); state.role = roles;
    body = `<div class="editor-grid"><div class="field"><label for="role-select">当前人物卡</label><select id="role-select"><option value="">不使用人物卡</option>${roles.roles.map(role => `<option ${roles.current.role === role ? 'selected' : ''}>${esc(role)}</option>`).join('')}</select><small>大号和小号可以分别选择不同的人物卡。</small></div><div class="field"><label for="role-mode">发言状态</label><select id="role-mode"><option value="active" ${roles.current.mode === 'active' ? 'selected' : ''}>正常处理</option><option value="silent" ${roles.current.mode === 'silent' ? 'selected' : ''}>静默</option></select></div></div><div class="button-row" style-replace=""><button class="button primary" data-action="set-role">应用到运行实例</button><button class="button" data-action="read-role">编辑人物卡正文</button></div><div id="role-editor"></div><div class="notice">人物卡是语气与表达设定，工具权限仍由桥接的安全预设控制。此处不修改全局 QQ 运行模式。</div>`;
  } else if (state.tab === 'v2') body = `<div class="field"><label for="v2-config">二代仿真参数</label><textarea id="v2-config" class="code-editor" spellcheck="false">${esc(JSON.stringify(state.draft.socialV2 || {}, null, 2))}</textarea><small>保留未修改的字段。保存后尝试通过现有 QQBridge 管理接口热更新。</small></div>${formFooter()}`;
  else body = rawEditor() + formFooter();
  main.innerHTML = heading(pageNames[id], active?.detail || '桥接参数管理', `${active ? badge(active) : ''}${native}`) + tabs([['common', '常用参数'], ['persona', '人物与角色'], ['v2', '二代仿真'], ['raw', '完整配置']]) + `<section class="panel">${body}<div class="path-box">配置位置：${esc(state.document.file)}</div></section>`;
}
async function wechatPage(loading = true) {
  const mapping = { common: 'wechat-settings', persona: 'wechat-personas', rules: 'wechat-rules', policy: 'wechat-policy', raw: 'wechat-settings' };
  if (loading) { main.innerHTML = heading('微信个人号代聊', '用当前登录的微信号处理已选对象，远程机器人入口独立管理。') + '<div class="loading-panel"><span class="spinner"></span>读取本机微信配置</div>'; if (state.tab !== 'sessions') await loadDocument(mapping[state.tab] || 'wechat-settings'); }
  let body;
  if (state.tab === 'common') body = `<div class="notice">接收好友填写对方的准确显示名称；本人昵称和账号目录填写你电脑端当前登录的账号。默认不把好友消息交给具备本地操作权限的 Agent。</div><div class="editor-grid">${field('接收好友的备注 / 昵称', 'wechat.master_chat', { help: '当前启动配置选择一位私聊对象；更多好友可在运行后的会话管理中开启。' })}${field('本人微信昵称', 'wechat.self_nick')}${field('本人账号数据目录名', 'wechat.bot_account', { help: '填写含 db_storage 子目录的账号文件夹名，保留实际后缀。' })}${field('本人其他昵称', 'wechat.self_nick_aliases', { list: true })}${field('允许处理的群聊', 'wechat.group_chats', { list: true, help: '每行一个准确群名，默认只在被 @ 时回复。' })}${field('最长回复 / 字符', 'behavior.max_reply_chars', { number: true, min: 1 })}${field('历史消息条数', 'behavior.max_history_msgs', { number: true, min: 0 })}${field('DSH 超时 / 秒', 'llm.dsh_timeout', { number: true, min: 10 })}</div>${field('忽略本人已发送的消息', 'wechat.ignore_self', { check: true })}${field('群聊主动参与（按原项目策略）', 'behavior.group_active_speak', { check: true })}${formFooter('保存后，下次启动生效。先核对账号与联系人，再使用总览中的启动按钮。')}`;
  else if (state.tab === 'sessions') {
    try {
      const result = await api('/api/wechat/sessions'); const rows = result.sessions || result.data || [];
      body = `<h2>在线会话</h2><p class="subtitle">逐个选择要代聊的好友或群。开启后收到的新消息会交给 DSH 处理并回复。</p>${Array.isArray(rows) ? rows.map(row => `<div class="panel-header"><div><h3>${esc(row.nick || row.chat_id)}</h3><small>${esc(row.kind || '')}</small></div><button class="button small ${row.listen ? 'danger' : 'primary'}" data-wechat-listen="${esc(row.chat_id)}" data-enabled="${row.listen ? 'false' : 'true'}">${row.listen ? '停止代聊' : '开启代聊'}</button></div>`).join('') || '<div class="empty">没有可管理的微信会话。</div>' : '<div class="empty">暂时没有会话列表。</div>'}`;
    } catch (error) { body = `<div class="notice warning">${esc(error.message)}</div><p class="subtitle">先填写账号配置并启动微信个人号桥接，再在这里选择好友。</p>`; }
  }
  else if (state.tab === 'persona') body = `<div class="editor-grid">${field('默认人设名称', 'default_mask', { select: Object.keys(state.draft.masks || {}) })}${field('默认人设内容', `masks.${state.draft.default_mask}.persona`, { area: true, wide: true, rows: 12 })}</div><div class="notice">这里的文本用于表达方式。个人 Prompt 需要先审阅，再粘贴到对应人设；不会自动把导出聊天作为事实记忆。</div>${rawEditor()}${formFooter('人设参数保存在本机。运行实例需要重新读取或重启后应用。')}`;
  else body = rawEditor() + formFooter();
  const active = service('wechat-personal');
  main.innerHTML = heading('微信个人号代聊', active?.detail || '账号、联系人与人设管理', (active ? badge(active) : '') + nativeLink(active?.url, '原生微信管理页')) + tabs([['common', '账号与回复'], ['sessions', '选择会话'], ['persona', '人设内容'], ['rules', '聊天规则'], ['policy', '权限策略'], ['raw', '完整参数']]) + `<section class="panel">${body}${state.tab !== 'sessions' ? `<div class="path-box">配置位置：${esc(state.document.file)}</div>` : ''}</section>`;
}
async function snowPage(loading = true) {
  if (loading) { main.innerHTML = heading('SnowLuma', '管理 QQ 接入、OneBot 参数和本机运行设置。') + '<div class="loading-panel"><span class="spinner"></span>读取配置</div>'; if (state.tab !== 'login' && state.tab !== 'processes') await loadDocument(({ common: 'snowluma-runtime', main: 'snowluma-account-main', small: 'snowluma-account-small' })[state.tab] || 'snowluma-runtime'); }
  let body;
  if (state.tab === 'login') body = `<h2>连接 SnowLuma 管理接口</h2><p class="subtitle">密码只提交给本机 SnowLuma，管理会话保存在后端内存中。</p><form id="snow-login" class="editor-grid"><div class="field"><label for="snow-password">WebUI 密码</label><input id="snow-password" name="password" type="password" autocomplete="current-password" required></div><div class="field"><label for="snow-totp">双重验证代码（如已启用）</label><input id="snow-totp" name="totp" inputmode="numeric" autocomplete="one-time-code"></div><div><button class="button primary" type="submit">登录管理接口</button></div></form><div class="notice">首次协议确认、初始密码修改等仍在原生控制台完成。管理端口会动态发现，不固定使用历史端口。</div>`;
  else if (state.tab === 'processes') {
    let result;
    try { result = await api('/api/snowluma/processes'); } catch (error) { result = { error: error.message }; }
    const rows = result.processes || result.data?.processes || result.data;
    body = `<h2>QQ 客户端接入</h2><p class="subtitle">加载、卸载只在你点击对应操作时执行；不会替你完成账号扫码。</p>${Array.isArray(rows) ? rows.map(item => `<div class="panel-header"><div><h3>${esc(item.name || item.processName || 'QQ 客户端')} · PID ${esc(item.pid || item.processId)}</h3><small>${esc(item.status || item.hookStatus || '')}</small></div><div class="button-row"><button class="button small" data-hook="load" data-pid="${esc(item.pid || item.processId)}">加载接入</button><button class="button small" data-hook="refresh" data-pid="${esc(item.pid || item.processId)}">刷新</button><button class="button small danger" data-hook="unload" data-pid="${esc(item.pid || item.processId)}">卸载接入</button></div></div>`).join('') || '<div class="empty">没有发现 QQ 客户端，请先登录 QQ。</div>' : `<div class="notice ${result.error ? 'warning' : ''}">${esc(result.error || '原生接口返回了其他结构，请在下方查看。')}</div><pre class="log-box">${esc(JSON.stringify(result, null, 2))}</pre>`}`;
  } else if (state.tab === 'common') body = `<div class="editor-grid">${field('期望管理端口', 'webuiPort', { number: true, min: 1024, help: '端口被占用时，SnowLuma 可能选择后续可用端口。' })}${field('管理监听地址', 'webuiHost', { select: ['127.0.0.1', 'localhost', '::1'] })}${field('日志保留 / 天', 'logRetainDays', { number: true, min: 1 })}${field('日志总大小 / MB', 'logMaxTotalMb', { number: true, min: 1 })}</div>${field('按账号分别保存日志', 'logPerUin', { check: true })}${field('SnowLuma 启动时自动加载 QQ 接入', 'hookAutoLoad', { check: true })}${formFooter('运行参数保存后需重启 SnowLuma。当前 QQ 桥接不会被自动中断。')}`;
  else body = `<div class="notice">编辑真实 OneBot 配置结构。Token 保留在后端，掩码不会写成真实 Token；保存结果会区分“文件已保存”和“运行中已应用”。</div>${rawEditor()}${formFooter()}`;
  main.innerHTML = heading('SnowLuma', 'QQ 客户端接入与 OneBot 网关', nativeLink(state.status?.snowUrl, '原生 SnowLuma 控制台')) + tabs([['common', '运行参数'], ['main', '大号 OneBot'], ['small', '小号 OneBot'], ['login', '管理登录'], ['processes', 'QQ 接入']]) + `<section class="panel">${body}${state.document && !['login', 'processes'].includes(state.tab) ? `<div class="path-box">配置位置：${esc(state.document.file)}</div>` : ''}</section>`;
}
async function weixinPage() {
  main.innerHTML = heading('微信机器人入口', '在手机微信中向自己的 DSH 发指令，独立于个人号代聊。', nativeLink(state.status?.dshUrl, '打开 DSH')) + '<div class="loading-panel"><span class="spinner"></span>读取微信插件状态</div>';
  let snapshot;
  try { snapshot = await api('/api/weixin', { method: 'POST', body: { method: 'connection.status', payload: {} } }); }
  catch (error) { main.innerHTML = heading('微信机器人入口', '由已安装的 dsh-im 插件提供扫码与会话管理。', nativeLink(state.status?.dshUrl, '打开 DSH')) + `<section class="panel"><h2>暂未连接微信插件</h2><div class="notice warning">${esc(error.message)}</div><p class="subtitle">插件安装后需重启 DSH 才能加载；请等当前任务结束后再重启。</p><div class="error-actions"><button class="button" data-action="reload-page">重新检查</button></div></section>`; return; }
  const bots = snapshot.bots || [];
  main.innerHTML = heading('微信机器人入口', '扫码、重连与常用参数直接在这里管理。', `<button class="button primary" data-action="qr-start">▦ 扫码接入微信</button>`)
    + `<section class="panel"><div class="panel-header"><h2>连接状态</h2><span class="badge ${bots.some(bot => bot.connected) ? 'running' : ''}">${bots.filter(bot => bot.connected).length} / ${bots.length} 在线</span></div><p class="subtitle">微信机器人随 DSH 启动。首次扫码仍需你在手机上确认。</p><div id="qr-container"></div></section>`
    + `<div class="bot-grid">${bots.map(bot => `<section class="panel"><div class="bot-title"><span class="service-logo weixin">微</span><h3>${esc(bot.alias || bot.accountLabel || bot.name || '我的微信机器人')}</h3><span class="badge ${bot.connected ? 'running' : ''}">${bot.connected ? '在线' : '未连接'}</span></div><form class="bot-settings" data-bot-id="${esc(bot.botId)}"><div class="editor-grid"><div class="field"><label>修改别名</label><input name="alias" placeholder="留空保持现有值"></div><div class="field"><label>Agent Preset</label><input name="agentPreset" placeholder="例如 standard；留空保持"></div><div class="field wide"><label>工作目录</label><input name="workspace" placeholder="绝对路径，留空保持"></div><div class="field"><label>模型提供方</label><input name="provider" placeholder="例如 deepseek-official"></div><div class="field"><label>模型</label><input name="model" placeholder="与提供方一起填写"></div><div class="field"><label>思考强度</label><select name="reasoningEffort"><option value="">不修改</option>low</option><option>medium</option><option>high</option><option>max</option></select></div><div class="field"><label>忙时消息处理</label><select name="busyMessageMode"><option value="">不修改</option><option value="queue">排队</option><option value="steer">插话</option></select></div></div><div class="form-footer"><button class="button small" type="button" data-action="bot-reconnect" data-bot-id="${esc(bot.botId)}">重新连接</button><button class="button primary" type="submit">保存机器人设置</button></div></form></section>`).join('') || '<div class="panel empty"><h3>把 DSH 放进微信</h3>点击“扫码接入微信”，用手机微信确认绑定。</div>'}</div>`;
}
async function logsPage() {
  const id = state.logId || 'control', text = await api('/api/logs?id=' + encodeURIComponent(id));
  main.innerHTML = heading('运行日志', '查看启停记录与程序输出，凭据和消息正文会做隐藏。', '<button class="button" data-action="reload-page">↻ 刷新日志</button>')
    + `<section class="panel"><div class="panel-header"><h2>程序输出</h2><select id="log-source" class="toolbar-select"><option value="control">控制台操作记录</option>${(state.status?.services || []).map(item => `<option value="${item.id}" ${id === item.id ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></div><pre class="log-box">${esc(text.text || '暂时没有日志。')}</pre></section>`;
}
function toolsPage() {
  const tool = id => state.status?.tools?.find(item => item.id === id);
  const card = (id, title, description, open) => `<section class="panel tool-block"><div class="panel-header"><h2>${title}</h2>${badge(tool(id) || { state: 'stopped' })}</div><p>${description}</p><div class="action-row"><button class="button primary" data-chat-tool="${id}" data-tool-operation="start">启动</button><button class="button" data-chat-tool="${id}" data-tool-operation="stop">停止</button>${open ? `<button class="button" data-tool="${id}-open">原导出页面 ↗</button>` : ''}</div></section>`;
  main.innerHTML = heading('聊天导出与个人 Prompt', '在这里调用导出和分析工具，也可以一键打开它们的原界面。') + jobsHtml()
    + `<div class="tools-grid">${card('qq-exporter', 'QQ 实时提取器', '与 SnowLuma 使用不同的 QQ 接入方式。先切换到导出模式，再自行退出普通 QQ，通过此入口重新登录。', true)}${card('qq-viewer', 'QQ 聊天查看器', '浏览已有导出文件，可独立启停。', true)}${card('wechat-export', '微信原导出窗口', '原图形工具仍可使用；网页下方支持直接选择账号、会话和媒体选项。', false)}</div>
    <div class="action-row export-mode-actions"><button class="button" data-action="prepare-qq-export">暂停自动回复并准备 QQ 导出</button><button class="button" data-tool="export">打开微信原导出窗口 ↗</button></div>
    <section id="exports-workbench" class="exports-workbench"></section>
    <div class="tools-grid processing-tools"><section class="panel tool-block"><h2>QQ 表达分析</h2><p>从此前整理的 QQ 记录生成新分析，结果由本人审阅。</p><div class="action-row"><button class="button primary" data-tool="qq-process">生成分析</button><button class="button" data-tool="qq-analysis">分析目录 ↗</button><button class="button" data-tool="qq-exports">QQ 导出目录 ↗</button></div></section><section class="panel tool-block"><h2>微信个人 Prompt</h2><p>选择带本人身份标记的聊天 JSON，在本地生成草稿。</p><div class="action-row"><button class="button primary" data-tool="wechat-prompt">选择文件并生成</button><button class="button" data-tool="persona">Prompt 目录 ↗</button><button class="button" data-tool="exports">微信导出目录 ↗</button></div></section><section class="panel tool-block"><h2>原管理页面</h2><p>统一页面保留各程序的独立入口，首次登录与客户端扫码在原窗口完成。</p><div class="action-row">${nativeLink(state.status?.snowUrl, 'SnowLuma 原页面')}${nativeLink(service('qq-main')?.url, 'QQ 大号原页面')}${nativeLink(service('qq-small')?.url, 'QQ 小号原页面')}${nativeLink(service('wechat-personal')?.url, '微信原管理页')}${nativeLink(state.status?.dshUrl, 'DSH 原管理页')}</div></section></div>`;
  mountExports(document.getElementById('exports-workbench'), { api, toast, esc });
}
function renderHandoff() {
  const value = state.status?.replyControl, button = document.getElementById('reply-toggle');
  if (!button || !value) return;
  const pending = value.pending || value.barrierPending;
  document.getElementById('handoff-bar').classList.toggle('enabled', value.enabled);
  document.getElementById('handoff-title').textContent = pending ? (value.enabled ? '正在恢复接管…' : '已阻止新回复，正在确认暂停…') : value.enabled ? 'DSH 自动接管' : '本人接管 · 自动回复暂停';
  document.getElementById('handoff-detail').textContent = '关闭后保留监听、记录双向上下文；重新打开会重新判断是否需要回复，旧草稿不补发。';
  const online = (value.adapters || []).filter(row => row.online);
  document.getElementById('handoff-coverage').textContent = state.status.weixinNeedsReload ? '微信机器人需要正常重启 DSH 一次后加载新版保护；当前接入操作已锁定。' : value.unprotected?.length ? '部分旧进程尚未加载接管保护，请重启对应桥接。' : pending ? '通道正在收尾旧任务，请等待状态确认。' : `${online.length} 个通道已接入保护 · 已提交到平台的消息无法撤回`;
  button.setAttribute('aria-checked', String(value.enabled));
  document.getElementById('reply-toggle-label').textContent = value.enabled ? '自动回复已开' : '自动回复已关';
  if (!state.replyChanging) button.disabled = false;
}

async function renderPage(loading = true) {
  try {
    if (state.page === 'overview') return overview();
    if (state.page.startsWith('qq-')) return await qqPage(state.page, loading);
    if (state.page === 'wechat') return await wechatPage(loading);
    if (state.page === 'snowluma') return await snowPage(loading);
    if (state.page === 'weixin') return await weixinPage();
    if (state.page === 'logs') return await logsPage();
    if (state.page === 'tools') return toolsPage();
  } catch (error) { failure(error); }
}
async function navigate(page) {
  if (!pageNames[page]) page = 'overview';
  if (state.pollingQr) { clearTimeout(state.pollingQr); state.pollingQr = null; }
  state.page = page; state.tab = 'common'; state.document = null; state.draft = null;
  location.hash = page; document.getElementById('breadcrumb-current').textContent = pageNames[page];
  document.querySelectorAll('.nav-item').forEach(button => { button.classList.toggle('active', button.dataset.nav === page); if (button.dataset.nav === page) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current'); });
  document.getElementById('sidebar').classList.remove('open'); await renderPage();
}
async function saveConfig(button) {
  if (!state.document) return;
  const raw = document.getElementById('raw-config'), v2 = document.getElementById('v2-config');
  let value = state.draft;
  try { if (raw) value = JSON.parse(raw.value); if (v2) value.socialV2 = JSON.parse(v2.value); }
  catch { throw new Error('JSON 格式不正确，请检查括号、逗号与引号。'); }
  const savingId = state.document.id, savingPage = state.page;
  button.disabled = true; button.textContent = '正在保存…';
  try { const result = await api('/api/config/' + savingId, { method: 'PUT', body: { value, revision: state.document.revision } }); if (state.page === savingPage && state.document?.id === savingId) { state.document = result; state.draft = clone(result.value); const output = document.getElementById('save-result'); if (output) output.textContent = result.detail || '已保存'; } toast('配置已保存'); }
  finally { button.disabled = false; button.textContent = '保存修改'; }
}
async function perform(action, ids) {
  if (!ids.length) return toast('请先勾选至少一个服务。', true);
  if (action !== 'start' && !confirm('将停止选中的桥接程序，正在处理的消息可能中断。DSH 与 QQ/微信客户端会保留。继续吗？')) return;
  const job = await api('/api/services', { method: 'POST', body: { action, ids } });
  state.status.jobs ||= []; state.status.jobs.push(job); toast(action === 'start' ? '已开始启动，请查看逐项结果' : '已提交停止操作');
  if (state.page === 'overview') overview(); setTimeout(() => refresh(true), 500);
}
async function showQr(snapshot) {
  const container = document.getElementById('qr-container'); if (!container) return;
  state.qrAttempt = snapshot.attemptId;
  const qr = snapshot.qrDataUrl || snapshot.qrcodeDataUrl || snapshot.qrCodeDataUrl || snapshot.qrcode;
  container.innerHTML = `<div class="qr-panel">${typeof qr === 'string' && /^data:image\/png;base64,/.test(qr) ? `<img src="${qr}" alt="微信绑定二维码">` : '<div class="qr-placeholder">' + (snapshot.demo ? '离线演示不生成真实二维码' : '等待二维码或手机确认') + '</div>'}<div><h3>${esc(({ pending: '请用手机微信扫码', scanned: '已扫码，等待手机确认', needs_verification: '请输入配对验证码', connected: '绑定成功', expired: '二维码已过期', failed: '绑定未完成' })[snapshot.state] || snapshot.state || '正在获取二维码')}</h3>${snapshot.state === 'needs_verification' ? '<div class="field"><label for="qr-code">手机显示的配对代码</label><input id="qr-code" inputmode="numeric" maxlength="8"></div><button class="button primary" data-action="qr-verify">提交配对代码</button>' : ''}<p class="subtitle">二维码由微信通道签发，扫描后请核对手机上的授权提示。</p><button class="button link" data-action="qr-cancel">取消本次绑定</button></div></div>`;
  if (['pending', 'starting', 'scanned', 'needs_verification', 'connecting'].includes(snapshot.state) && !snapshot.demo) state.pollingQr = setTimeout(async () => {
    try { if (state.page !== 'weixin') return; const next = await api('/api/weixin', { method: 'POST', body: { method: 'provision.poll', payload: { attemptId: snapshot.attemptId } } }); await showQr(next); if (next.state === 'connected') { toast('微信已绑定'); await weixinPage(); } }
    catch (error) { toast(error.message, true); }
  }, 1800);
}
document.addEventListener('input', event => {
  const fieldName = event.target.dataset.field; if (!fieldName || !state.draft) return;
  let value = event.target.value;
  if (event.target.dataset.kind === 'check') value = event.target.checked;
  if (event.target.dataset.kind === 'number') value = value === '' ? null : Number(value);
  if (event.target.dataset.kind === 'list') value = value.split(/[\n,，]+/).map(item => item.trim()).filter(Boolean);
  set(state.draft, fieldName, value);
  if (fieldName === 'default_mask') { void renderPage(false); return; }
  const raw = document.getElementById('raw-config');
  if (raw) raw.value = JSON.stringify(state.draft, null, 2);
});
document.addEventListener('change', async event => {
  if (event.target.dataset.selectService) { if (event.target.checked) state.selected.add(event.target.dataset.selectService); else state.selected.delete(event.target.dataset.selectService); try { localStorage.setItem('bridge-selected', JSON.stringify([...state.selected])); } catch {} overview(); }
  if (event.target.id === 'log-source') { state.logId = event.target.value; await logsPage(); }
});
document.addEventListener('click', async event => {
  const target = event.target.closest('button,a'); if (!target) return;
  try {
    if (target.dataset.nav) return await navigate(target.dataset.nav);
    if (target.dataset.tab) { state.tab = target.dataset.tab; return await renderPage(); }
    if (target.dataset.tool) { await api('/api/tools', { method: 'POST', body: { id: target.dataset.tool } }); return toast('已打开本机工具'); }
    if (target.dataset.chatTool) {
      if (target.dataset.toolOperation === 'stop' && !confirm('确认停止这个聊天工具？QQ 实时提取请先等待当前导出完成。')) return;
      const job = await api('/api/chat-tools', { method: 'POST', body: { action: target.dataset.toolOperation, ids: [target.dataset.chatTool] } });
      state.status.jobs ||= []; state.status.jobs.push(job); toast('操作已提交，请查看任务结果'); setTimeout(() => refresh(true), 500); return;
    }
    if (target.dataset.wechatListen) { const enabled = target.dataset.enabled === 'true'; if (enabled && !confirm('确认让 DSH 自动回复这个会话的新消息？')) return; await api('/api/wechat/session', { method: 'POST', body: { id: target.dataset.wechatListen, action: 'listen', payload: { enabled } } }); toast(enabled ? '已开启此会话代聊' : '已停止此会话代聊'); return await wechatPage(); }
    if (target.dataset.hook) { if (!confirm(`确认对 PID ${target.dataset.pid} 执行${target.dataset.hook === 'load' ? '加载' : target.dataset.hook === 'unload' ? '卸载' : '刷新'}接入？`)) return; await api('/api/snowluma/hook', { method: 'POST', body: { pid: Number(target.dataset.pid), action: target.dataset.hook } }); return toast('接入操作已提交'); }
    const action = target.dataset.action;
    if (action === 'reply-toggle') {
      if (state.replyChanging || !state.status?.replyControl) return;
      state.replyChanging = true; target.disabled = true;
      try {
        const current = state.status.replyControl;
        state.status.replyControl = await api('/api/reply-control', { method: 'PUT', body: { enabled: !current.enabled, epoch: current.epoch } });
        renderHandoff(); toast(state.status.replyControl.enabled ? '已恢复接管，将按最新上下文判断是否回复' : '已暂停自动回复，请按状态提示等待收尾');
      } finally { state.replyChanging = false; target.disabled = false; await refresh(true); }
      return;
    }
    if (action === 'prepare-qq-export') {
      const job = await api('/api/prepare-qq-export', { method: 'POST', body: {} });
      state.status.jobs ||= []; state.status.jobs.push(job); toast('正在暂停回复并停止 QQ 桥接与 SnowLuma，完成后请自行退出普通 QQ'); setTimeout(() => refresh(true), 500); return;
    }

    if (action === 'select-all') { state.selected = new Set(state.status.services.map(item => item.id)); overview(); }
    if (action === 'start-all') return await perform('start', [...state.selected]);
    if (action === 'stop-all') return await perform('stop', [...state.selected].filter(id => id !== 'dsh'));
    if (action === 'start-service' || action === 'stop-service') return await perform(action === 'start-service' ? 'start' : 'stop', [target.dataset.service]);
    if (action === 'refresh') return await refresh(true);
    if (action === 'reload-page' || action === 'reload-config') return await renderPage();
    if (action === 'save-config') return await saveConfig(target);
    if (action === 'set-role') { await api(`/api/qq/${state.page}/roles`, { method: 'POST', body: { role: document.getElementById('role-select').value || null, mode: document.getElementById('role-mode').value } }); return toast('运行实例的人物与发言状态已更新'); }
    if (action === 'read-role') { const name = document.getElementById('role-select').value; if (!name) throw new Error('请先选择一张人物卡。'); state.roleDocument = await api('/api/role-document?name=' + encodeURIComponent(name)); document.getElementById('role-editor').innerHTML = `<div class="field"><label for="role-content">${esc(name)} · 人物卡正文</label><textarea id="role-content" class="code-editor persona-editor">${esc(state.roleDocument.text)}</textarea></div><div class="form-footer"><span>人物卡可能被多个实例共用，保存前请核对名称。</span><button class="button primary" data-action="save-role-content">保存人物卡正文</button></div>`; }
    if (action === 'save-role-content') { const result = await api('/api/role-document', { method: 'PUT', body: { ...state.roleDocument, text: document.getElementById('role-content').value } }); state.roleDocument.revision = result.revision; return toast(result.detail); }
    if (action === 'qr-start') return await showQr(await api('/api/weixin', { method: 'POST', body: { method: 'provision.begin', payload: { locale: 'zh-CN' } } }));
    if (action === 'qr-verify') return await showQr(await api('/api/weixin', { method: 'POST', body: { method: 'provision.verify', payload: { attemptId: state.qrAttempt, verifyCode: document.getElementById('qr-code').value } } }));
    if (action === 'qr-cancel') { if (state.pollingQr) clearTimeout(state.pollingQr); await api('/api/weixin', { method: 'POST', body: { method: 'provision.cancel', payload: { attemptId: state.qrAttempt } } }); document.getElementById('qr-container').innerHTML = ''; return toast('已取消扫码绑定'); }
    if (action === 'bot-reconnect') { await api('/api/weixin', { method: 'POST', body: { method: 'bot.reconnect', payload: { botId: target.dataset.botId } } }); return await weixinPage(); }
  } catch (error) { toast(error.message, true); }
});
document.addEventListener('submit', async event => {
  if (event.target.id === 'snow-login') {
    event.preventDefault(); const data = new FormData(event.target), button = event.target.querySelector('button'); button.disabled = true;
    try { await api('/api/snowluma/login', { method: 'POST', body: { password: data.get('password'), ...(data.get('totp') ? { totp: data.get('totp') } : {}) } }); event.target.reset(); toast('SnowLuma 管理接口已连接'); await refresh(true); }
    catch (error) { toast(error.message, true); } finally { button.disabled = false; }
  } else if (event.target.classList.contains('bot-settings')) {
    event.preventDefault(); const data = new FormData(event.target), botId = event.target.dataset.botId, operations = [], button = event.target.querySelector('button[type=submit]');
    if (data.get('alias').trim()) operations.push(['bot.alias.set', { botId, alias: data.get('alias').trim() }]);
    if (data.get('workspace').trim()) operations.push(['bot.workspace.set', { botId, workspace: data.get('workspace').trim() }]);
    if (data.get('agentPreset').trim()) operations.push(['bot.preset.set', { botId, agentPreset: data.get('agentPreset').trim() }]);
    if (data.get('provider').trim() && data.get('model').trim()) operations.push(['bot.model.set', { botId, model: { provider: data.get('provider').trim(), model: data.get('model').trim(), ...(data.get('reasoningEffort') ? { reasoningEffort: data.get('reasoningEffort') } : {}) } }]);
    if (data.get('busyMessageMode')) operations.push(['bot.message-mode.set', { botId, busyMessageMode: data.get('busyMessageMode') }]);
    if (!operations.length) return toast('填写需要修改的字段后保存。', true);
    button.disabled = true;
    try { for (const [method, payload] of operations) await api('/api/weixin', { method: 'POST', body: { method, payload } }); toast('微信机器人参数已保存'); await weixinPage(); }
    catch (error) { toast(error.message, true); } finally { button.disabled = false; }
  }
});
document.getElementById('refresh').addEventListener('click', () => refresh(true));
document.getElementById('menu-toggle').addEventListener('click', () => document.getElementById('sidebar').classList.toggle('open'));
(async () => { await refresh(); const page = location.hash.slice(1); if (page && page !== 'overview') await navigate(page); })();
setInterval(() => { if (!document.hidden) refresh(); }, 4000);
