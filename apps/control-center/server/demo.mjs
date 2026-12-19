import { redact, revision } from './config-store.mjs';
import { SERVICE_IDS } from './integrations.mjs';
import { CHAT_TOOL_IDS } from './chat-tools.mjs';
import { BusySettings } from './reply-control.mjs';
import crypto from 'node:crypto';

export class DemoIntegrations {
  constructor() {
    this.events = [{ time: new Date().toISOString(), message: '离线演示：所有操作只影响模拟状态', level: 'info' }];
    this.jobs = new Map(); this.running = new Set(['dsh', 'snowluma', 'qq-main', 'qq-small']);
    this.replyState = { enabled: false, epoch: 0, pending: false, adapters: [{ channel: 'qq-main', online: true }, { channel: 'qq-small', online: true }, { channel: 'wechat-personal', online: true }] };
    const busy = new BusySettings();
    this.replyControl = { busy, snapshot: async () => ({ ...structuredClone(this.replyState), busy: busy.read() }), set: async (enabled, epoch) => {
      if (typeof enabled !== 'boolean' || epoch !== this.replyState.epoch) throw Object.assign(new Error('接管状态已变化。'), { status: 409 });
      this.replyState = { ...this.replyState, enabled, epoch: epoch + 1 }; return this.replyControl.snapshot();
    } };
    const exportJobs = [];
    this.exports = {
      qqList: async () => ({ account: '10000001', contacts: [{ id: '1:demo-friend', uid: 'demo-friend', name: '测试好友', chatType: 1 }, { id: '2:demo-group', uid: 'demo-group', name: '测试群聊', chatType: 2 }] }),
      accounts: async () => ({ accounts: [{ account: 'example_account_ab12', wxid: 'demo_wechat', dbDir: 'D:/Demo/xwechat_files' }], localAsr: true, voiceDecoder: true }),
      wechatList: async () => ({ contacts: [{ username: 'demo_friend', name: '测试微信好友', is_group: false }] }),
      create: async body => { const job = { id: crypto.randomUUID(), channel: body.channel, status: 'running', progress: 35, message: '离线演示：正在处理合成记录', createdAt: new Date().toISOString() }; exportJobs.unshift(job); return job; },
      list: async () => ({ jobs: exportJobs }),
      cancel: async id => { const job = exportJobs.find(row => row.id === id); if (!job) throw new Error('任务不存在'); job.status = 'cancelled'; job.message = '演示任务已取消'; return job; },
      open: async () => ({ opened: true, demo: true }),
    };
    this.documents = {
      'qq-main': { instanceId: 'main', ownerQQ: 10000001, consolePort: 3100, stateDir: 'state-main', snowluma: { expectedSelfQQ: '10000001', homeDir: 'D:/Demo/SnowLuma', httpUrl: 'http://127.0.0.1:3000', wsUrl: 'ws://127.0.0.1:3001', accessToken: 'demo-token-not-a-real-secret' }, dsh: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'max' }, allow: { private: [10000002, 10000003], groups: [] }, deny: { private: [], groups: [] }, allowAllWhenEmpty: false, sendDelayMs: 300, role: { maxInjectChars: 6000 }, socialV2: { autoReplyCheckMs: 30000, agentPreset: 'qq-chat-v2', enabled: true } },
      'wechat-settings': { wechat: { master_chat: '测试好友', self_nick: '测试本人', self_nick_aliases: [], bot_account: 'example_account_ab12', group_chats: [], ignore_self: true }, llm: { group_default: 'harness', dsh_timeout: 240 }, behavior: { group_active_speak: false, ack_message: '', max_reply_chars: 1500, max_history_msgs: 20 } },
      'wechat-personas': { default_mask: '微信助手', masks: { 微信助手: { persona: '用自然、简洁的中文回复。没有依据的个人事实不要编造。' } } },
      'wechat-rules': { rules: [], web_search_guide: '' }, 'wechat-policy': { disabled_tools: ['tool-bash', 'tool-pwsh', 'tool-fs'], include_default_roots: false },
      'snowluma-runtime': { webuiPort: 5099, webuiHost: '127.0.0.1', hookAutoLoad: false, logMaxTotalMb: 1024, logRetainDays: 7, logPerUin: false },
      'snowluma-account-main': { mode: 'snapshot', networks: { httpServers: [{ name: 'HTTP', host: '127.0.0.1', port: 3000, accessToken: 'demo-only', messageFormat: 'array' }], wsServers: [{ name: 'WebSocket', host: '127.0.0.1', port: 3001, role: 'Universal', accessToken: 'demo-only', messageFormat: 'array' }] }, historySync: { enabled: false } },
    };
    this.documents['qq-small'] = structuredClone(this.documents['qq-main']);
    Object.assign(this.documents['qq-small'], { instanceId: 'small', consolePort: 3101, stateDir: 'state' });
    this.documents['qq-small'].snowluma.expectedSelfQQ = '10000004';
    this.documents['snowluma-account-small'] = structuredClone(this.documents['snowluma-account-main']);
    this.role = '本人风格'; this.roleMode = 'active'; this.roleText = '# 本人风格\n\n这是离线演示人物卡，不来自真实聊天。'; this.authenticated = false;
  }
  event(message) { this.events.push({ time: new Date().toISOString(), message, level: 'info' }); }
  prepareQqExport() { this.replyState.enabled = false; this.replyState.epoch++; return this.operate('stop', ['qq-main','qq-small','snowluma']); }
  async snapshot() {
    const names = ['DeepSeek Harness', 'SnowLuma', 'QQ 大号代聊', 'QQ 小号助手', '微信个人号代聊'];
    return { demo: true, localOnly: true, dshUrl: 'http://127.0.0.1:3080', snowUrl: 'http://127.0.0.1:5099', snowAuthenticated: this.authenticated,
      replyControl: await this.replyControl.snapshot(), tools: CHAT_TOOL_IDS.map(id => ({ id, name: id, state: this.running.has(id) ? 'running' : 'stopped' })),
      wechatReady: { ready: true, detail: '演示账号已配置' }, events: this.events, jobs: [...this.jobs.values()], generatedAt: new Date().toISOString(),
      services: SERVICE_IDS.map((id, index) => ({ id, name: names[index], description: ['桥接共用基础服务', 'QQ 接入与 OneBot 网关', '本人 QQ 的白名单好友', '管理员独立助手', '指定好友与群聊'][index], state: this.running.has(id) ? 'running' : 'stopped', detail: this.running.has(id) ? '离线模拟运行中' : '尚未启动', canStop: id !== 'dsh', canStart: true, pids: this.running.has(id) ? [1000 + index] : [], url: id === 'snowluma' ? 'http://127.0.0.1:5099' : null })) };
  }
  async config(id) { if (!this.documents[id]) throw new Error('未知配置项目。'); const value = redact(this.documents[id]); return { id, value, revision: revision(JSON.stringify(value)), file: `D:/Demo/${id}.json` }; }
  async saveConfig(id, body) { const old = await this.config(id); if (old.revision !== body.revision) throw Object.assign(new Error('配置已变化，请重新读取。'), { status: 409 }); this.documents[id] = body.value; this.event('演示：保存 ' + id); return { ...(await this.config(id)), saved: true, applied: false, detail: '演示配置已保存；没有修改真实文件。' }; }
  operate(action, ids) { const id = String(Date.now()), job = { id, label: action === 'start' ? '一键启动' : '停止桥接', state: 'done', detail: '离线演示操作完成', results: ids.map(id => ({ id, ok: true })) }; for (const service of ids) { if (action === 'stop' && service !== 'dsh') this.running.delete(service); else if (action !== 'stop') this.running.add(service); } this.jobs.set(id, job); this.event(`演示：${action} ${ids.join('、')}`); return job; }
  async roleState() { return { current: { role: this.role, mode: this.roleMode }, roles: ['本人风格', '小鲸鱼'], stateDirectory: 'D:/Demo/state' }; }
  operateTools(action, ids) {
    if (!['start', 'stop'].includes(action) || !Array.isArray(ids) || !ids.length || ids.some(id => !CHAT_TOOL_IDS.includes(id))) throw new Error('聊天工具操作无效。');
    return this.operate(action, ids);
  }
  async setRole(id, body) { this.role = body.role; this.roleMode = body.mode || this.roleMode; return { ok: true }; }
  async roleDocument(name) { return { name, text: this.roleText, revision: revision(this.roleText) }; }
  async saveRoleDocument(name, body) { this.roleText = body.text; return { name, detail: '演示人物卡已保存。', revision: revision(this.roleText) }; }
  async snowLogin() { this.authenticated = true; return { authenticated: true }; }
  async snowCall(endpoint) { return endpoint.includes('processes') ? { success: true, processes: [{ pid: 1024, name: 'QQ.exe', status: '演示已接入' }] } : { success: true, data: { running: true } }; }
  async weixin(method, payload) {
    if (method === 'provision.begin' || method === 'provision.poll') return { attemptId: 'demo-attempt', state: 'pending', expiresAt: Date.now() + 180000, demo: true };
    if (method !== 'connection.status') this.event('演示微信设置：' + method);
    return { bots: [{ botId: 'demo_weixin', alias: '我的微信入口', connected: true, workspace: 'D:/Demo/workspace', agentPreset: 'standard', busyMessageMode: 'queue' }], configured: 1, connected: 1 };
  }
  async logs() { return this.events.map(item => `[${item.time}] ${item.message}`).join('\n'); }
  async openTool(id) { this.event('演示工具：' + id); return { opened: true, demo: true }; }
  async wechatCall(endpoint, method, payload) { return endpoint === '/api/sessions' ? { sessions: [{ chat_id: 'example_friend', nick: '测试好友', kind: '私聊', listen: true }, { chat_id: 'example_group@chatroom', nick: '测试群聊', kind: '群聊', listen: false }] } : { ok: true }; }
}
