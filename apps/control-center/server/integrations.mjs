import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ConfigStore, readDocument, redact, restoreSecrets, revision } from './config-store.mjs';
import { WindowsPlatform } from './platform.mjs';
import { ChatTools, CHAT_TOOL_IDS } from './chat-tools.mjs';
import { ReplyControl } from './reply-control.mjs';
import { ExportManager } from './exports.mjs';

export const SERVICE_IDS = ['dsh', 'snowluma', 'qq-main', 'qq-small', 'wechat-personal'];
const CHAT_DISABLED_TOOLS = ['tool-plugin-manager', 'tool-working-directory', 'tool-bash', 'tool-pwsh', 'tool-jobs', 'tool-fs', 'tool-fs-search', 'tool-skill', 'tool-subagent-control', 'tool-subagent-list-agents', 'tool-subagent', 'tool-subagent-fork', 'tool-workflow', 'tool-result-pruner', 'tool-todo', 'tool-goal', 'tool-web', 'mcp-resources'];
export function createLayout(appRoot, overrides = {}) {
  let installed = {};
  try { installed = JSON.parse(syncFs.readFileSync(path.resolve(appRoot, '../../.local/installations.json'), 'utf8').replace(/^\uFEFF/, '')); } catch {}
  const qqRoot = overrides.qqRoot ?? installed.qqRoot ?? path.resolve(appRoot, '..');
  const wechatRoot = overrides.wechatRoot ?? installed.wechatRoot ?? path.resolve(qqRoot, '..', 'DSH-WeChat');
  const dshRoot = overrides.dshRoot ?? installed.dshRoot ?? path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'DeepSeek Harness');
  const studioRoot = overrides.studioRoot ?? installed.studioRoot ?? path.resolve(appRoot, '../..');
  const qceRoot = overrides.qceRoot ?? installed.qceRoot ?? path.join(studioRoot, 'runtime/qq-chat-exporter');
  return { appRoot, qqRoot, wechatRoot, dshRoot, studioRoot, qceRoot,
    wechatMediaRoot: installed.wechatMediaRoot ?? path.join(studioRoot, 'runtime/wechat-media'),
    qceViewerEntry: path.join(qceRoot, 'qce-standalone.mjs'), qceExe: path.join(qceRoot, 'qce-server.exe'),
    qceLauncher: path.join(qceRoot, 'napimain.exe'),
    qceHostRecord: path.join(studioRoot, '.local/qce-host.json'),
    exportWorkerEntry: path.join(appRoot, 'server/wechat-export-worker.py'),
    controlEntry: path.join(appRoot, 'server/index.mjs'), processingEntry: path.join(studioRoot, 'scripts/record-processing.py'),
    node: path.join(wechatRoot, 'runtime/node/node.exe'), python: path.join(wechatRoot, 'runtime/venv-bot/Scripts/python.exe'),
    dshExe: path.join(dshRoot, 'DeepSeek Harness.exe'), snowRoot: path.join(qqRoot, 'SnowLuma-v2.0.2-win-x64'),
    snowEntry: path.join(qqRoot, 'SnowLuma-v2.0.2-win-x64/index.mjs'),
    bridgeRoot: path.join(qqRoot, 'dsh-qq-bridge'), bridgeEntry: path.join(qqRoot, 'dsh-qq-bridge/src/bridge.js'),
    mainStart: syncFs.existsSync(path.resolve(appRoot, '../../integrations/qq-launchers/start-qq-accounts.mjs')) ? path.resolve(appRoot, '../../integrations/qq-launchers/start-qq-accounts.mjs') : path.join(qqRoot, 'ops/start-qq-accounts.mjs'), wechatEntry: path.join(wechatRoot, 'ops/run_personal_bot.py'),
    exportEntry: path.join(wechatRoot, 'ops/launch_export.py'),
    personalRoot: path.join(wechatRoot, 'data/personal-bot'), ...overrides };
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const normalize = value => path.resolve(value).toLowerCase();
const publicError = error => error?.code === 'EACCES' ? '没有读取该配置的权限，请使用本人账号运行控制台。' : String(error?.message || '操作失败').replace(/(?:Bearer|token=)\s*[^\s"']+/gi, '[凭据已隐藏]').slice(0, 500);
const safeRole = name => typeof name === 'string' && name.length > 0 && name.length <= 100 && !/[\\/:*?"<>|\x00-\x1f]/.test(name) && name !== '.' && name !== '..';
export class Integrations {
  constructor(layout, { platform, fetcher = fetch } = {}) {
    this.layout = layout; this.platform = platform ?? new WindowsPlatform(layout); this.fetcher = fetcher;
    this.chatTools = new ChatTools(layout, this.platform, fetcher);
    this.replyControl = new ReplyControl(layout, this.platform);
    this.exports = new ExportManager(layout, this.platform, fetcher);
    this.store = new ConfigStore({ backups: path.join(layout.appRoot, 'data/backups'), aclScript: path.join(layout.appRoot, 'server/copy-acl.ps1') });
    this.events = []; this.jobs = new Map(); this.operations = new Map(); this.owned = new Map();
    this.snowToken = null; this.snowTokenBase = null; this.dsh = null; this.dshChecked = 0; this.healthCache = null; this.healthAt = 0;
  }
  event(message, level = 'info') { this.events.push({ time: new Date().toISOString(), message, level }); this.events = this.events.slice(-150); }
  prepareQqExport() {
    return this.job('准备 QQ 对话导出', async job => {
      const current = await this.replyControl.snapshot(); await this.replyControl.set(false, current.epoch);
      for (const id of ['qq-small', 'qq-main', 'snowluma']) {
        try { job.results.push({ id, ok: true, ...await this.stop(id) }); }
        catch (error) { job.results.push({ id, ok: false, error: publicError(error) }); }
      }
      job.results.push({ id: 'qq-exporter', ok: true, detail: '请自行退出普通 QQ，再点击实时提取器“启动”并登录；现有 QQ 窗口保留。' });
    });
  }
  async file(id) {
    const l = this.layout;
    const fixed = { 'qq-main': path.join(l.bridgeRoot, 'config.json'), 'qq-small': path.join(l.bridgeRoot, 'instances/small/config.json'),
      'wechat-settings': path.join(l.personalRoot, 'config/settings.yaml'), 'wechat-personas': path.join(l.personalRoot, 'config/personas.yaml'),
      'wechat-rules': path.join(l.personalRoot, 'config/rules.yaml'), 'wechat-policy': path.join(l.personalRoot, 'config/group-policy.yaml'),
      'snowluma-runtime': path.join(l.snowRoot, 'config/runtime.json') };
    if (fixed[id]) return fixed[id];
    if (/^snowluma-account-(main|small)$/.test(id)) {
      const cfg = (await readDocument(await this.file(id.endsWith('main') ? 'qq-main' : 'qq-small'))).value;
      const account = String(cfg.snowluma?.expectedSelfQQ ?? '');
      if (!/^\d+$/.test(account)) throw new Error('该 QQ 实例没有固定账号，无法定位 OneBot 配置。');
      return path.join(l.snowRoot, `config/onebot_${account}.json`);
    }
    throw Object.assign(new Error('未知配置项目。'), { status: 404 });
  }
  async config(id) { return { ...(await this.store.get(await this.file(id))), id }; }
  async qqConfig(id) { return (await readDocument(await this.file(id))).value; }
  async oneBotIssue(id) {
    // Match the launcher's first HTTP/WS entries. The bridge's cached URLs
    // are only rewritten after a successful preflight and may be stale.
    let networks;
    try { networks = (await readDocument(await this.file('snowluma-account-' + id.slice(3)))).value.networks; }
    catch { return '无法读取该账号的 OneBot 配置，请检查账号绑定和配置文件。'; }
    for (const [key, label] of [['httpServers', 'HTTP'], ['wsServers', 'WebSocket']]) {
      const port = networks?.[key]?.[0]?.port;
      if (!Number.isInteger(port) || port < 1 || port > 65535) return `缺少有效的 OneBot ${label} 端口配置。`;
      if (this.platform.occupied?.has(port)) return `OneBot ${label} 端口 ${port} 已被其他程序占用`;
    }
    return '';
  }
  async qqCall(id, endpoint, method = 'GET', payload) {
    if (!['qq-main', 'qq-small'].includes(id)) throw new Error('未知 QQ 实例。');
    const cfg = await this.qqConfig(id);
    const port = Number(cfg.consolePort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('QQ 控制台端口无效。');
    const headers = { 'x-console-token': String(cfg.consoleToken || ''), 'content-type': 'application/json' };
    const response = await this.fetcher(`http://127.0.0.1:${port}${endpoint}`, { method, headers, ...(payload ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(4500) });
    if (!response.ok) throw new Error(`QQ 控制台返回 HTTP ${response.status}。`);
    const value = await response.json();
    if (value.ok === false) throw new Error(String(value.error || 'QQ 控制台拒绝操作。'));
    return value;
  }
  async findDsh(processes) {
    const desktop = processes.filter(item => item.role === 'dsh').flatMap(item => item.ports.map(port => `http://127.0.0.1:${port}`));
    if (this.dsh && Date.now() - this.dshChecked < 20000 && (!desktop.length || desktop.includes(this.dsh.url))) return this.dsh;
    let base = 'http://127.0.0.1:3080';
    try { base = (await this.qqConfig('qq-main')).dsh.baseUrl; } catch {}
    const candidates = [...new Set(desktop.length ? desktop : [base])].filter(value => /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(value));
    if (!this.dshModule) this.dshModule = await import(pathToFileURL(path.join(this.layout.bridgeRoot, 'src/dsh-client.js')));
    const probes = candidates.slice(0, 8).map(async url => {
      const api = new this.dshModule.NodeApiClient(url, 900, { tokenExplicit: false });
      let timer;
      try {
        const result = await Promise.race([api.settings.describe({}), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('DSH probe timeout')), 1300); })]);
        const value = this.dshModule.unwrap(result, 'DSH settings');
        if (!Array.isArray(value.namespaces)) throw new Error('Not a DSH endpoint');
        return { url, api };
      } finally { clearTimeout(timer); }
    });
    try { this.dsh = await Promise.any(probes); this.dshChecked = Date.now(); return this.dsh; } catch {}
    this.dsh = null; this.dshChecked = 0; return null;
  }
  async weixin(method, payload = {}) {
    const allowed = new Set(['connection.status', 'provision.begin', 'provision.poll', 'provision.verify', 'provision.cancel', 'bot.reconnect', 'bot.workspace.set', 'bot.model.set', 'bot.preset.set', 'bot.message-mode.set', 'bot.alias.set']);
    if (!allowed.has(method)) throw new Error('不允许的微信管理操作。');
    if (payload.sendTest !== undefined) throw new Error('连接管理不发送测试消息。');
    const dsh = await this.findDsh(await this.platform.inspect());
    if (!dsh) throw new Error('请先启动 DSH，并确认已开启本机服务。');
    if (method !== 'connection.status' && await this.weixinNeedsReload(dsh)) throw new Error('未能核对 DSH 的微信接管保护。请检查本地 IM 插件是否已正确加载。');
    const value = await this.weixinRpc(dsh, method, payload);
    this.healthAt = 0;
    return redact(value);
  }
  async weixinRpc(dsh, method, payload = {}) {
    const rpcId = crypto.randomUUID();
    const response = await dsh.api.doFetch(`${dsh.url}/api/dsh-im/weixin`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method: 'dsh-im/weixin', payload: { method, payload } }),
      signal: AbortSignal.timeout(method === 'studio.guard' ? 2000 : 15000) });
    if (response.status === 404) throw new Error('DSH 未加载 dsh-im。请在当前任务结束后重启 DSH，再打开此页面。');
    if (!response.ok) throw new Error(`DSH 微信管理接口返回 HTTP ${response.status}。`);
    const envelope = await response.json().catch(() => null);
    if (envelope?.type !== 'server-response' || envelope.rpcId !== rpcId)
      throw new Error('DSH 微信管理接口响应不匹配，请重新检查连接。');
    if (envelope.result?.error?.code === 'weixin-startup-failed')
      throw new Error('DSH 已启动，但微信机器人初始化失败。请检查桌面端是否加载了适配当前版本的本地 dsh-im 插件。');
    if (envelope.result?.ok !== true) throw new Error(envelope.result?.error?.message || '微信插件拒绝操作。');
    return envelope.result.value;
  }
  async snowBase(processes = null) {
    processes ??= await this.platform.inspect();
    const snow = processes.filter(item => item.role === 'snowluma');
    if (!snow.length) return null;
    let preferred = 5099;
    try { preferred = (await readDocument(await this.file('snowluma-runtime'))).value.webuiPort ?? 5099; } catch {}
    const onebotPorts = new Set();
    for (const id of ['qq-main', 'qq-small']) try { const cfg = await this.qqConfig(id); onebotPorts.add(new URL(cfg.snowluma.httpUrl).port); onebotPorts.add(new URL(cfg.snowluma.wsUrl).port); } catch {}
    const candidates = [...new Set(snow.flatMap(item => item.ports))].filter(port => !onebotPorts.has(String(port))).sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred));
    for (const port of candidates) {
      const base = `http://127.0.0.1:${port}`;
      try { const response = await this.fetcher(`${base}/api/ui/public`, { signal: AbortSignal.timeout(900) }); if (response.ok) return base; } catch {}
    }
    return null;
  }
  async weixinNeedsReload(dsh) {
    if (!dsh) return false;
    // Desktop can reload an IM bundle without restarting Electron. Compare
    // the bundle actually evaluated in the Host with the managed local build.
    try {
      const file = path.join(this.layout.wechatRoot, 'projects/dsh-im/lib/index.js');
      const stat = await fs.stat(file);
      const stamp = [stat.size, stat.mtimeMs, stat.ctimeMs].join('/');
      if (stamp !== this.imBundle?.stamp) {
        const digest = crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
        this.imBundle = { stamp, digest };
      }
      const guard = await this.weixinRpc(dsh, 'studio.guard');
      return guard?.managed !== true || guard.bundle !== this.imBundle.digest;
    }
    catch { return true; }
  }
  async snowLogin(payload) {
    const base = await this.snowBase();
    if (!base) throw new Error('请先启动 SnowLuma。');
    if (typeof payload.password !== 'string' || !payload.password) throw new Error('请输入 SnowLuma WebUI 密码。');
    const response = await this.fetcher(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
    const value = await response.json();
    if (!response.ok || !value.token) throw new Error('SnowLuma 登录未完成，请检查密码、双重验证或原生初始化引导。');
    this.snowToken = value.token; this.snowTokenBase = base;
    return { authenticated: true, mustChangePassword: value.mustChangePassword === true };
  }
  async snowCall(endpoint, method = 'GET', payload) {
    const base = await this.snowBase();
    if (!base || !this.snowToken || this.snowTokenBase !== base) throw new Error('请在本页登录 SnowLuma；管理会话只保存在控制台后端内存中。');
    const response = await this.fetcher(base + endpoint, { method, headers: { 'content-type': 'application/json', 'X-SnowLuma-Token': this.snowToken },
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(10000) });
    if (response.status === 401) { this.snowToken = null; throw new Error('SnowLuma 登录已过期，请重新登录。'); }
    if (!response.ok) throw new Error(`SnowLuma 返回 HTTP ${response.status}，请检查原生控制台的初始化或权限提示。`);
    return response.json();
  }
  async saveConfig(id, body) {
    const file = await this.file(id);
    const result = await this.store.save(file, body.value, body.revision, (next, old) => {
      if (id.startsWith('qq-')) {
        for (const key of ['instanceId', 'stateDir', 'bridgeInstances', 'ownerQQ', 'ignorePrivateSenders', 'agentPreset', 'studioRoot']) if (JSON.stringify(next[key]) !== JSON.stringify(old[key])) throw new Error('实例身份、权限预设和状态路径由双账号部署管理，不能在普通参数页修改。');
        if (next.socialV2?.agentPreset !== old.socialV2?.agentPreset) throw new Error('二代仿真的安全预设不能通过普通参数编辑改成完整工具预设。');
        for (const key of ['expectedSelfQQ', 'homeDir', 'launcherPath']) if (next.snowluma?.[key] !== old.snowluma?.[key]) throw new Error('QQ 账号绑定和安装路径不可在普通参数页切换。');
        if (next.allowAllWhenEmpty === true) throw new Error('当前双账号桥接要求明确的私聊白名单。');
        if ((next.allow?.groups ?? []).length) throw new Error('当前双账号启动器只开放私聊；群聊请先完成单独配置。');
        for (const id of [...(next.allow?.private ?? []), ...(next.deny?.private ?? [])]) if (!/^[1-9]\d{4,19}$/.test(String(id))) throw new Error('QQ 白名单必须填写有效的数字账号。');
        if (!Number.isInteger(Number(next.consolePort)) || Number(next.consolePort) < 1024 || Number(next.consolePort) > 65535) throw new Error('控制台端口应为 1024–65535。');
      }
      if (id === 'wechat-settings') {
        if (!next.wechat || !Array.isArray(next.wechat.group_chats)) throw new Error('微信配置需要 wechat 和 group_chats 数组。');
        if (next.wechat.ignore_self !== true) throw new Error('个人号代聊应保留 ignore_self=true，避免自身消息触发循环。');
        for (const key of ['dsh_node', 'dsh_bin', 'api_key_file']) if (next.llm?.[key] !== old.llm?.[key]) throw new Error('运行环境和凭据路径请在部署文件中管理。');
      }
      if (id === 'wechat-personas' && (!next.default_mask || !next.masks?.[next.default_mask])) throw new Error('默认人设必须存在于 masks 中。');
      if (id === 'wechat-policy') {
        if (!CHAT_DISABLED_TOOLS.every(key => next.disabled_tools?.includes(key)) || next.include_default_roots !== false) throw new Error('好友代聊必须保留当前版本的工具禁用项及独立技能范围。');
      }
      if (id === 'snowluma-runtime' && !['127.0.0.1', 'localhost', '::1'].includes(next.webuiHost)) throw new Error('统一控制台仅管理本机回环地址。');
      if (id.startsWith('snowluma-account-')) {
        for (const name of ['httpServers', 'wsServers']) for (const server of next.networks?.[name] ?? []) {
          if (!['127.0.0.1', 'localhost', '::1'].includes(server.host) || !Number.isInteger(server.port) || server.port < 1024 || server.port > 65535) throw new Error('OneBot 服务端需使用有效的本机地址与端口。');
        }
      }
    });
    let applied = false, detail = '已保存。下次启动时生效；当前服务未被自动重启。';
    if (id.startsWith('qq-')) {
      try {
        const cfg = (await readDocument(file)).value;
        await this.qqCall(id, '/api/whitelist', 'POST', { allow: cfg.allow, deny: cfg.deny, ownerQQ: cfg.ownerQQ });
        if (cfg.socialV2) await this.qqCall(id, '/api/socialV2/config', 'POST', cfg.socialV2);
        applied = true; detail = '白名单与二代参数已同步到运行中的桥接。连接地址、端口等仍需手动重启该实例。';
      } catch { detail = '配置已保存。桥接未在线或热更新未完成，启动或重启该实例后生效。'; }
    } else if (id.startsWith('snowluma-account-') && this.snowToken) {
      try {
        const account = /onebot_(\d+)\.json$/.exec(file)[1];
        const data = await this.snowCall(`/api/config/${account}`, 'POST', (await readDocument(file)).value);
        applied = data.applied === true || data.reloaded === true;
        detail = applied ? '已保存并经 SnowLuma 应用。' : '已保存，SnowLuma 尚未确认应用；账号下次上线或重启后检查。';
      } catch { detail = '已保存磁盘配置；运行中的 SnowLuma 未确认应用，请在账号上线或重启后检查。'; }
    }
    this.event(`保存配置：${id}`); this.healthAt = 0;
    return { ...(await this.config(id)), saved: true, applied, detail, backup: result.backup };
  }
  async roleState(id) {
    const cfg = await this.qqConfig(id);
    const stateDirectory = path.resolve(path.dirname(await this.file(id)), cfg.stateDir || 'state');
    if (!normalize(stateDirectory).startsWith(normalize(this.layout.bridgeRoot) + path.sep)) throw new Error('桥接状态目录越界。');
    let current = { role: null, mode: 'active' };
    try { current = JSON.parse(await fs.readFile(path.join(stateDirectory, 'current-role.json'), 'utf8')); } catch {}
    const roles = (await fs.readdir(path.join(this.layout.bridgeRoot, 'roles'))).filter(name => name.endsWith('.md')).map(name => name.slice(0, -3));
    return { current, roles, stateDirectory };
  }
  async wechatCall(endpoint, method = 'GET', payload) {
    const cfg = (await readDocument(await this.file('wechat-settings'))).value;
    const port = Number(cfg.webui?.port || 8640);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('微信控制台端口无效。');
    let token;
    try { token = (await fs.readFile(path.join(this.layout.personalRoot, '.webui-token'), 'utf8')).trim(); } catch {}
    if (!token) throw new Error('请先启动微信个人号桥接，再管理在线会话。');
    const response = await this.fetcher(`http://127.0.0.1:${port}${endpoint}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(5000) }).catch(error => {
      if (error.cause?.code === 'ECONNREFUSED') throw new Error(`微信个人号管理端口 ${port} 未连接，请确认已启动个人号桥接。`);
      throw error;
    });
    if (!response.ok) throw new Error(`微信个人号管理接口返回 HTTP ${response.status}。`);
    return redact(await response.json());
  }
  async setRole(id, body) {
    if (body.role !== null && !safeRole(body.role)) throw new Error('人物卡名称无效。');
    if (body.role && !(await this.roleState(id)).roles.includes(body.role)) throw new Error('人物卡不存在。');
    const result = await this.qqCall(id, '/api/role', 'POST', { role: body.role });
    if (body.mode) await this.qqCall(id, '/api/role-mode', 'POST', { mode: body.mode });
    this.event(`更新人物卡：${id}`); return redact(result);
  }
  async roleDocument(name) {
    if (!safeRole(name)) throw new Error('人物卡名称无效。');
    const file = path.join(this.layout.bridgeRoot, 'roles', name + '.md');
    const text = await fs.readFile(file, 'utf8'); return { name, text, revision: revision(text) };
  }
  async saveRoleDocument(name, body) {
    const current = await this.roleDocument(name);
    if (body.revision !== current.revision) throw Object.assign(new Error('人物卡已被修改，请重新读取。'), { status: 409 });
    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 160000) throw new Error('人物卡应为非空文本，且不超过 16 万字符。');
    const directory = path.join(this.layout.appRoot, 'data/backups'); await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, `${Date.now()}-role-${crypto.randomBytes(4).toString('hex')}.txt`), current.text, { mode: 0o600 });
    // Existing role ACL and live bridge readers remain attached to the same file.
    await fs.writeFile(path.join(this.layout.bridgeRoot, 'roles', name + '.md'), body.text, 'utf8');
    this.event('保存人物卡正文'); return { name, revision: revision(body.text), detail: '人物卡已保存，桥接后续消息会读取新内容。' };
  }
  async processFor(id, processes) {
    if (id === 'dsh') return processes.filter(item => item.role === 'dsh');
    if (id === 'snowluma') return processes.filter(item => item.role === 'snowluma');
    if (id === 'wechat-personal') return processes.filter(item => item.role === 'wechat-personal');
    if (id.startsWith('qq-')) {
      try {
        const cfg = await this.qqConfig(id), file = await this.file(id);
        const directory = path.resolve(path.dirname(file), cfg.stateDir || 'state');
        const lock = path.join(directory, 'bridge.lock'), stat = await fs.stat(lock);
        const pid = Number((await fs.readFile(lock, 'utf8')).trim());
        return processes.filter(item => item.role === 'qq-bridge' && item.pid === pid && item.created * 1000 <= stat.mtimeMs + 1200);
      } catch { return []; }
    }
    return [];
  }
  async wechatReadiness() {
    try {
      const cfg = (await readDocument(await this.file('wechat-settings'))).value;
      if (!cfg.wechat.self_nick || !cfg.wechat.bot_account) return { ready: false, detail: !cfg.wechat.self_nick && !cfg.wechat.bot_account
        ? '请先填写本人昵称和账号数据目录。' : !cfg.wechat.self_nick ? '请先填写本人微信昵称。' : '请先选择本人微信账号目录。' };
      if (!cfg.wechat.master_chat && !cfg.wechat.group_chats?.length) return { ready: false, detail: '请先选择要代聊的好友或群。' };
      if (cfg.wechat.master_chat && [cfg.wechat.self_nick, cfg.wechat.bot_account].includes(cfg.wechat.master_chat)) return { ready: false, detail: '私聊对象目前与本人信息相同，请改为目标好友的显示名称。' };
      const wrapper = await fs.readFile(this.layout.wechatEntry, 'utf8');
      if (!wrapper.includes('install_chat_only_gateway')) return { ready: false, detail: '好友代聊权限适配尚未安装，已禁止直接启动。' };
      const policy = (await readDocument(await this.file('wechat-policy'))).value;
      if (!CHAT_DISABLED_TOOLS.every(key => policy.disabled_tools?.includes(key)) || policy.include_default_roots !== false) return { ready: false, detail: '代聊权限策略不完整，请先恢复受限聊天配置。' };
      const installedAt = (await fs.stat(path.join(this.layout.wechatRoot, 'ops/chat_only_gateway.py'))).mtimeMs;
      return { ready: true, detail: '仅监听配置的对象，好友会话使用当前版本的工具限制。', installedAt };
    } catch { return { ready: false, detail: '微信本机配置尚未就绪。' }; }
  }
  async snapshot(force = false) {
    if (this.healthPending) return this.healthPending;
    this.healthPending = this._snapshot(force);
    try { return await this.healthPending; } finally { this.healthPending = null; }
  }
  async _snapshot(force = false) {
    if (!force && this.healthCache && Date.now() - this.healthAt < 2500) return { ...this.healthCache, jobs: [...this.jobs.values()].slice(-8), events: this.events.slice(-40) };
    const processes = await this.platform.inspect(force);
    if (force) this.dshChecked = 0;
    let dsh = null, dshError = '';
    try { dsh = await this.findDsh(processes); } catch { dshError = 'DSH 本机管理接口暂不可用。'; }
    const snowUrl = await this.snowBase(processes), ready = await this.wechatReadiness();
    const names = { dsh: 'DeepSeek Harness', snowluma: 'SnowLuma', 'qq-main': 'QQ 大号代聊', 'qq-small': 'QQ 小号助手', 'wechat-personal': '微信个人号代聊' };
    const descriptions = { dsh: '微信机器人与 QQ 桥接共用的基础服务', snowluma: 'QQ 客户端接入与 OneBot 网关', 'qq-main': '用本人 QQ 回复白名单好友', 'qq-small': '独立账号与管理员私聊', 'wechat-personal': '用本人微信回复已选好友或群聊' };
    const services = await Promise.all(SERVICE_IDS.map(async id => {
      const pids = await this.processFor(id, processes);
      let state = pids.length ? 'running' : 'stopped', detail = pids.length ? '程序已启动' : '程序未启动', url = null;
      if (id === 'dsh') { state = dsh ? 'running' : pids.length ? 'starting' : 'stopped'; detail = dsh ? '本机管理接口可用' : dshError || '启动 DSH 后复用现有账号与会话'; url = dsh?.url ?? null; }
      if (id === 'snowluma') {
        url = snowUrl;
        if (pids.length && !url) state = 'starting';
        detail = snowUrl ? '管理页面可访问，QQ 登录状态需另行确认' : pids.length ? '进程已启动，正在等待管理端口' : '启动后连接 QQ 客户端';
      }
      if (id.startsWith('qq-')) {
        try {
          const live = await this.qqCall(id, '/api/status');
          const cfg = await this.qqConfig(id);
          if (live.instanceId !== cfg.instanceId || String(live.selfQQ) !== String(cfg.snowluma.expectedSelfQQ)) throw new Error('账号不匹配');
          state = live.dshReady ? 'running' : 'starting'; detail = live.roleMode === 'silent' || live.socialV2Paused ? '桥接在线，当前暂停发言' : live.dshReady ? '桥接已连接 DSH' : '桥接启动中，等待 DSH';
          url = `http://127.0.0.1:${cfg.consolePort}`;
        } catch { if (pids.length) { state = 'starting'; detail = '桥接进程已启动，控制接口尚未就绪'; } }
        if (state === 'stopped') {
          const issue = await this.oneBotIssue(id);
          if (issue) { state = 'needs-config'; detail = issue; }
        }
      }
      if (id === 'wechat-personal') { detail = pids.length ? '代聊进程已启动；登录和收发状态请查看程序日志' : ready.detail; if (!pids.length && !ready.ready) state = 'needs-config'; if (pids.some(item => item.created * 1000 < (ready.installedAt || 0) - 1000)) { state = 'starting'; detail = '运行进程早于权限更新，请先停止后重新启动。'; } url = pids.length ? 'http://127.0.0.1:8640' : null; }
      return { id, name: names[id], description: descriptions[id], state, detail, url, pids: pids.map(item => item.pid), operation: this.operations.get(id) ?? null, canStop: id !== 'dsh', canStart: state !== 'needs-config' && (id !== 'wechat-personal' || ready.ready) };
    }));
    this.healthCache = { services, tools: await this.chatTools.snapshot(processes), snowAuthenticated: Boolean(this.snowToken && this.snowTokenBase === snowUrl), snowUrl, dshUrl: dsh?.url ?? null,
      weixinNeedsReload: await this.weixinNeedsReload(dsh), replyControl: await this.replyControl.snapshot(), wechatReady: ready, generatedAt: new Date().toISOString(), localOnly: true, demo: false };
    this.healthAt = Date.now();
    return { ...this.healthCache, jobs: [...this.jobs.values()].slice(-8), events: this.events.slice(-40) };
  }
  job(label, fn) {
    const id = crypto.randomUUID(), job = { id, label, state: 'running', detail: '正在处理', startedAt: new Date().toISOString(), results: [] };
    this.jobs.set(id, job);
    Promise.resolve().then(() => fn(job)).then(() => { job.state = job.results.some(item => !item.ok) ? 'partial' : 'done'; job.detail = job.state === 'done' ? '操作完成' : '部分服务需要处理，请查看结果'; })
      .catch(error => { job.state = 'failed'; job.detail = publicError(error); }).finally(() => { job.finishedAt = new Date().toISOString(); this.healthAt = 0; });
    return job;
  }
  async start(id) {
    if (!SERVICE_IDS.includes(id)) throw new Error('未知服务。');
    if (this.operations.has(id)) throw new Error('该服务已有启停任务，请稍候。');
    this.operations.set(id, 'starting'); this.healthAt = 0;
    try {
      const processes = await this.platform.inspect(true), existing = await this.processFor(id, processes);
      if (id === 'snowluma' && processes.some(p => p.role === 'qce-launcher' || p.qceHost || p.role === 'qce-server' && p.ports.includes(40652))) throw new Error('QQ 导出框架仍在使用中，请先退出其 QQ 窗口，再恢复 SnowLuma 接入。');
      if (id === 'wechat-personal' && existing.length) {
        const check = await this.wechatReadiness();
        if (!check.ready || existing.some(item => item.created * 1000 < (check.installedAt || 0) - 1000)) throw new Error('运行中的微信代聊尚未应用当前权限适配，请停止后重新启动。');
      }
      if (existing.length || id.startsWith('qq-') && await this.qqCall(id, '/api/status').then(() => true).catch(() => false)) return { reused: true, detail: '复用已运行的实例' };
      if (id === 'wechat-personal') { const check = await this.wechatReadiness(); if (!check.ready) throw new Error(check.detail); }
      if (id.startsWith('qq-')) {
        const issue = await this.oneBotIssue(id);
        if (issue) throw new Error(issue);
        if (!await this.findDsh(processes)) throw new Error('请先启动 DSH。');
      }
      const l = this.layout, log = path.join(l.appRoot, `data/logs/${id}.log`);
      let spec;
      if (id === 'dsh') spec = { exe: l.dshExe, cwd: l.dshRoot, gui: true };
      if (id === 'snowluma') spec = { exe: l.node, args: [l.snowEntry], cwd: l.snowRoot };
      if (id.startsWith('qq-')) spec = { exe: l.node, args: [l.mainStart, `--instance=${id.slice(3)}`], cwd: l.qqRoot, env: { QQ_ASSISTANT_ROOT: l.qqRoot } };
      if (id === 'wechat-personal') spec = { exe: l.python, args: ['-u', l.wechatEntry], cwd: l.wechatRoot,
        env: { WECHATAUTO_KEYS_DIR: path.join(l.wechatRoot, 'data/personal-key-cache'), TEMP: path.join(l.wechatRoot, 'runtime/temp'), TMP: path.join(l.wechatRoot, 'runtime/temp') } };
      const child = this.platform.start({ ...spec, log }); this.owned.set(id, child); this.event(`启动：${id}`);
      const timeout = id === 'dsh' ? 22000 : 14000;
      for (const until = Date.now() + timeout; Date.now() < until;) {
        await delay(700);
        const updated = await this.platform.inspect(true);
        if ((await this.processFor(id, updated)).length) {
          if (id === 'dsh' && !await this.findDsh(updated)) continue;
          if (id.startsWith('qq-') && !await this.qqCall(id, '/api/status').then(() => true).catch(() => false)) continue;
          return { started: true, detail: id === 'wechat-personal' ? '代聊进程已启动；请核对窗口与账号状态' : '启动完成' };
        }
      }
      throw new Error('启动尚未就绪。请查看程序输出；账号可能需要登录，或启动前检查未通过。');
    } finally { this.operations.delete(id); this.healthAt = 0; }
  }
  async stop(id) {
    if (!SERVICE_IDS.includes(id) || id === 'dsh') throw new Error('一键停止只关闭桥接程序，DSH 请在桌面应用中退出。');
    if (this.operations.has(id)) throw new Error('该服务已有启停任务，请稍候。');
    const processes = await this.platform.inspect(true);
    if (id === 'snowluma' && (await this.processFor('qq-main', processes)).concat(await this.processFor('qq-small', processes)).length) throw new Error('请先停止两条 QQ 桥接，再停止 SnowLuma；也可使用一键停止。');
    this.operations.set(id, 'stopping');
    try {
      const targets = await this.processFor(id, processes);
      for (const target of targets) await this.platform.stop(target);
      this.event(`停止：${id}`); return { stopped: true, count: targets.length };
    } finally { this.operations.delete(id); this.healthAt = 0; }
  }
  operate(action, ids) {
    if (!['start', 'stop', 'restart'].includes(action) || !Array.isArray(ids) || !ids.length || ids.some(id => !SERVICE_IDS.includes(id))) throw new Error('启停请求无效。');
    const order = action === 'stop' ? [...SERVICE_IDS].reverse().filter(id => id !== 'dsh') : SERVICE_IDS;
    return this.job(action === 'start' ? '一键启动' : action === 'stop' ? '停止桥接' : '重启服务', async job => {
      for (const id of order.filter(id => ids.includes(id))) {
        job.detail = `正在${action === 'stop' ? '停止' : '启动'} ${id}`;
        try { if (action === 'restart') await this.stop(id); const value = action === 'stop' ? await this.stop(id) : await this.start(id); job.results.push({ id, ok: true, ...value }); }
        catch (error) { job.results.push({ id, ok: false, error: publicError(error) }); this.event(`${id}：${publicError(error)}`, 'warning'); }
      }
    });
  }
  operateTools(action, ids) {
    if (!['start', 'stop'].includes(action) || !Array.isArray(ids) || !ids.length || ids.some(id => !CHAT_TOOL_IDS.includes(id))) throw new Error('聊天工具操作无效。');
    return this.job(action === 'start' ? '启动聊天工具' : '停止聊天工具', async job => {
      for (const id of [...new Set(ids)]) {
        job.detail = `${action === 'start' ? '启动' : '停止'} ${id}`;
        try { job.results.push({ id, ok: true, ...await this.chatTools.operate(action, id) }); }
        catch (error) { job.results.push({ id, ok: false, error: publicError(error) }); }
      }
    });
  }
  async logs(id) {
    if (id === 'control') return this.events.map(row => `[${row.time}] ${row.message}`).join('\n');
    if (!SERVICE_IDS.includes(id)) throw new Error('未知日志。');
    const file = path.join(this.layout.appRoot, `data/logs/${id}.log`);
    let text;
    try { const handle = await fs.open(file, 'r'); try { const stat = await handle.stat(), buffer = Buffer.alloc(Math.min(stat.size, 60000)); await handle.read(buffer, 0, buffer.length, Math.max(0, stat.size - buffer.length)); text = buffer.toString('utf8'); } finally { await handle.close(); } }
    catch { return '本控制台还没有捕获该程序的输出。已运行的外部实例请在原生控制台查看。'; }
    const secrets = new Set();
    const walk = value => { if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { if (/token|password|secret|cookie|api.?key/i.test(key) && typeof item === 'string' && item.length > 3) secrets.add(item); else walk(item); } };
    for (const id of ['qq-main', 'qq-small']) try { walk((await readDocument(await this.file(id))).value); } catch {}
    for (const secret of secrets) text = text.replaceAll(secret, '[凭据已隐藏]');
    return text.split('\n').map(line => /\[in\]|收到.*消息|\[out\].*回复/.test(line) ? line.replace(/(消息|回复|\[in\]).*$/, '$1 [消息正文已隐藏]') : line)
      .join('\n').replace(/(initial password|初始密码|token|password|secret)(["'\s:=]+)[^\s,"']+/gi, '$1$2[已隐藏]');
  }
  async openTool(id) {
    const l = this.layout;
    if (id === 'wechat-config') return this.platform.start({ exe: path.join(process.env.WINDIR || 'C:\\Windows', 'System32/notepad.exe'), args: [path.join(l.personalRoot, 'config/settings.yaml')], cwd: l.personalRoot, gui: true, log: path.join(l.appRoot, 'data/logs/tools.log') });
    if (id === 'export') {
      return this.chatTools.operate('start', 'wechat-export');
    }
    if (['qq-exporter-open', 'qq-viewer-open'].includes(id)) return this.chatTools.open(id.replace('-open', ''));
    if (['wechat-prompt', 'qq-process'].includes(id)) {
      if ((await this.platform.inspect(true)).some(p => p.role === 'record-processing')) throw new Error('已有聊天处理窗口正在运行，请先完成或关闭它。');
      return this.platform.start({ exe: path.join(l.wechatRoot, 'runtime/venv-persona/Scripts/python.exe'), args: ['-B', l.processingEntry, id, l.studioRoot], cwd: l.studioRoot, gui: true, log: path.join(l.appRoot, 'data/logs/processing.log') });
    }
    if (id === 'stop-processing') {
      const targets = (await this.platform.inspect(true)).filter(p => p.role === 'record-processing');
      const directory = path.join(l.studioRoot, '.local/processing'); await fs.mkdir(directory, { recursive: true });
      for (const target of targets) await fs.writeFile(path.join(directory, `${target.pid}.stop`), String(Date.now()));
      return { stopped: true, count: targets.length };
    }
    const folders = { exports: path.join(l.wechatRoot, 'data/exports'), persona: path.join(l.wechatRoot, 'data/persona'), 'qq-exports': path.join(l.qceRoot, 'exports'), 'qq-analysis': path.join(l.qqRoot, 'chat-exports/analysis'), root: l.studioRoot };
    if (!folders[id]) throw new Error('未知工具。');
    return this.platform.start({ exe: path.join(process.env.WINDIR || 'C:\\Windows', 'explorer.exe'), args: [folders[id]], cwd: folders[id], gui: true, log: path.join(l.appRoot, 'data/logs/tools.log') });
  }
}
