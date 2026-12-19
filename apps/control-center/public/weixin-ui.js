const phases = {
  starting: '正在获取二维码', pending: '请用手机微信扫码', scanned: '已扫码，等待手机确认',
  needs_verification: '请输入配对验证码', connecting: '正在连接微信机器人',
  connected: '绑定已完成', expired: '二维码已过期', failed: '绑定未完成', cancelled: '绑定已取消',
};
const waiting = new Set(['starting', 'pending', 'scanned', 'needs_verification', 'connecting']);

// dsh-im uses status for an individual attempt and state for the account list.
// Older adapters and the offline demo also use state for an attempt.
export function readAttempt(result) {
  const status = result?.status ?? result?.state;
  if (!result?.attemptId || !Object.hasOwn(phases, status)) throw new Error('微信插件返回的扫码状态无法识别，请重新读取连接状态。');
  const image = result.qrCodeDataUrl || result.qrDataUrl || result.qrcodeDataUrl || result.qrcode;
  return {
    attemptId: result.attemptId, status, demo: result.demo === true,
    image: typeof image === 'string' && /^data:image\/(png|webp);base64,[A-Za-z0-9+/]+=*$/i.test(image) ? image : '',
    error: result.error?.message, botId: result.botId, expiresAt: result.expiresAt,
    wait: Math.max(500, Math.min(5000, Number(result.pollIntervalMs) || 1000)),
  };
}

export function botLabel(account) {
  const bot = account.bot || account;
  return bot.alias || account.alias || account.accountLabel || bot.name || '我的微信机器人';
}

export function botOperations(botId, values) {
  const operations = [];
  const { alias, workspace, agentPreset, provider, model, reasoningEffort, busyMessageMode } = values;
  if (!!provider !== !!model || (reasoningEffort && !model)) throw new Error('修改模型或思考强度时，请同时填写模型提供方和模型名称。');
  if (alias) operations.push(['bot.alias.set', { botId, alias }, ['alias']]);
  if (workspace) operations.push(['bot.workspace.set', { botId, workspace }, ['workspace']]);
  if (agentPreset) operations.push(['bot.preset.set', { botId, agentPreset }, ['agentPreset']]);
  if (model) operations.push(['bot.model.set', { botId, model: { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) } }, ['provider', 'model', 'reasoningEffort']]);
  if (busyMessageMode) operations.push(['bot.message-mode.set', { botId, busyMessageMode }, ['busyMessageMode']]);
  if (!operations.length) throw new Error('填写需要修改的字段后保存。');
  return operations;
}

function botCard(account, { esc, icon }) {
  const state = account.connected ? '在线' : account.state === 'connecting' ? '连接中' : '未连接';
  const masked = account.bot?.accountIdMasked;
  const issue = account.error?.message || account.lastMessageError?.message;
  const item = (label, key, value, attrs = '') => `<label class="field"><span class="label">${label}</span>
    <input name="${key}" placeholder="${esc(value || '留空保持现有值')}" ${attrs}></label>`;
  return `<section class="panel">
    <div class="bot-title"><span class="service-logo weixin">${icon('Bot')}</span>
      <h3>${esc(botLabel(account))}</h3><span class="badge ${account.connected ? 'running' : ''}">${state}</span></div>
    <p class="caption">${esc([masked, account.health?.summary].filter(Boolean).join(' · '))}</p>
    ${issue ? `<p class="notice warning">${esc(issue)}</p>` : ''}
    <form class="bot-settings" data-bot-id="${esc(account.botId)}">
      <div class="editor-grid">
        ${item('修改别名', 'alias', account.bot?.alias || account.alias, 'maxlength="80"')}
        ${item('Agent Preset', 'agentPreset', account.agentPreset || '例如 standard')}
        <label class="field wide"><span class="label">工作目录</span><input name="workspace" placeholder="${esc(account.workspace || '绝对路径，留空保持')}"></label>
        ${item('模型提供方', 'provider', account.model?.provider || '例如 deepseek-official')}
        ${item('模型', 'model', account.model?.model || '留空保持现有值')}
        <label class="field"><span class="label">思考强度</span>
          <select name="reasoningEffort"><option value="">不修改${account.model?.reasoningEffort ? ' · ' + esc(account.model.reasoningEffort) : ''}</option>
            <option>low</option><option>medium</option><option>high</option><option>max</option></select></label>
        <label class="field"><span class="label">忙时消息处理</span>
          <select name="busyMessageMode"><option value="">不修改${account.busyMessageMode === 'steer' ? ' · 插话' : account.busyMessageMode === 'queue' ? ' · 排队' : ''}</option>
            <option value="queue">排队</option><option value="steer">插话</option></select></label>
      </div>
      <div class="form-footer"><button class="button small" type="button" data-action="bot-reconnect">重新连接</button>
        <button class="button primary" type="submit">保存机器人设置</button></div>
    </form></section>`;
}

