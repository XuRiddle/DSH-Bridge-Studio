import { mountExports } from './exports-ui.js';
import { mountPersona } from './persona-ui.js';
import { mountInsights } from './insights-ui.js';
import { mountSchedule, scheduleButton, slotSummary, leaveSchedule, scheduleDirty } from './busy-schedule.js';
const main = document.getElementById('main');
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
const clone = value => JSON.parse(JSON.stringify(value));
const pageNames = { overview: '服务总览', 'qq-main': 'QQ 大号代聊', 'qq-small': 'QQ 小号助手', snowluma: 'SnowLuma', wechat: '微信个人号', weixin: '微信机器人', logs: '运行日志', tools: '聊天导出', insights: '双方互动分析', persona: '个人记忆' };
const state = { page: 'overview', status: null, selected: new Set(), selectionLoaded: false, filter: 'all', document: null, draft: null, tab: 'common', roleDocument: null, view: 0 };
try {
  const saved = JSON.parse(localStorage.getItem('bridge-selected') || 'null');
  if (Array.isArray(saved)) { state.selected = new Set(saved); state.selectionLoaded = true; }
} catch {}
const icon = name => `<svg class="icon" aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;
document.querySelectorAll('[data-icon]').forEach(el => el.innerHTML = icon(el.dataset.icon));
document.getElementById('host').textContent = location.host;

async function api(url, options = {}) {
  let response;
  try {
    response = await fetch(url, { credentials: 'same-origin', ...options, headers: { 'content-type': 'application/json', 'x-control-request': '1', ...options.headers }, ...(options.body && typeof options.body !== 'string' ? { body: JSON.stringify(options.body) } : {}) });
  } catch { throw new Error('无法连接本机控制台，请检查服务后重试。'); }
  const value = await response.json().catch(() => { throw new Error('服务器返回了无效响应。'); });
  if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`);
  return value;
}
// A slow read from one account must never replace another account's form.
const outdated = Symbol('outdated');
async function viewApi(...args) {
  const view = state.view;
  try { return await api(...args); }
  finally { if (view !== state.view) throw outdated; }
}
function toast(message, error = false) {
  const region = document.getElementById('toast-region');
  const previous = region.lastElementChild;
  if (!error && previous?.textContent === message && !previous.classList.contains('error')) previous.remove();
  const item = document.createElement('div'); item.className = `toast${error ? ' error' : ''}`; item.textContent = message;
  region.append(item); setTimeout(() => item.remove(), 4500);
}
function ask(title, body, action, danger = false) {
  const dialog = document.getElementById('prompt');
  if (dialog.open) return Promise.resolve(false);
  dialog.querySelector('h2').textContent = title;
  dialog.querySelector('p').textContent = body;
  dialog.querySelector('[value="cancel"]').hidden = !action;
  const button = dialog.querySelector('[value="ok"]');
  button.textContent = action || '知道了';
  button.classList.toggle('danger', danger);
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true }));
}
const busy = () => state.offline || state.submitting || state.status?.jobs?.some(job => job.state === 'running');
const service = id => state.status?.services?.find(item => item.id === id);
const labels = { running: '运行中', stopped: '未启动', starting: '连接中', 'needs-config': '待配置', failed: '异常' };
const badge = item => `<span class="badge ${esc(item.state)}">${esc(item.operation ? item.operation === 'starting' ? '启动中' : '停止中' : labels[item.state] || item.state)}</span>`;
function nativeLink(url, label) { return /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(url || '') ? `<a class="button small" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)} ${icon('ExternalLink')}</a>` : ''; }
function heading(title, subtitle, actions = '') {
  return `<div class="page-heading"><div><h1>${esc(title)}</h1>${subtitle ? `<p class="subtitle">${esc(subtitle)}</p>` : ''}</div>${actions ? `<div class="top-actions">${actions}</div>` : ''}</div>`;
}
function failure(error, retry = 'reload-page') {
  main.innerHTML = heading(pageNames[state.page]) + `<div class="panel"><div class="notice error">${esc(error.message)}</div><div class="error-actions button-row"><button class="button" data-action="${retry}">重新读取</button>${state.page === 'wechat' ? '<button class="button" data-tool="wechat-config">打开本机配置文件</button>' : ''}</div></div>`;
}
function jobsHtml() {
  const job = state.status?.jobs?.at(-1);
  if (!job || job.id === state.dismissed) return '';
  const running = job.state === 'running';
  const status = { running: '处理中', done: '已完成', failed: '未完成', partial: '部分完成' }[job.state];
  return `<section class="job-panel ${job.state}" role="status"><div class="panel-header"><h3>${running ? '<span class="spinner"></span>' : ''}${esc(job.label)} · ${esc(status || job.state)}</h3>${running ? '' : `<button class="icon-button" data-action="dismiss" aria-label="收起任务结果">${icon('X')}</button>`}</div>
    <p>${esc(job.detail)}</p>${(job.results || []).map(item => `<div class="job-result ${item.ok ? '' : 'error'}">${icon(item.ok ? 'CircleCheck' : 'CircleAlert')} ${esc(service(item.id)?.name || item.id)} · ${esc(item.error || item.detail || '已处理')}</div>`).join('')}</section>`;
}
const serviceIcons = { dsh: 'Layers', snowluma: 'Snowflake', 'qq-main': 'MessagesSquare', 'qq-small': 'MessageCircleMore', 'wechat-personal': 'MessageSquareText' };
const servicePage = id => ({ 'wechat-personal': 'wechat', dsh: 'weixin' })[id] || id;
const active = item => ['running', 'starting'].includes(item.state);
const selectable = item => !item.operation && (active(item) ? item.canStop : item.canStart);
const category = item => ['stopped','running'].includes(item.state) && !item.operation ? item.state : 'attention';
const filtered = () => state.status.services.filter(item => state.filter === 'all' || category(item) === state.filter);
const selected = () => filtered().filter(item => state.selected.has(item.id) && selectable(item));
function changeSelection(rows, checked) {
  for (const row of rows) if (selectable(row)) {
    if (checked) state.selected.add(row.id); else state.selected.delete(row.id);
  }
  try { localStorage.setItem('bridge-selected', JSON.stringify([...state.selected])); } catch {}
  overview();
}
function serviceRow(item, locked) {
  const { id, name } = item;
  const canSelect = selectable(item);
  const isActive = active(item);
  const settings = servicePage(id);
  const detail = item.operation ? item.operation === 'starting' ? '正在启动服务…' : '正在停止服务…' : item.detail;
  const issue = item.state === 'needs-config';
  const oneBot = issue && id.startsWith('qq-');
  let control;
  if (oneBot) control = `<button class="button small repair" data-nav="snowluma" data-section="${id.slice(3)}">检查端口</button>`;
  else if (issue) control = `<button class="button small repair" data-nav="${settings}">去配置</button>`;
  else if (isActive && !item.canStop) control = '<span class="caption">基础服务</span>';
  else control = `<button class="button small service-control ${isActive ? 'stop' : ''}" data-action="${isActive ? 'stop' : 'start'}-service" data-service="${id}" aria-label="${isActive ? '停止' : '启动'}${esc(name)}" ${locked || !canSelect ? 'disabled' : ''}>${icon(isActive ? 'Square' : 'Play')}${isActive ? '停止' : '启动'}</button>`;
  const manage = id === 'dsh' ? '插件' : '管理';
  return `<li class="service-row">
    <label class="service-name"><input type="checkbox" aria-label="选择${esc(name)}" data-select-service="${id}" ${canSelect && state.selected.has(id) ? 'checked' : ''} ${!canSelect || locked ? 'disabled' : ''}>
      <span class="service-logo ${id}">${icon(serviceIcons[id])}</span><strong>${esc(name)}</strong></label>
    ${badge(item)}
    <span class="service-meta ${issue ? 'warning' : ''}">${esc(detail)}</span>
    <div class="service-actions">${control}${issue && !oneBot ? '' : `<button class="button link" data-nav="${settings}" aria-label="${esc(name)} · ${id === 'dsh' ? '微信机器人插件' : manage}">${manage}${icon('ChevronRight')}</button>`}</div>
  </li>`;
}
function busySettingsHtml() {
  return `<details class="panel" id="busy-settings">
    <summary><strong>随机忙碌</strong><span class="caption">QQ 和微信个人号私聊 · 全局常规</span>
      <span id="busy-current" class="badge"></span><span id="busy-draft" hidden>未保存</span>
      <span class="busy-edit">调整${icon('ChevronRight')}</span></summary>
    <div class="schedule-link">${scheduleButton('global')}<span id="global-schedule-current" class="caption" role="status"></span></div>
    <form id="busy-form" aria-label="随机忙碌设置">
      <p id="busy-invalid" class="notice warning" role="alert" hidden>忙碌配置无效，已按关闭处理。请核对参数后重新保存。</p>
      <p class="caption">先按联系人、关系、全局的顺序匹配时段。没有命中时段时，再按相同顺序选择常规设置。
        <button type="button" class="button small link" data-nav="persona" data-section="busy">按关系或联系人设置${icon('ChevronRight')}</button></p>
      <p class="caption">每轮自动私聊按概率决定是否多等一会儿，触发后在设定范围内随机选取时长。同一会话的追发共用本次等待，不会发送忙碌提示。</p>
      <div class="busy-fields">
        <div class="field"><label for="busy-probability">触发概率（%）</label>
          <input type="number" id="busy-probability" name="probability" inputmode="decimal" min="0" max="100" step="any" required aria-describedby="busy-percent-note">
          <small id="busy-percent-note">0% 关闭，100% 每轮触发</small></div>
        <div class="field"><label for="busy-min">最短等待（分钟）</label>
          <input type="number" id="busy-min" name="minMinutes" inputmode="decimal" min="0" max="1440" step="any" required aria-describedby="busy-min-note">
          <small id="busy-min-note">支持小数，0.5 分钟即 30 秒</small></div>
        <div class="field"><label for="busy-max">最长等待（分钟）</label>
          <input type="number" id="busy-max" name="maxMinutes" inputmode="decimal" min="0" max="1440" step="any" required aria-describedby="busy-max-note">
          <small id="busy-max-note">上限 1440 分钟，与最短相同时固定等待</small></div>
      </div>
      <p id="busy-error" class="notice error" role="alert" hidden></p>
      <div class="form-footer">
        <p>常规设置从下一轮起生效。保存不会切换接管或启停服务，不影响群聊、手动发送或主动分享。</p>
        <div class="button-row">
          <button type="button" class="button" id="busy-reload">重新读取</button>
          <button type="submit" class="button primary" disabled>保存忙碌设置</button>
        </div>
      </div>
    </form>
  </details>`;
}
const busyKeys = ['probability', 'minMinutes', 'maxMinutes'];
function syncBusySettings() {
  const form = document.getElementById('busy-form');
  const value = state.status.replyControl.busy;
  const current = document.getElementById('busy-current');
  const active = value?.probability > 0 && value.maxMinutes > 0;
  current.classList.toggle('running', active);
  current.textContent = !value ? '读取失败' : value.invalid ? '配置无效' : value.probability === 0 ? '已关闭' :
    `${value.probability}% · ${value.minMinutes === value.maxMinutes ? value.minMinutes : value.minMinutes + '–' + value.maxMinutes} 分钟`;
  document.getElementById('busy-invalid').hidden = !value?.invalid;
  const warning = document.getElementById('busy-error');
  const changed = value && form.dataset.revision !== String(value.revision);
  if (value && !state.dirty && (changed || form.dataset.dirty)) {
    for (const key of busyKeys) form.elements[key].value = value[key];
    form.elements.maxMinutes.setCustomValidity('');
    form.dataset.revision = value.revision;
    warning.hidden = true;
  } else if (changed && state.dirty && !state.saving) {
    warning.textContent = '其他窗口已更改忙碌设置。当前输入已保留，请重新读取后再修改。';
    warning.hidden = false;
  }
  form.dataset.dirty = state.dirty ? 'yes' : '';
  document.getElementById('busy-draft').hidden = !state.dirty;
  for (const key of busyKeys) form.elements[key].disabled = !value || state.saving;
  const save = form.querySelector('[type=submit]');
  save.disabled = !value || (state.dirty ? changed : !value.invalid) || state.saving || state.offline;
  save.textContent = state.saving ? '处理中…' : '保存忙碌设置';
  document.getElementById('busy-reload').disabled = !!state.saving;
}
function bindBusySettings() {
  const form = document.getElementById('busy-form');
  const warning = document.getElementById('busy-error');
  const refreshSchedule=mountSchedule(form.parentElement, {
    api,esc,ask,toast,url:'/api/reply-control/busy/schedule',titles:{global:'全局私聊时段'},
    onCurrent(current,message) {
      const tag=document.getElementById('global-schedule-current');
      tag.textContent=message || (current.window
        ? `当前全局时段 · ${current.window.label} · ${slotSummary(current.window)}`
        : '当前未命中全局时段，可添加上课、晚间或睡眠等安排。');
    }
  });
  form.parentElement.addEventListener('toggle',()=>{if(form.parentElement.open)void refreshSchedule();});
  form.addEventListener('input', () => {
    const { minMinutes, maxMinutes } = form.elements;
    maxMinutes.setCustomValidity(maxMinutes.valueAsNumber < minMinutes.valueAsNumber ? '最长等待不能短于最短等待。' : '');
    state.dirty = busyKeys.some(key => form.elements[key].valueAsNumber !== state.status.replyControl.busy[key]);
    warning.hidden = true;
    syncBusySettings();
  });
  async function transfer(save) {
    if (state.saving) return;
    if (!save && state.dirty && !await ask('重新读取忙碌设置？', '将丢弃本次未保存的修改。', '重新读取', true)) return;
    const body = { revision: Number(form.dataset.revision) };
    for (const key of busyKeys) body[key] = form.elements[key].valueAsNumber;
    state.saving = true;
    warning.hidden = true;
    syncBusySettings();
    try {
      const next = await api('/api/reply-control/busy', save ? { method: 'PUT', body } : {});
      state.status.replyControl.busy = next;
      state.dirty = false;
      delete form.dataset.revision;
      toast(save ? '忙碌设置已保存，下一轮起生效' : '已重新读取忙碌设置');
    } catch (error) {
      warning.textContent = error.message;
      warning.hidden = false;
    } finally {
      state.saving = false;
      syncBusySettings();
    }
  }
  form.addEventListener('submit', event => { event.preventDefault(); void transfer(true); });
  document.getElementById('busy-reload').addEventListener('click', () => void transfer(false));
}
function overview() {
  if (!state.status) return;
  const focus = main.contains(document.activeElement) ? document.activeElement : null;
  const focusKey = focus?.getAttribute('aria-label');
  const rows = filtered(), available = rows.filter(selectable), chosen = selected();
  const stops = chosen.filter(active).length, starts = chosen.length - stops;
  const locked = busy();
  const stats = [['all','全部服务'], ['running','运行中'], ['stopped','未启动'], ['attention','待处理']];
  const summary = `<section class="summary">
    <h1>服务总览</h1>
    <div class="metrics" role="group" aria-label="按服务状态筛选">${stats.map(([id,label]) => {
      const count = state.status.services.filter(item => id === 'all' || category(item) === id).length;
      return `<button class="metric ${id}" data-filter="${id}" aria-label="${label} ${count}" aria-pressed="${state.filter === id}"><strong>${count}</strong><span>${label}</span></button>`;
    }).join('')}</div>
    <img src="/bridge.webp" alt="" width="860" height="424">
  </section>`;
  const html = `${jobsHtml()}
  <section class="panel services">
    <div class="service-toolbar">
      <h2>桥接服务</h2>
      ${state.filter === 'all' ? '' : `<button class="clear-filter" data-filter="all" aria-label="清除筛选">${stats.find(([id]) => id === state.filter)[1]} ${icon('X')}</button>`}
      <span class="caption">已选 ${chosen.length} 项</span>
      <div class="button-row">
        <button class="button" data-action="stop-all" aria-label="停止所选" ${locked || !stops ? 'disabled' : ''}>${icon('Square')}停止所选${stops ? ` (${stops})` : ''}</button>
        <button class="button primary" data-action="start-all" aria-label="启动所选" ${locked || !starts ? 'disabled' : ''}>${icon('Play')}启动所选${starts ? ` (${starts})` : ''}</button>
      </div>
    </div>
    <div class="list-heading">
      <label><input id="select-all" type="checkbox" aria-label="全选当前可操作服务" ${available.length && chosen.length === available.length ? 'checked' : ''} ${locked || !available.length ? 'disabled' : ''}><span>服务名称</span></label>
      <span>运行状态</span><span>状态说明</span><span>操作</span>
    </div>
    <ul aria-label="桥接服务列表">${rows.map(row => serviceRow(row, locked)).join('')}</ul>
    ${rows.length ? '' : '<div class="empty">没有符合筛选条件的服务。<button class="button link" data-filter="all">查看全部</button></div>'}
    <div class="service-note">${icon('Info')}<span>仅操作当前列表中勾选的服务，按依赖顺序启停。</span><button class="button link" data-action="order">查看顺序</button></div>
  </section>
  <div class="lower-grid">
    <section class="panel"><div class="panel-header"><h2>${icon('Activity')}最近动态</h2><button class="button link" data-nav="logs">查看日志 ${icon('ArrowRight')}</button></div>${eventsHtml()}</section>
    <section class="panel shortcuts"><h2>${icon('Zap')}快捷入口</h2><div>
      ${[['tools','FolderOutput','聊天导出'],['insights','ChartNoAxesCombined','互动分析'],['weixin','Bot','微信机器人']].map(([id,glyph,title]) => `<button data-nav="${id}">${icon(glyph)}${title}</button>`).join('')}
    </div></section>
  </div>`;
  // Service polling and filtering must not remount the editable delay settings.
  if (!main.querySelector('#busy-settings')) {
    main.innerHTML = '<div id="overview-summary"></div>' + busySettingsHtml() + '<div id="overview-services"></div>';
    bindBusySettings();
    state.overviewHtml = null;
  }
  syncBusySettings();
  if (state.overviewHtml === summary + html) return;
  main.querySelector('#overview-summary').innerHTML = summary;
  main.querySelector('#overview-services').innerHTML = html;
  state.overviewHtml = summary + html;
  main.querySelector('#select-all').indeterminate = chosen.length > 0 && chosen.length !== available.length;
  if (focusKey) main.querySelector(`[aria-label="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}
function eventsHtml() {
  const rows = (state.status?.events || []).slice(-5).reverse();
  return rows.length ? rows.map(item => `<div class="event ${esc(item.level)}"><time>${new Date(item.time).toLocaleTimeString('zh-CN', { hour12: false })}</time><span>${esc(item.message)}</span></div>`).join('') : '<div class="empty">暂无动态，启停服务后会显示操作记录。</div>';
}

async function refresh(force = false) {
  if (state.loadingStatus) {
    if (force) state.refreshAgain = true;
    return;
  }
  state.loadingStatus = true;
  const refreshButton = document.getElementById('refresh');
  if (force) refreshButton.classList.add('spinning');
  const errorBox = document.getElementById('connection-error');
  const connection = document.getElementById('connection');
  try {
    const previous = state.status;
    const next = await api('/api/status' + (force ? '?refresh=1' : ''), { signal: AbortSignal.timeout(25000) });
    // A cached snapshot can predate the last successful handoff or job submission.
    if (previous?.replyControl?.epoch > next.replyControl.epoch) next.replyControl = previous.replyControl;
    if (!next.replyControl.busy?.invalid && previous?.replyControl?.busy?.revision > next.replyControl.busy?.revision)
      next.replyControl.busy = previous.replyControl.busy;
    if (state.pendingJob && !next.jobs.some(job => job.id === state.pendingJob.id)) {
      next.jobs.push(state.pendingJob);
    }
    state.pendingJob = null;
    state.status = next; state.offline = false;
    if (!state.selectionLoaded) {
      state.selected = new Set(next.services.filter(item => item.canStart).map(item => item.id));
      state.selectionLoaded = true;
    }
    document.getElementById('last-updated').textContent = `${new Date(next.generatedAt).toLocaleTimeString('zh-CN', { hour12: false })} 更新`;
    document.getElementById('demo').hidden = !next.demo;
    connection.textContent = next.demo ? '演示服务已连接' : '本机服务已连接';
    connection.className = 'online'; errorBox.hidden = true;
    renderHandoff();
    if (!previous && state.page !== 'overview') await renderPage();
    else if (state.page === 'overview') overview();
    else if (state.page === 'tools' && (force || state.toolsOffline || JSON.stringify([previous.tools,previous.jobs]) !== JSON.stringify([next.tools,next.jobs]))) updateTools();
    else updateConfigStatus();
  } catch (error) {
    state.offline = true;
    connection.textContent = '状态更新失败'; connection.className = 'offline';
    document.getElementById('reply-toggle').disabled = true;
    if (!state.status) failure(error, 'refresh');
    else {
      if (state.page === 'tools') updateTools();
      errorBox.hidden = false;
      errorBox.textContent = `状态更新失败，以下为上次读取的结果。${error.message}`;
      if (state.page === 'overview') overview();
    }
  } finally {
    state.loadingStatus = false;
    refreshButton.classList.remove('spinning');
    if (state.refreshAgain) { state.refreshAgain = false; void refresh(true); }
  }
}
function updateConfigStatus() {
  const item = service(state.page === 'wechat' ? 'wechat-personal' : state.page);
  const status = main.querySelector('[data-service-status]');
  const portNotice = main.querySelector('#port-notice');
  if (portNotice) {
    const account = service('qq-' + state.tab);
    portNotice.hidden = account?.state !== 'needs-config';
    if (!portNotice.hidden) portNotice.textContent = portIssueText(account);
  }
  if (item && status && status.dataset.value !== JSON.stringify([item.state, item.detail, item.operation, item.url])) {
    status.dataset.value = JSON.stringify([item.state, item.detail, item.operation, item.url]);
    status.innerHTML = badge(item) + nativeLink(item.url, '原生控制台');
    main.querySelector('.page-heading .subtitle').textContent = item.detail;
  }
}
function submitted(job) {
  state.pendingJob = job;
  state.status.jobs.push(job);
  if (state.page === 'overview') overview();
  if (state.page === 'tools') updateTools();
  void refresh(true);
}

const get = (object, key) => key.split('.').reduce((value, field) => value?.[field], object);
function set(object, key, value) { const names = key.split('.'); if (names.some(name => ['__proto__', 'constructor', 'prototype'].includes(name))) throw new Error('字段名称无效。'); let target = object; for (const name of names.slice(0, -1)) target = target[name] ||= {}; target[names[names.length - 1]] = value; }
function field(label, key, options = {}) {
  const value = get(state.draft, key), wide = options.wide ? ' wide' : '', id = `field-${esc(key).replaceAll('.', '-')}`;
  if (options.check) return `<label class="check-field"><input type="checkbox" data-field="${esc(key)}" data-kind="check" ${value ? 'checked' : ''}>${esc(label)}</label>`;
  const attrs = `id="${id}" data-field="${esc(key)}" data-kind="${options.list ? 'list' : options.number ? 'number' : 'text'}" ${options.readonly ? 'readonly' : ''}`;
  return `<div class="field${wide}"><label for="${id}">${esc(label)}</label>${options.list || options.area ? `<textarea ${attrs} ${options.rows ? `rows="${options.rows}"` : ''}>${esc(Array.isArray(value) ? value.join('\n') : value || '')}</textarea>` : options.select ? `<select ${attrs}>${options.select.map(item => `<option value="${esc(item)}" ${String(value) === String(item) ? 'selected' : ''}>${esc(item || '跟随默认')}</option>`).join('')}</select>` : `<input ${attrs} type="${options.number ? 'number' : 'text'}" value="${esc(value ?? '')}" placeholder="${esc(options.placeholder || '')}" ${options.min !== undefined ? `min="${options.min}"` : ''} ${options.max ? `max="${options.max}"` : ''} ${options.required ? 'required' : ''}>`}${options.help ? `<small>${esc(options.help)}</small>` : ''}</div>`;
}
function tabs(items) { return `<div class="tabs" role="tablist">${items.map(([id, label]) => `<button class="tab ${state.tab === id ? 'active' : ''}" role="tab" aria-selected="${state.tab === id}" data-tab="${id}">${esc(label)}</button>`).join('')}</div>`; }
function formFooter(message = '配置修改后需点击保存；连接参数可能需要重启对应桥接。') { return `<div class="form-footer"><p>${esc(message)}</p><div class="button-row"><button class="button" data-action="reload-config">重新读取</button><button class="button primary" data-action="save-config">保存修改</button></div></div><div id="save-result" class="inline-status" aria-live="polite"></div>`; }
async function loadDocument(id) { state.document = await viewApi('/api/config/' + id); state.portRaw = false; state.draft = clone(state.document.value); }
function rawEditor() { return `<div class="field"><label for="raw-config">完整参数 · JSON 编辑</label><textarea id="raw-config" class="code-editor" spellcheck="false">${esc(JSON.stringify(state.draft, null, 2))}</textarea><small>凭据显示为掩码并保留在后端。保存会检查版本并备份，避免覆盖其他窗口的新修改。</small></div>`; }
async function qqPage(id, loading = true) {
  if (loading) { main.innerHTML = heading(pageNames[id], '账号、人设与回复参数分别管理。') + '<div class="loading-panel"><span class="spinner"></span>读取桥接配置</div>'; await loadDocument(id); }
  const active = service(id), native = active?.url ? nativeLink(active.url, '原生控制台') : '';
  let body;
  if (state.tab === 'common') body = `<h2 class="form-title">账号与访问范围</h2><div class="editor-grid">${field('接入账号', 'snowluma.expectedSelfQQ', { readonly: true, help: '此实例固定的 QQ 身份，避免大号与小号串号。' })}${field('管理员账号', 'ownerQQ', { readonly: true })}${field('允许代聊的好友', 'allow.private', { list: true, help: '每行一个 QQ 号；大号仅处理白名单好友，小号只允许管理员。' })}${field('不回复的好友', 'deny.private', { list: true })}</div><h2 class="form-title">模型与回复节奏</h2><div class="editor-grid">${field('DSH 提供方', 'dsh.provider')}${field('模型', 'dsh.model')}${field('思考强度', 'dsh.reasoningEffort', { select: ['', 'low', 'medium', 'high', 'max'] })}${field('连续发送间隔 / ms', 'sendDelayMs', { number: true, min: 0 })}${field('二代轮询间隔 / ms', 'socialV2.autoReplyCheckMs', { number: true, min: 1000 })}${field('人物卡注入上限 / 字符', 'role.maxInjectChars', { number: true, min: 1000 })}</div>${formFooter()}`;
  else if (state.tab === 'persona') {
    const roles = await viewApi(`/api/qq/${id}/roles`); state.role = roles;
    body = `<div class="editor-grid"><div class="field"><label for="role-select">当前人物卡</label><select id="role-select"><option value="">不使用人物卡</option>${roles.roles.map(role => `<option ${roles.current.role === role ? 'selected' : ''}>${esc(role)}</option>`).join('')}</select><small>大号和小号可以分别选择不同的人物卡。</small></div><div class="field"><label for="role-mode">发言状态</label><select id="role-mode"><option value="active" ${roles.current.mode === 'active' ? 'selected' : ''}>正常处理</option><option value="silent" ${roles.current.mode === 'silent' ? 'selected' : ''}>静默</option></select></div></div><div class="button-row"><button class="button primary" data-action="set-role">应用到运行实例</button><button class="button" data-action="read-role">编辑人物卡正文</button></div><div id="role-editor"></div><div class="notice">人物卡是语气与表达设定，工具权限仍由桥接的安全预设控制。此处不修改全局 QQ 运行模式。</div>`;
  } else if (state.tab === 'v2') body = `<div class="field"><label for="v2-config">二代仿真参数</label><textarea id="v2-config" class="code-editor" spellcheck="false">${esc(JSON.stringify(state.draft.socialV2 || {}, null, 2))}</textarea><small>保留未修改的字段。保存后尝试通过现有 QQBridge 管理接口热更新。</small></div>${formFooter()}`;
  else body = rawEditor() + formFooter();
  main.innerHTML = heading(pageNames[id], active?.detail || '桥接参数管理', `<span data-service-status>${active ? badge(active) : ''}${native}</span>`) + tabs([['common', '常用参数'], ['persona', '人物与角色'], ['v2', '二代仿真'], ['raw', '完整配置']]) + `<section class="panel">${body}<div class="path-box">配置位置：${esc(state.document.file)}</div></section>`;
}
async function wechatPage(loading = true) {
  const mapping = { common: 'wechat-settings', persona: 'wechat-personas', rules: 'wechat-rules', policy: 'wechat-policy', raw: 'wechat-settings' };
  if (loading) { main.innerHTML = heading('微信个人号代聊', '用当前登录的微信号处理已选对象，远程机器人入口独立管理。') + '<div class="loading-panel"><span class="spinner"></span>读取本机微信配置</div>'; if (state.tab !== 'sessions') await loadDocument(mapping[state.tab] || 'wechat-settings'); }
  let body;
  if (state.tab === 'common') body = `<div class="notice">接收好友填写对方的准确显示名称；本人昵称和账号目录填写你电脑端当前登录的账号。默认不把好友消息交给具备本地操作权限的 Agent。</div><div class="editor-grid">${field('接收好友的备注 / 昵称', 'wechat.master_chat', { help: '当前启动配置选择一位私聊对象；更多好友可在运行后的会话管理中开启。' })}${field('本人微信昵称', 'wechat.self_nick')}${field('本人账号数据目录名', 'wechat.bot_account', { help: '填写含 db_storage 子目录的账号文件夹名，保留实际后缀。' })}${field('本人其他昵称', 'wechat.self_nick_aliases', { list: true })}${field('允许处理的群聊', 'wechat.group_chats', { list: true, help: '每行一个准确群名，默认只在被 @ 时回复。' })}</div><h2 class="form-title">回复设置</h2><div class="editor-grid">${field('最长回复 / 字符', 'behavior.max_reply_chars', { number: true, min: 1 })}${field('历史消息条数', 'behavior.max_history_msgs', { number: true, min: 0 })}${field('DSH 超时 / 秒', 'llm.dsh_timeout', { number: true, min: 10 })}</div>${field('忽略本人已发送的消息', 'wechat.ignore_self', { check: true })}${field('群聊主动参与（按原项目策略）', 'behavior.group_active_speak', { check: true })}${formFooter('保存后，下次启动生效。先核对账号与联系人，再使用总览中的启动按钮。')}`;
  else if (state.tab === 'sessions') {
    try {
      const result = await viewApi('/api/wechat/sessions'); const rows = result.sessions || result.data || [];
      body = `<h2>在线会话</h2><p class="subtitle">逐个选择要代聊的好友或群。开启后收到的新消息会交给 DSH 处理并回复。</p>${Array.isArray(rows) ? rows.map(row => `<div class="panel-header"><div><h3>${esc(row.nick || row.chat_id)}</h3><small>${esc(row.kind || '')}</small></div><button class="button small ${row.listen ? 'danger' : 'primary'}" data-wechat-listen="${esc(row.chat_id)}" data-enabled="${row.listen ? 'false' : 'true'}">${row.listen ? '停止代聊' : '开启代聊'}</button></div>`).join('') || '<div class="empty">没有可管理的微信会话。</div>' : '<div class="empty">暂时没有会话列表。</div>'}`;
    } catch (error) { if (error === outdated) throw error; body = `<div class="notice warning">${esc(error.message)}</div><p class="subtitle">先填写账号配置并启动微信个人号桥接，再在这里选择好友。</p>`; }
  }
  else if (state.tab === 'persona') body = `<div class="editor-grid">${field('默认人设名称', 'default_mask', { select: Object.keys(state.draft.masks || {}) })}${field('默认人设内容', `masks.${state.draft.default_mask}.persona`, { area: true, wide: true, rows: 12 })}</div><div class="notice">这里的文本用于表达方式。个人 Prompt 需要先审阅，再粘贴到对应人设；不会自动把导出聊天作为事实记忆。</div>${rawEditor()}${formFooter('人设参数保存在本机。运行实例需要重新读取或重启后应用。')}`;
  else body = rawEditor() + formFooter();
  const active = service('wechat-personal');
  main.innerHTML = heading('微信个人号代聊', active?.detail || '账号、联系人与人设管理', `<span data-service-status>${active ? badge(active) : ''}${nativeLink(active?.url, '原生控制台')}</span>`) + tabs([['common', '账号与回复'], ['sessions', '选择会话'], ['persona', '人设内容'], ['rules', '聊天规则'], ['policy', '权限策略'], ['raw', '完整参数']]) + `<section class="panel">${body}${state.tab !== 'sessions' ? `<div class="path-box">配置位置：${esc(state.document.file)}</div>` : ''}</section>`;
}
const portIssueText = account => account.detail + '。请核对下面的配置，或在其他程序释放端口后刷新状态。';
async function snowPage(loading = true) {
  if (loading) { main.innerHTML = heading('SnowLuma', '管理 QQ 接入、OneBot 参数和本机运行设置。') + '<div class="loading-panel"><span class="spinner"></span>读取配置</div>'; if (state.tab !== 'login' && state.tab !== 'processes') await loadDocument(({ common: 'snowluma-runtime', main: 'snowluma-account-main', small: 'snowluma-account-small' })[state.tab] || 'snowluma-runtime'); }
  let body;
  if (state.tab === 'login') body = `<h2>连接 SnowLuma 管理接口</h2><p class="subtitle">密码只提交给本机 SnowLuma，管理会话保存在后端内存中。</p><form id="snow-login" class="editor-grid"><div class="field"><label for="snow-password">WebUI 密码</label><input id="snow-password" name="password" type="password" autocomplete="current-password" required></div><div class="field"><label for="snow-totp">双重验证代码（如已启用）</label><input id="snow-totp" name="totp" inputmode="numeric" autocomplete="one-time-code"></div><div><button class="button primary" type="submit">登录管理接口</button></div></form><div class="notice">首次协议确认、初始密码修改等仍在原生控制台完成。管理端口会动态发现，不固定使用历史端口。</div>`;
  else if (state.tab === 'processes') {
    let result;
    try { result = await viewApi('/api/snowluma/processes'); } catch (error) { if (error === outdated) throw error; result = { error: error.message }; }
    const rows = result.processes || result.data?.processes || result.data;
    body = `<h2>QQ 客户端接入</h2><p class="subtitle">加载、卸载只在你点击对应操作时执行；不会替你完成账号扫码。</p>${Array.isArray(rows) ? rows.map(item => `<div class="panel-header"><div><h3>${esc(item.name || item.processName || 'QQ 客户端')} · PID ${esc(item.pid || item.processId)}</h3><small>${esc(item.status || item.hookStatus || '')}</small></div><div class="button-row"><button class="button small" data-hook="load" data-pid="${esc(item.pid || item.processId)}">加载接入</button><button class="button small" data-hook="refresh" data-pid="${esc(item.pid || item.processId)}">刷新</button><button class="button small danger" data-hook="unload" data-pid="${esc(item.pid || item.processId)}">卸载接入</button></div></div>`).join('') || '<div class="empty">没有发现 QQ 客户端，请先登录 QQ。</div>' : `<div class="notice ${result.error ? 'warning' : ''}">${esc(result.error || '原生接口返回了其他结构，请在下方查看。')}</div><pre class="log-box">${esc(JSON.stringify(result, null, 2))}</pre>`}`;
  } else if (state.tab === 'common') body = `<div class="editor-grid">${field('期望管理端口', 'webuiPort', { number: true, min: 1024, help: '端口被占用时，SnowLuma 可能选择后续可用端口。' })}${field('管理监听地址', 'webuiHost', { select: ['127.0.0.1', 'localhost', '::1'] })}${field('日志保留 / 天', 'logRetainDays', { number: true, min: 1 })}${field('日志总大小 / MB', 'logMaxTotalMb', { number: true, min: 1 })}</div>${field('按账号分别保存日志', 'logPerUin', { check: true })}${field('SnowLuma 启动时自动加载 QQ 接入', 'hookAutoLoad', { check: true })}${formFooter('运行参数保存后需重启 SnowLuma。当前 QQ 桥接不会被自动中断。')}`;
  else {
    const account = service('qq-' + state.tab);
    const notice = `<div id="port-notice" class="notice warning" ${account?.state === 'needs-config' ? '' : 'hidden'}>${account ? esc(portIssueText(account)) : ''}</div>`;
    const networks = state.draft.networks;
    const hasPorts = networks?.httpServers?.[0] && networks?.wsServers?.[0];
    const raw = !hasPorts || state.portRaw;
    const options = {number:true, min:1024, max:65535, required:true};
    body = `<div class="panel-header"><h2>${state.tab === 'main' ? '大号' : '小号'} OneBot</h2>
      ${hasPorts ? `<button class="button small" data-action="switch-editor">${raw ? '返回端口设置' : '编辑完整 JSON'}</button>` : ''}</div>
      ${notice}${raw ? rawEditor() : `<div class="editor-grid">
        ${field('HTTP 端口', 'networks.httpServers.0.port', options)}
        ${field('WebSocket 端口', 'networks.wsServers.0.port', options)}
      </div><p class="subtitle">桥接启动时读取每种连接的第一项，两个端口需要互不相同。其他连接和凭据保持原值。</p>`}
      ${formFooter('保存后请核对应用结果，必要时重新启动对应实例。')}`;
  }
  main.innerHTML = heading('SnowLuma', service('snowluma')?.detail || 'QQ 客户端接入与 OneBot 网关', `<span data-service-status>${service('snowluma') ? badge(service('snowluma')) : ''}${nativeLink(state.status?.snowUrl, '原生控制台')}</span>`) + tabs([['common', '运行参数'], ['main', '大号 OneBot'], ['small', '小号 OneBot'], ['login', '管理登录'], ['processes', 'QQ 接入']]) + `<section class="panel">${body}${state.document && !['login', 'processes'].includes(state.tab) ? `<div class="path-box">配置位置：${esc(state.document.file)}</div>` : ''}</section>`;
}
let closeWeixin;
async function weixinPage() {
  main.innerHTML = heading('微信机器人入口', '通过 dsh-im 管理微信机器人。个人号代聊在“微信个人号”中单独设置。', nativeLink(state.status?.dshUrl, '打开 DSH')) + '<div id="weixin-panel"><div class="loading-panel">读取微信插件状态</div></div>';
  const root = document.getElementById('weixin-panel');
  const { mountWeixin } = await import('./weixin-ui.js').catch(() => {
    throw new Error('无法加载微信机器人管理模块，请重启 Bridge Studio 控制台并刷新网页。');
  });
  if (!root.isConnected) return;
  closeWeixin = mountWeixin(root, {
    api, toast, esc, icon, setDirty: value => { state.dirty = value; }, setSaving: value => { state.saving = value; },
  });
}
async function logsPage() {
  const id = state.logId || 'control';
  const { text } = await viewApi('/api/logs?id=' + encodeURIComponent(id));
  state.logText = text;
  main.innerHTML = heading('运行日志', '查看控制台操作记录和各服务最近的程序输出。', `<button class="button" data-action="reload-page">${icon('RefreshCw')}刷新日志</button>`)
    + `<section class="panel"><div class="panel-header log-toolbar">
      <select id="log-source" aria-label="日志来源" class="toolbar-select"><option value="control">控制台操作记录</option>${(state.status?.services || []).map(item => `<option value="${item.id}" ${id === item.id ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select>
      <label>${icon('Search')}<input type="search" id="log-find" placeholder="筛选日志关键词" aria-label="筛选日志关键词" value="${esc(state.logFind)}"></label>
    </div><pre class="log-box" tabindex="0"></pre></section>`;
  filterLogs();
}
function filterLogs() {
  const query = (state.logFind || '').trim().toLowerCase();
  main.querySelector('.log-box').textContent = !state.logText ? '暂时没有日志。' :
    state.logText.split('\n').filter(line => line.toLowerCase().includes(query)).join('\n') || '没有匹配的日志。';
}
const toolTabs = [['qq','QQ 导出'], ['wechat','微信导出'], ['jobs','导出任务'], ['processing','个人 Prompt 与工具']];
function toolsPage() {
  main.innerHTML = heading('聊天导出', '选择平台和会话后创建导出，任务进度和结果保存在本机。')
    + `<div class="tabs" role="tablist" aria-label="导出方式">${toolTabs.map(([id,label]) => `<button class="tab" role="tab" data-tool-tab="${id}">${label}</button>`).join('')}</div>
      <div id="tool-feedback"></div>
      <section id="exports-workbench" class="exports-workbench"></section>
      <div id="tool-options"></div>`;
  mountExports(document.getElementById('exports-workbench'), { api, toast, esc, onSubmitted: () => switchTool('jobs') });
  switchTool(state.toolTab || 'qq');
}
function switchTool(id) {
  state.toolTab = id;
  if (state.page !== 'tools') return;
  main.querySelectorAll('[data-tool-tab]').forEach(tab => {
    const current = tab.dataset.toolTab === id;
    tab.classList.toggle('active', current);
    tab.setAttribute('aria-selected', String(current));
  });
  document.getElementById('exports-workbench').dataset.channel = id;
  document.getElementById('tool-options').hidden = id === 'jobs';
  updateTools();
}
function updateTools() {
  const options = document.getElementById('tool-options');
  if (!options) return;
  const card = (id, title, description, open) => {
    const tool = state.status.tools.find(row => row.id === id) || {state:'stopped'};
    const running = active(tool);
    return `<section class="panel tool-block"><div class="panel-header"><h2>${title}</h2>${badge(tool)}</div><p class="subtitle">${description}</p>
      <div class="action-row"><button class="button small" data-chat-tool="${id}" data-tool-operation="${running ? 'stop' : 'start'}" ${busy() ? 'disabled' : ''}>${icon(running ? 'Square' : 'Play')}${running ? '停止' : '启动'}</button>${open ? `<button class="button small" data-tool="${id}-open">原导出页面 ${icon('ArrowUpRight')}</button>` : ''}</div></section>`;
  };
  const viewer = card('qq-viewer', 'QQ 聊天查看器', '浏览已有导出记录，无需重新登录 QQ。', true);
  const native = ['snowluma','qq-main','qq-small','wechat-personal','dsh'].map(id => nativeLink(service(id)?.url, service(id)?.name)).join('');
  const groups = {
    qq: `${card('qq-exporter', 'QQ 实时提取器', '与 SnowLuma 不能同时接入同一 QQ。先准备导出，再退出普通 QQ，用提取器启动并登录。', true)}
      <div class="notice warning">准备导出会暂停自动回复，并停止两条 QQ 桥接和 SnowLuma。<button class="button small" data-action="prepare-qq-export" ${busy() ? 'disabled' : ''}>准备 QQ 导出</button></div>
      ${viewer}`,
    wechat: `${card('wechat-export', '微信原导出窗口', '也可以使用原来的图形工具，在独立窗口中导出。', false)}
      <section class="panel tool-block"><h2>微信导出目录</h2><div class="action-row"><button class="button" data-tool="exports">打开导出目录 ${icon('ArrowUpRight')}</button></div></section>`,
    processing: `<section class="panel tool-block"><h2>个人记忆</h2><p class="subtitle">将个人 Prompt 和审核后的联系人记忆用于私聊。</p><div class="action-row"><button class="button primary" data-nav="persona">查看个人记忆</button></div></section>
      <section class="panel tool-block"><h2>微信个人 Prompt</h2><p class="subtitle">从已核对本人身份的聊天 JSON 生成新草稿。</p>
      <div class="action-row"><button class="button primary" data-tool="wechat-prompt">选择文件并生成</button><button class="button" data-tool="persona">Prompt 目录</button><button class="button" data-tool="exports">微信导出目录</button></div></section>
      <section class="panel tool-block"><h2>QQ 表达分析</h2><p class="subtitle">按原有记录格式和联系人范围生成本地分析。</p>
      <div class="action-row"><button class="button primary" data-tool="qq-process">生成分析</button><button class="button" data-tool="qq-analysis">分析目录</button><button class="button" data-tool="qq-exports">QQ 导出目录</button></div></section>
      <section class="panel tool-block"><h2>原管理页面</h2><div class="action-row">${native || '<span class="caption">暂无可用的原管理页面，启动相应服务后可在这里打开。</span>'}</div></section>`,
  };
  document.getElementById('tool-feedback').innerHTML = jobsHtml();
  options.innerHTML = groups[state.toolTab] || '';
  state.toolsOffline = state.offline;
}
function renderHandoff() {
  const value = state.status?.replyControl, button = document.getElementById('reply-toggle');
  if (!value) return;
  const pending = value.pending || value.barrierPending;
  const coverage = (value.adapters || []).filter(row => row.online).length;
  const title = pending ? (value.enabled ? '正在恢复接管' : '正在确认暂停') : value.enabled ? 'DSH 接管' : '本人接管';
  const warning = value.unprotected?.length ? '部分进程尚未加载接管保护，请重启对应桥接。' :
    pending ? '通道正在处理旧任务，请等待接管状态确认。' :
    state.status.weixinNeedsReload ? '未能核对微信机器人接管保护。请检查 DSH 中本地 IM 插件的加载状态，当前接入操作已锁定。' : '';
  document.getElementById('handoff-title').title = `${coverage} 个通道已接入保护`;
  state.handoffInfo = `${title}，${coverage} 个通道已接入保护。\n\n关闭自动回复后，已连接的通道继续监听并保留上下文。恢复后 DSH 会根据新上下文重新判断是否回复。已提交到平台的消息无法撤回。`;
  document.getElementById('handoff-bar').classList.toggle('enabled', value.enabled);
  document.getElementById('handoff-title').textContent = title;
  document.querySelector('.handoff-info').title = `${coverage} 个通道已接入保护，查看接管说明`;
  const alert = document.getElementById('handoff-warning');
  alert.hidden = !warning; alert.textContent = warning;
  button.setAttribute('aria-checked', String(value.enabled));
  button.disabled = state.offline || state.replyChanging || (!value.enabled && !!(pending || value.unprotected?.length));
}
async function renderPage(loading = true) {
  const view = ++state.view;
  try {
    if (state.page === 'overview') {
      overview();
      if (state.tab === 'busy') document.getElementById('busy-settings').open = true;
      return;
    }
    if (state.page.startsWith('qq-')) return await qqPage(state.page, loading);
    if (state.page === 'wechat') return await wechatPage(loading);
    if (state.page === 'snowluma') return await snowPage(loading);
    if (state.page === 'weixin') return await weixinPage();
    if (state.page === 'logs') return await logsPage();
    if (state.page === 'tools') return toolsPage();
    if (state.page === 'persona') {
      main.innerHTML = heading('个人记忆', '按关系和联系人整理资料，在“预览与启用”选择回复用的 Prompt 和知识库。',
        `<button class="button" data-nav="insights" data-section="import">${icon('FolderOutput')}导入聊天</button>`) + '<div id="persona-workbench"></div>';
      return await mountPersona(main.querySelector('#persona-workbench'), { api, toast, esc, ask, icon,
        datasetId:['common','busy'].includes(state.tab) ? '' : state.tab, openBusy:state.tab === 'busy', setDirty:value=>{state.dirty=value;} });
    }
    if (state.page === 'insights') {
      main.innerHTML = heading('双方互动分析', '查看联系节奏、话题和回应，按需回看原文。') + '<div id="insights-workbench"></div>';
      await mountInsights(document.getElementById('insights-workbench'), { api, toast, esc });
      const panel=main.querySelector('#insight-import-panel');
      if (panel && state.tab==='import') { panel.open=true; panel.scrollIntoView({block:'start'}); }
      return;
    }
  } catch (error) { if (view === state.view && error !== outdated) failure(error); }
}
const mobile = matchMedia('(max-width: 820px)');
function menu(open) {
  document.body.classList.toggle('nav-open', open);
  document.querySelector('.scrim').hidden = !open || !mobile.matches;
  document.getElementById('menu-toggle').setAttribute('aria-expanded', String(open));
  document.getElementById('sidebar').inert = !open;
  document.querySelector('.workspace').inert = mobile.matches && open;
  if (mobile.matches && open) document.querySelector('.nav-item.active').focus();
}
async function allowDiscard() {
  if (!await leaveSchedule()) return false;
  if (state.saving) { toast('正在保存，请稍候。'); return false; }
  if (!state.dirty) return true;
  if (!await ask('有未保存的修改', '继续操作会丢弃当前页尚未保存的内容。', '放弃修改', true)) return false;
  state.dirty = false;
  return true;
}
async function navigate(page, section = 'common', push = true) {
  if (!Object.hasOwn(pageNames, page)) page = 'overview';
  if (!await allowDiscard()) {
    if (!push) history.replaceState(null, '', '#' + state.page);
    return;
  }
  closeWeixin?.(); closeWeixin = null;
  state.page = page; state.tab = section; state.document = null; state.draft = null; state.roleDocument = null;
  if (push && location.hash !== '#' + page) history.pushState(null, '', '#' + page);
  document.title = pageNames[page] + ' · Bridge Studio';
  document.getElementById('breadcrumb-current').textContent = pageNames[page];
  document.getElementById('breadcrumb-group').textContent = ['overview','logs'].includes(page) ? '工作台' : ['tools','insights','persona'].includes(page) ? '聊天数据' : '通道配置';
  document.querySelectorAll('.nav-item').forEach(button => {
    const current = button.dataset.nav === page;
    button.classList.toggle('active', current);
    if (current) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  });
  if (mobile.matches) menu(false);
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
  if (state.status) await renderPage();
}
async function saveConfig(button) {
  if (!state.document) return;
  for (const input of main.querySelectorAll('input[data-field]')) if (!input.reportValidity()) return;
  const raw = document.getElementById('raw-config'), v2 = document.getElementById('v2-config');
  let value = state.draft;
  try { if (raw) value = JSON.parse(raw.value); if (v2) value.socialV2 = JSON.parse(v2.value); }
  catch { throw new Error('JSON 格式不正确，请检查括号、逗号与引号。'); }
  if (state.document.id.startsWith('snowluma-account-')) {
    const http = value?.networks?.httpServers?.[0]?.port, ws = value?.networks?.wsServers?.[0]?.port;
    if (http && http === ws) throw new Error('HTTP 和 WebSocket 不能使用同一端口。');
  }
  const edit = state.edit;
  state.saving = true;
  const savingId = state.document.id, savingPage = state.page;
  button.disabled = true; button.textContent = '正在保存…';
  try {
    const result = await api('/api/config/' + savingId, { method: 'PUT', body: { value, revision: state.document.revision } });
    if (state.page === savingPage && state.document?.id === savingId) {
      state.document = result;
      if (state.edit === edit) { state.dirty = false; state.draft = clone(result.value); }
      void refresh(true);
      const output = document.getElementById('save-result');
      if (output) output.textContent = state.dirty ? '上次修改已保存，仍有新的修改待保存。' : result.detail || '已保存';
    }
    toast('配置已保存');
  } finally { state.saving = false; button.disabled = false; button.textContent = '保存修改'; }
}
async function submitOperation(url, body) {
  if (busy()) return;
  state.submitting = true;
  try {
    const job = await api(url, { method: 'POST', body });
    submitted(job);
  } finally {
    state.submitting = false;
    if (state.page === 'overview') overview();
    if (state.page === 'tools') updateTools();
  }
}
async function perform(action, ids) {
  if (busy() || !ids.length) return;
  const names = ids.map(id => service(id).name).join('、');
  if (action === 'stop' && !await ask('停止桥接服务？', `将停止${names}，正在处理的消息可能中断。DSH 和 QQ、微信客户端会保留。`, '确认停止', true)) return;
  if (action === 'start' && state.status.replyControl.enabled && !await ask('自动回复已开启', `将启动${names}。通道就绪后 DSH 可能向已配置的联系人回复。`, '确认启动')) return;
  await submitOperation('/api/services', { action, ids });
}
document.addEventListener('input', event => {
  if (event.target.id === 'log-find') { state.logFind = event.target.value; filterLogs(); return; }
  if (event.target.matches('[data-field],#raw-config,#v2-config,#role-content')) {
    state.dirty = true; state.edit = (state.edit || 0) + 1;
    const output = document.getElementById('save-result');
    if (output) output.textContent = '有未保存的修改';
  }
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
  const target = event.target;
  if (target.dataset.selectService) changeSelection([service(target.dataset.selectService)], target.checked);
  if (target.id === 'select-all') changeSelection(filtered(), target.checked);
  if (target.id === 'log-source') { state.logId = target.value; await renderPage(); }
});
document.addEventListener('click', async event => {
  const target = event.target.closest('button,a'); if (!target) return;
  try {
    if (target.dataset.nav) {
      event.preventDefault();
      if (mobile.matches) menu(false);
      const section = target.dataset.nav === 'persona' ? target.dataset.section || main.querySelector('#insight-dataset')?.value || 'common' : target.dataset.section;
      return await navigate(target.dataset.nav, section);
    }
    if (target.dataset.filter) {
      state.filter = state.filter === target.dataset.filter ? 'all' : target.dataset.filter;
      return overview();
    }
    if (target.dataset.toolTab) return switchTool(target.dataset.toolTab);
    if (target.dataset.tab) {
      if (target.dataset.tab === state.tab || !await allowDiscard()) return;
      state.tab = target.dataset.tab; state.roleDocument = null;
      await renderPage();
      main.querySelector('.tab.active')?.focus({ preventScroll: true });
      return;
    }
    if (target.dataset.tool) { await api('/api/tools', { method: 'POST', body: { id: target.dataset.tool } }); return toast('已打开本机工具'); }
    if (target.dataset.chatTool) {
      if (busy()) return;
      if (target.dataset.toolOperation === 'stop' && !await ask('停止聊天工具', '正在导出时，请先等待任务完成。', '确认停止', true)) return;
      return await submitOperation('/api/chat-tools', { action: target.dataset.toolOperation, ids: [target.dataset.chatTool] });
    }
    if (target.dataset.wechatListen) { const enabled = target.dataset.enabled === 'true'; if (enabled && !await ask('确认开启代聊？', '自动回复开启时，DSH 将处理此会话的新消息。', '开启代聊')) return; await api('/api/wechat/session', { method: 'POST', body: { id: target.dataset.wechatListen, action: 'listen', payload: { enabled } } }); toast(enabled ? '已开启此会话代聊' : '已停止此会话代聊'); if (target.isConnected) await renderPage(); return; }
    if (target.dataset.hook) { if (!await ask('QQ 客户端接入', `确认对 PID ${target.dataset.pid} 执行${target.dataset.hook === 'load' ? '加载' : target.dataset.hook === 'unload' ? '卸载' : '刷新'}接入？`, '确认操作')) return; await api('/api/snowluma/hook', { method: 'POST', body: { pid: Number(target.dataset.pid), action: target.dataset.hook } }); return toast('接入操作已提交'); }
    const action = target.dataset.action;
    if (action === 'handoff-info') return await ask('回复接管', state.handoffInfo || '正在读取通道状态。');
    if (action === 'order') return await ask('服务启停顺序', '启动顺序为 DeepSeek Harness → SnowLuma → QQ 大号 → QQ 小号 → 微信个人号。只处理勾选项，已运行的实例会保留。\n\n停止时顺序相反，保留 DSH 和 QQ、微信客户端。微信机器人随 DSH 加载。\n\n服务启停与自动回复开关相互独立。');
    if (action === 'dismiss') {
      state.dismissed = state.status.jobs.at(-1)?.id;
      return state.page === 'overview' ? overview() : updateTools();
    }
    if (action === 'reply-toggle') {
      const current = state.status?.replyControl;
      if (state.offline || state.replyChanging || !current) return;
      if (!current.enabled && !await ask('开启 DSH 自动回复？', '允许已配置的通道根据最新上下文判断并向联系人回复。此设置在重启后仍会保留。', '开启自动回复')) return;
      state.replyChanging = true; target.disabled = true;
      try {
        state.status.replyControl = await api('/api/reply-control', { method: 'PUT', body: { enabled: !current.enabled, epoch: current.epoch } });
        toast(state.status.replyControl.enabled ? '已开启自动回复' : '已请求暂停自动回复，请留意通道状态');
      } finally { state.replyChanging = false; renderHandoff(); await refresh(true); }
      return;
    }
    if (action === 'prepare-qq-export') {
      if (!await ask('准备 QQ 导出？', '这会暂停所有自动回复，停止两条 QQ 桥接和 SnowLuma。完成后请自行退出普通 QQ，再用提取器登录。', '暂停并准备导出', true)) return;
      return await submitOperation('/api/prepare-qq-export', {});
    }
    if (action === 'start-all' || action === 'stop-all') {
      const start = action === 'start-all';
      return await perform(start ? 'start' : 'stop', selected().filter(item => active(item) !== start).map(item => item.id));
    }
    if (action === 'start-service' || action === 'stop-service') return await perform(action === 'start-service' ? 'start' : 'stop', [target.dataset.service]);
    if (action === 'refresh') return await refresh(true);
    if (action === 'reload-page' || action === 'reload-config') { if (await allowDiscard()) await renderPage(); return; }
    if (action === 'switch-editor') {
      if (state.saving) return;
      if (state.portRaw) {
        let value;
        try { value = JSON.parse(main.querySelector('#raw-config').value); }
        catch { throw new Error('JSON 格式不正确，请检查后重试。'); }
        if (!value?.networks?.httpServers?.[0] || !value?.networks?.wsServers?.[0]) throw new Error('请先配置 HTTP 和 WebSocket 连接。');
        state.draft = value;
      }
      state.portRaw = !state.portRaw;
      return await renderPage(false);
    }
    if (action === 'save-config') return await saveConfig(target);
    if (action === 'set-role') { await api(`/api/qq/${state.page}/roles`, { method: 'POST', body: { role: document.getElementById('role-select').value || null, mode: document.getElementById('role-mode').value } }); return toast('运行实例的人物与发言状态已更新'); }
    if (action === 'read-role') { const name = document.getElementById('role-select').value; if (!name) throw new Error('请先选择一张人物卡。'); if (!await allowDiscard()) return; state.roleDocument = await viewApi('/api/role-document?name=' + encodeURIComponent(name)); document.getElementById('role-editor').innerHTML = `<div class="field"><label for="role-content">${esc(name)} · 人物卡正文</label><textarea id="role-content" class="code-editor persona-editor">${esc(state.roleDocument.text)}</textarea></div><div class="form-footer"><span>人物卡可能被多个实例共用，保存前请核对名称。</span><button class="button primary" data-action="save-role-content">保存人物卡正文</button></div>`; }
    if (action === 'save-role-content') {
      const edit = state.edit; target.disabled = true;
      try {
        const result = await api('/api/role-document', { method: 'PUT', body: { ...state.roleDocument, text: document.getElementById('role-content').value } });
        if (target.isConnected) { state.roleDocument.revision = result.revision; state.dirty = state.edit !== edit; }
        toast(result.detail);
      } finally { target.disabled = false; }
      return;
    }
  } catch (error) { if (error !== outdated) toast(error.message, true); }
});
document.addEventListener('submit', async event => {
  if (event.target.id === 'snow-login') {
    event.preventDefault(); const data = new FormData(event.target), button = event.target.querySelector('button'); button.disabled = true;
    try { await api('/api/snowluma/login', { method: 'POST', body: { password: data.get('password'), ...(data.get('totp') ? { totp: data.get('totp') } : {}) } }); event.target.reset(); toast('SnowLuma 管理接口已连接'); await refresh(true); }
    catch (error) { toast(error.message, true); } finally { button.disabled = false; }
  }
});
document.getElementById('refresh').addEventListener('click', () => refresh(true));
const menuButton = document.getElementById('menu-toggle');
menu(!mobile.matches);
mobile.addEventListener('change', () => menu(!mobile.matches));
menuButton.addEventListener('click', () => menu(!document.body.classList.contains('nav-open')));
function closeMenu() { menu(false); menuButton.focus(); }
document.querySelector('.scrim').addEventListener('click', closeMenu);
document.querySelector('.skip-link').addEventListener('click', event => { event.preventDefault(); main.focus(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && mobile.matches && document.body.classList.contains('nav-open')) closeMenu();
  const list = event.target.closest('[role=tablist]');
  if (list && ['ArrowRight','ArrowLeft','Home','End'].includes(event.key)) {
    event.preventDefault();
    const tabs = [...list.querySelectorAll('[role=tab]')];
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length-1 :
      (tabs.indexOf(event.target) + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[index].focus(); tabs[index].click();
  }
});
window.addEventListener('beforeunload', event => { if (state.dirty || scheduleDirty()) { event.preventDefault(); event.returnValue = true; } });
window.addEventListener('hashchange', () => navigate(location.hash.slice(1), 'common', false));
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
void navigate(location.hash.slice(1), 'common', false);
void refresh();
setInterval(() => { if (!document.hidden) void refresh(); }, 4000);
