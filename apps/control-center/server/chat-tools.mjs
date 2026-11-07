import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';

export const CHAT_TOOL_IDS = ['qq-exporter', 'qq-viewer', 'wechat-export'];
export const TOOL_PORTS = { exporter: 40652, viewer: 40653, bridge: 40655 };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function privateJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch { throw new Error('聊天工具的本机配置无法读取或格式不正确，请检查原生配置文件。'); }
}

// A bind check never tries to reclaim a port from another application.
export async function requireFreePort(port) {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', () => reject(new Error(`端口 ${port} 已被占用，请先关闭对应程序或检查端口。`)));
    server.listen(port, '127.0.0.1', resolve);
  });
  await new Promise(resolve => server.close(resolve));
}

export class ChatTools {
  constructor(layout, platform, fetcher = fetch) { this.layout = layout; this.platform = platform; this.fetcher = fetcher; this.operations = new Set(); }
  targets(id, processes) {
    if (id === 'wechat-export') return processes.filter(p => p.role === 'wechat-export');
    if (id === 'qq-viewer') {
      const parents = new Set(processes.filter(p => p.role === 'qq-viewer').map(p => p.pid));
      return processes.filter(p => p.role === 'qq-viewer' || p.role === 'qce-server' && (parents.has(p.ppid) || p.ports.includes(TOOL_PORTS.viewer)));
    }
    const viewers = new Set(this.targets('qq-viewer', processes).map(p => p.pid));
    return processes.filter(p => p.role === 'qce-server' && !viewers.has(p.pid));
  }
  async snapshot(processes) {
    const names = { 'qq-exporter': 'QQ 实时聊天提取', 'qq-viewer': 'QQ 聊天查看器', 'wechat-export': '微信聊天导出' };
    return CHAT_TOOL_IDS.map(id => ({ id, name: names[id], state: this.targets(id, processes).length ? 'running' : id === 'qq-exporter' && processes.some(p => p.role === 'qce-launcher') && !processes.some(p => p.qceHost) ? 'starting' : 'stopped',
      url: id === 'wechat-export' ? null : `http://127.0.0.1:${id === 'qq-viewer' ? TOOL_PORTS.viewer : TOOL_PORTS.exporter}/qce/`,
      detail: id === 'qq-exporter' ? '需要通过专用启动器打开 QQ；保留现有 QQ 窗口。' : id === 'qq-viewer' ? '浏览已导出文件，无需重新登录 QQ。' : '已使用项目内的 rust-silk 与 SenseVoice 模型。' }));
  }
  environment(mode) {
    const l = this.layout;
    return { QCE_CONFIG_DIR: path.join(l.qceRoot, 'local-config'), QCE_LOG_DIR: path.join(l.qceRoot, 'logs'),
      QCE_LOG_FILE: path.join(l.qceRoot, `logs/${mode}.log`), QCE_NO_AUTO_OPEN: '1',
      QCE_STATIC_DIR: path.join(l.qceRoot, 'static/qce'), QCE_SERVER_PORT: String(TOOL_PORTS[mode]), QCE_BRIDGE_PORT: String(TOOL_PORTS.bridge) };
  }
  async napcatProcesses(processes) {
    const hosts = processes.filter(p => p.role === 'qq-client' && p.qceHost && p.ports.includes(6099));
    if (hosts.length && this.layout.qceHostRecord) {
      const { pid, created, exe } = hosts[0];
      await fs.writeFile(this.layout.qceHostRecord, JSON.stringify({ pid, created, exe, qceRoot: this.layout.qceRoot }));
    }
    return hosts;
  }
  async napcatToggle(enable, processes) {
    if (!(await this.napcatProcesses(processes)).length) return false;
    const config = await privateJson(path.join(this.layout.qceRoot, 'config/webui.json'));
    if (config.enableTwoFactorAuth === true || config.enableTwoFactor === true) throw new Error('NapCat 开启了双重验证，请在原生管理页完成本次插件启停。');
    if (typeof config.token !== 'string' || !config.token) throw new Error('NapCat 的本机管理凭据尚未就绪。');
    const call = async (endpoint, payload, credential) => {
      const response = await this.fetcher(`http://127.0.0.1:6099/api/${endpoint}`, { method: 'POST',
        headers: { 'content-type': 'application/json', ...(credential ? { authorization: `Bearer ${credential}` } : {}) },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
      let value;
      try { value = await response.json(); } catch { throw new Error('NapCat 返回了无效的管理响应。'); }
      if (!response.ok || value.code !== 0) throw new Error('NapCat 未确认本次插件管理操作，请检查其原生控制台。');
      return value.data;
    };
    const hash = crypto.createHash('sha256').update(config.token + '.napcat').digest('hex');
    const login = await call('auth/login', { hash });
    if (!login?.Credential) throw new Error('NapCat 本机登录未完成。');
    await call('Plugin/SetStatus', { id: 'napcat-plugin-qce', enable }, login.Credential);
    return true;
  }
  async operate(action, id) {
    if (!CHAT_TOOL_IDS.includes(id) || !['start', 'stop'].includes(action)) throw new Error('未知聊天工具操作。');
    if (this.operations.has(id)) throw new Error('该工具正在启停，请稍候。');
    this.operations.add(id);
    try { return await this[action](id); } finally { this.operations.delete(id); }
  }
  async start(id) {
    const l = this.layout, processes = await this.platform.inspect(true), targets = this.targets(id, processes);
    if (targets.length) return { reused: true, detail: '复用已运行的工具。' };
    const log = path.join(l.appRoot, `data/logs/${id}.log`), port = id === 'qq-viewer' ? TOOL_PORTS.viewer : TOOL_PORTS.exporter;
    if (id === 'wechat-export') {
      await fs.mkdir(path.join(l.wechatRoot, 'runtime/temp'), { recursive: true });
      this.platform.start({ exe: path.join(l.wechatRoot, 'runtime/venv-export/Scripts/python.exe'), args: ['-B', l.exportEntry], cwd: l.wechatRoot, gui: true, log,
        env: { WECHAT_EXPORT_APPDATA_DIR: l.wechatMediaRoot, WECHATAUTO_KEYS_DIR: path.join(l.wechatRoot, 'data/export-key-cache'),
          TEMP: path.join(l.wechatRoot, 'runtime/temp'), TMP: path.join(l.wechatRoot, 'runtime/temp') } });
    } else {
      await requireFreePort(port);
      if (id === 'qq-viewer') {
        this.platform.start({ exe: l.node, args: [l.qceViewerEntry, String(port)], cwd: l.qceRoot, env: this.environment('viewer'), log });
      } else {
        if (processes.some(p => ['snowluma', 'qq-bridge'].includes(p.role))) throw new Error('请先点击“暂停自动回复并准备 QQ 导出”，停止 QQ 桥接和 SnowLuma，避免对同一 QQ 同时加载两种接入框架。');
        await requireFreePort(TOOL_PORTS.bridge);
        const patch = await fs.readFile(path.join(l.qceRoot, 'plugins/napcat-plugin-qce/runtime/rustBridge.mjs'), 'utf8');
        if (!patch.includes('Studio: never terminate unrelated port owners')) throw new Error('QQ 提取器尚未安装端口保护适配。');
        const hosts = await this.napcatProcesses(processes);
        if (hosts.length) {
          if (hosts.some(p => p.qcePort !== TOOL_PORTS.exporter)) throw new Error('当前 NapCat 来自旧的启动环境。请自行退出该 QQ，再使用根目录 Start-QQ-Chat-Exporter.cmd 打开。');
          // The original host keeps its launch-time environment. Explicitly unload/reload
          // only our exporter plugin, never QQ; then inspect its actual listening port.
          await this.napcatToggle(false, processes);
          await this.napcatToggle(true, await this.platform.inspect(true));
        } else {
          if (processes.some(p => p.role === 'qce-launcher')) throw new Error('QQ 专用启动器仍在运行，请先在其窗口完成 QQ 登录。');
          if (processes.some(p => p.role === 'qq-client')) throw new Error('QQ 当前已打开。请先保存工作并自行退出 QQ，再点“启动实时提取”；之后在新开的 QQ 中登录。现有 QQ 不会被关闭。');
          await requireFreePort(6099);
          let qqExe;
          try { qqExe = (await fs.readFile(path.join(l.qceRoot, 'config/qq_path.txt'), 'utf8')).trim(); } catch {}
          if (!qqExe || path.basename(qqExe).toLowerCase() !== 'qq.exe') throw new Error('未找到 QQ 安装路径，请先在 runtime/qq-chat-exporter/config/qq_path.txt 填入 QQ.exe 的完整路径。');
          await fs.access(qqExe);
          this.platform.start({ exe: path.join(l.qceRoot, 'napimain.exe'), args: [qqExe, path.join(l.qceRoot, 'napiloader.dll'), path.join(l.qceRoot, 'nativeLoader.cjs').replaceAll('\\', '/')], cwd: l.qceRoot,
            env: { ...this.environment('exporter'), NAPCAT_INJECT_PATH: path.join(l.qceRoot, 'napiloader.dll'), NAPCAT_LAUNCHER_PATH: path.join(l.qceRoot, 'napimain.exe'), NAPCAT_MAIN_PATH: path.join(l.qceRoot, 'nativeLoader.cjs').replaceAll('\\', '/') }, log, gui: true });
        }
      }
    }
    for (const until = Date.now() + 18000; Date.now() < until;) {
      await delay(500);
      const current = this.targets(id, await this.platform.inspect(true));
      if (id === 'wechat-export' && current.length || id !== 'wechat-export' && current.some(p => p.role === 'qce-server' && p.ports.length)) {
        return { started: true, detail: '工具已启动。', ...(id === 'wechat-export' ? {} : { url: `http://127.0.0.1:${current.find(p => p.role === 'qce-server')?.ports[0] || port}/qce/` }) };
      }
    }
    throw new Error('启动尚未就绪；实时提取需在 QQ 登录后加载。请查看原生窗口与本机日志。');
  }
  async stop(id) {
    const l = this.layout, processes = await this.platform.inspect(true), targets = this.targets(id, processes);
    if (!targets.length && id === 'qq-exporter' && !(await this.napcatProcesses(processes)).length && processes.some(p => p.role === 'qce-launcher')) throw new Error('QQ 还在启动或等待登录，请在原生窗口完成登录后再停用 QCE 插件。');
    if (!targets.length && (id !== 'qq-exporter' || !(await this.napcatProcesses(processes)).length)) return { stopped: true, count: 0 };
    if (id === 'wechat-export') {
      const control = path.join(l.wechatRoot, 'data/export-control');
      let state;
      try { state = JSON.parse(await fs.readFile(path.join(control, 'status.json'), 'utf8')); } catch {}
      if (!state || Date.now() - state.updatedAt > 8000 || !targets.some(p => p.pid === state.pid)) throw new Error('导出窗口状态未确认，请在导出窗口内关闭，避免中断文件写入。');
      if (state.busy) throw new Error('微信导出或资源处理正在进行，请完成后再关闭。');
      await fs.writeFile(path.join(control, 'stop.json'), JSON.stringify({ pid: state.pid, requestedAt: Date.now() }));
    } else if (id === 'qq-exporter') {
      if (!await this.napcatToggle(false, processes)) throw new Error('NapCat 管理接口未就绪，请在其原生界面停用 QCE 插件。QQ 窗口会保留。');
    } else {
      // Windows does not deliver the Node SIGTERM handler when the parent is terminated.
      // Stop only the verified native child first, then its verified standalone wrapper.
      for (const p of [...targets].sort((a, b) => (a.role === 'qce-server' ? -1 : 1) - (b.role === 'qce-server' ? -1 : 1))) await this.platform.stop(p);
    }
    for (const until = Date.now() + 12000; Date.now() < until;) {
      await delay(350);
      if (!this.targets(id, await this.platform.inspect(true)).length) return { stopped: true, count: targets.length, detail: '工具已停止，QQ/微信客户端保留。' };
    }
    throw new Error('工具仍在运行，请查看原生窗口；未强制关闭 QQ 或微信。');
  }
  async open(id) {
    const processes = await this.platform.inspect(true), targets = this.targets(id, processes);
    const port = targets.find(p => p.role === 'qce-server')?.ports.find(p => p === TOOL_PORTS.viewer || p === TOOL_PORTS.exporter);
    if (!port) throw new Error('请先启动对应的 QQ 聊天工具。');
    const security = await privateJson(path.join(this.layout.qceRoot, 'local-config/security.json'));
    if (typeof security.accessToken !== 'string' || !security.accessToken) throw new Error('QCE 本机登录凭据未就绪。');
    // Token goes directly to the local browser, never the management API response or logs.
    const url = `http://127.0.0.1:${port}/qce/auth?token=${encodeURIComponent(security.accessToken)}`;
    const opener = path.resolve(this.layout.appRoot, '../../scripts/open-local-url.ps1');
    this.platform.start({ exe: path.join(process.env.WINDIR || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), args: ['-NoProfile', '-File', opener, '-Url', url], cwd: this.layout.appRoot, log: path.join(this.layout.appRoot, 'data/logs/tools.log') });
    return { opened: true };
  }
}