export function mountWeixin(root, ui) {
  const { api, toast, esc, setDirty, setSaving } = ui;
  const controller = new AbortController();
  const rpc = (method, payload = {}) => api('/api/weixin', { method: 'POST', body: { method, payload }, signal: controller.signal });
  const active = () => root.isConnected && !controller.signal.aborted;
  const $ = selector => root.querySelector(selector);
  const forms = () => [...root.querySelectorAll('.bot-settings')];
  const syncDraft = () => setDirty(forms().some(form => [...form.elements].some(field => field.name && field.value)));
  let timer, attempt, generation = 0, busy = false;
  root.innerHTML = `<section class="panel">
    <div class="panel-header"><h2>连接状态</h2><span id="bot-count" class="badge">读取中</span>
      <div class="button-row"><button type="button" class="button small" data-action="bot-refresh">重新检查</button>
        <button type="button" class="button small primary" data-action="qr-start" disabled>扫码接入微信</button></div></div>
    <p class="caption">微信机器人随 DSH 启动。首次扫码仍需在手机上确认。修改机器人设置时，空白字段保持原值。</p>
    <div id="weixin-error" class="notice warning" role="alert" hidden></div>
    <div id="qr-container" aria-live="polite"></div>
    </section><div class="bot-grid"></div>`;
  const errorBox = $('#weixin-error'), panel = $('#qr-container'), add = $('[data-action=qr-start]');
  function report(error) {
    if (!active()) return;
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  }
  function renderBots(snapshot) {
    if (!Array.isArray(snapshot?.bots)) throw new Error('微信插件没有返回可识别的机器人列表，请检查插件版本。');
    const bots = snapshot.bots;
    const total = $('#bot-count');
    total.textContent = `${bots.filter(bot => bot.connected).length} / ${bots.length} 在线`;
    total.classList.toggle('running', bots.some(bot => bot.connected));
    // The status can change while a second robot has an unsaved edit.
    const drafts = new Map(forms().map(form => [form.dataset.botId, new FormData(form)]));
    $('.bot-grid').innerHTML = bots.map(account => botCard(account, ui)).join('') ||
      '<section class="panel empty">尚未绑定机器人，可点击“扫码接入微信”。</section>';
    for (const form of forms()) {
      const draft = drafts.get(form.dataset.botId);
      if (draft) for (const [key, value] of draft) form.elements[key].value = value;
    }
    syncDraft();
  }
  function stopPolling() {
    clearTimeout(timer);
    generation++;
  }
  function renderAttempt(next, resume = false) {
    stopPolling();
    attempt = next;
    add.disabled = waiting.has(next?.status);
    if (!next) return panel.replaceChildren();
    const { status, image, demo } = next;
    const action = (name, label) => `<button type="button" class="button small" data-action="${name}">${label}</button>`;
    if (resume) {
      panel.innerHTML = `<p class="subtitle">有一项未完成的微信绑定。</p><div class="button-row">
        ${action('qr-resume', '继续绑定')}${action('qr-cancel', '取消本次绑定')}</div>`;
      return;
    }
    const code = status === 'needs_verification';
    panel.innerHTML = `<div class="qr-panel">
      ${status === 'pending' && image ? `<img src="${esc(image)}" alt="微信绑定二维码">` : ''}
      <div><h3>${phases[status]}</h3>
      ${demo ? '<p class="subtitle">离线演示不生成真实二维码</p>' : ''}
      ${next.error ? `<p class="notice warning">${esc(next.error)}</p>` : ''}
      ${code ? `<form id="qr-verify-form"><label class="field"><span class="label">手机显示的配对代码</span>
        <input id="qr-code" type="text" autocomplete="one-time-code" required inputmode="numeric" pattern="[0-9]{4,8}" minlength="4" maxlength="8"></label>
        <button type="submit" class="button small primary" data-action="qr-verify">提交配对代码</button></form>` : ''}
      ${waiting.has(status) ? action('qr-cancel', '取消本次绑定') : ''}
      </div></div>`;
    // Do not replace a verification field while the user is entering a code.
    if (waiting.has(status) && !demo && !code) {
      timer = setTimeout(() => void provision('provision.poll'), next.wait);
    }
  }
  async function provision(method) {
    stopPolling();
    const token = generation;
    const payload = method === 'provision.begin' ? { locale: 'zh-CN' } : { attemptId: attempt.attemptId };
    if (method === 'provision.verify') payload.verifyCode = $('#qr-code').value;
    const current = () => active() && token === generation;
    errorBox.hidden = true;
    add.disabled = true;
    const control = method === 'provision.poll' ? $('[data-action=qr-resume]') :
      method === 'provision.verify' ? $('[data-action=qr-verify]') : method === 'provision.cancel' ? $('[data-action=qr-cancel]') : null;
    if (control) control.disabled = true;
    try {
      const result = await rpc(method, payload);
      if (!current()) return;
      // The phone can confirm just before cancellation reaches the plugin.
      // In that case cancelProvisioning returns the completed attempt.
      if (method === 'provision.cancel' && (!result?.attemptId || (result.status ?? result.state) === 'cancelled')) return renderAttempt(null);
      const next = readAttempt(result);
      if (method !== 'provision.begin' && next.attemptId !== attempt.attemptId) throw new Error('扫码会话已更改，请重新检查。');
      if (next.status === 'connected') {
        const snapshot = await rpc('connection.status');
        if (!current()) return;
        renderBots(snapshot);
        if (!snapshot.bots.some(bot => (!next.botId || next.botId === bot.botId) && bot.connected)) {
          if (Number.isFinite(next.expiresAt) && next.expiresAt > Date.now()) next.status = 'connecting';
          else next.error = '绑定已完成，暂未确认机器人在线，请重新检查连接状态。';
        } else toast('微信机器人已连接');
      }
      renderAttempt(next);
    } catch (error) {
      if (!current()) return;
      report(error);
      if (control) control.disabled = false;
      add.disabled = waiting.has(attempt?.status);
      if (waiting.has(attempt?.status) && method !== 'provision.verify') renderAttempt(attempt, true);
    }
  }
  async function manage(operation, writing = true) {
    if (busy) return;
    busy = true;
    if (writing) setSaving(true);
    root.inert = true;
    errorBox.hidden = true;
    try { await operation(); }
    catch (error) {
      if (!writing) {
        $('#bot-count').textContent = '状态读取失败';
        $('#bot-count').classList.remove('running');
      }
      report(error);
    } finally {
      busy = false;
      root.inert = false;
      if (writing && active()) setSaving(false);
    }
  }
  const refresh = () => manage(async () => {
    const snapshot = await rpc('connection.status');
    if (!active()) return;
    renderBots(snapshot);
    const pending = snapshot.provisioning && readAttempt(snapshot.provisioning);
    renderAttempt(pending, waiting.has(pending?.status));
  }, false);
  root.addEventListener('input', event => { if (event.target.closest('.bot-settings')) syncDraft(); });
  root.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target) return;
    switch (target.dataset.action) {
      case 'qr-start': return void provision('provision.begin');
      case 'qr-resume': return void provision('provision.poll');
      case 'qr-cancel': return void provision('provision.cancel');
      case 'bot-refresh': return void refresh();
      case 'bot-reconnect': return void manage(async () => {
        const snapshot = await rpc('bot.reconnect', { botId: target.form.dataset.botId });
        if (active()) renderBots(snapshot);
      });
    }
  });
  root.addEventListener('submit', event => {
    event.preventDefault();
    event.stopPropagation();
    if (event.target.id === 'qr-verify-form') return void provision('provision.verify');
    const form = event.target;
    void manage(async () => {
      const values = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, value.trim()]));
      const ops = botOperations(form.dataset.botId, values);
      let snapshot;
      let saved = 0;
      try {
        for (const [method, payload, names] of ops) {
          snapshot = await rpc(method, payload);
          if (!active()) return;
          for (const name of names) form.elements[name].value = '';
          saved++;
          syncDraft();
        }
      } catch (error) {
        if (saved) throw new Error(`前 ${saved} 项已保存，剩余输入已保留。${error.message}`);
        throw error;
      }
      renderBots(snapshot);
      toast('微信机器人参数已保存');
    });
  });
  void refresh();
  return () => { stopPolling(); controller.abort(); };
}
