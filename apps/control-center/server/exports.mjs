import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
const safeMessage = value => String(value || '').replace(/(token|password|secret|authorization)[\s:=]+[^\s,]+/gi, '$1 [已隐藏]').slice(0, 300);
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

export class ExportManager {
  constructor(layout, platform, fetcher = fetch) { this.layout = layout; this.platform = platform; this.fetcher = fetcher; this.jobs = new Map(); this.qqContacts = new Map(); this.wechatContacts = new Map(); this.writes = new Map(); this.activeWorkers = new Set(); this.ready = this.restore(); }
  async restore() {
    const directory = path.join(this.layout.studioRoot, '.local/export-jobs'); let files; try { files = await fs.readdir(directory); } catch { return; }
    for (const name of files.filter(name => /^[a-f0-9-]{36}\.json$/.test(name))) {
      try { const row = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')); if (row.id && ['qq', 'wechat'].includes(row.channel)) this.jobs.set(row.id, row); } catch {}
    }
  }
  async qce(endpoint, method = 'GET', body) {
    const processes = await this.platform.inspect(true);
    if (!processes.some(p => p.role === 'qce-server' && p.ports.includes(40652))) throw new Error('请先启动 QQ 实时提取器并登录 QQ；聊天查看器不能提取新记录。');
    let token; try { token = JSON.parse(await fs.readFile(path.join(this.layout.qceRoot, 'local-config/security.json'), 'utf8')).accessToken; } catch { throw new Error('QQ 提取器本机认证配置不可用。'); }
    const response = await this.fetcher('http://127.0.0.1:40652' + endpoint, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
    let value; try { value = await response.json(); } catch { throw new Error('QQ 提取器返回了无效响应。'); }
    if (!response.ok || value.success !== true) {
      const code = value.error?.context?.code;
      throw new Error(({ STANDALONE_MODE: '当前为查看模式，请启动实时提取器。', TASK_ALREADY_FINISHED: '该任务已经结束。', INVALID_TOKEN: 'QQ 提取器认证已变化，请重新打开原页面确认。', EXPORT_TASK_LIMIT_REACHED: 'QQ 导出任务过多，请等待已有任务完成。' })[code] || `QQ 提取操作未完成${code ? `（${String(code).replace(/[^A-Z_]/g, '')}）` : ''}。`);
    }
    return value.data;
  }
  async qqList() {
    const info = await this.qce('/api/system/info');
    if (info.mode !== 'plugin' || !info.napcat?.online) throw new Error('QQ 实时提取器尚未登录在线账号。');
    const pages = async (route, field) => {
      const all = []; let last;
      for (let page = 1; page <= 20; page++) { last = await this.qce(`/api/${route}?page=${page}&limit=2000`); all.push(...(last[field] || [])); if (!last.hasNext) break; }
      return { [field]: all, hasNext: last?.hasNext };
    };
    const [friends, groups] = await Promise.all([pages('friends', 'friends'), pages('groups', 'groups')]);
    const contacts = [...(friends.friends || []).map(row => ({ id: `1:${row.uid}`, uid: row.uid, uin: String(row.uin), name: row.remark || row.nick, chatType: 1 })), ...(groups.groups || []).map(row => ({ id: `2:${row.groupCode}`, uid: row.groupCode, name: row.remark || row.groupName, chatType: 2 }))];
    this.qqAccount = String(info.napcat.selfInfo?.uin || ''); this.qqContacts = new Map(contacts.map(row => [row.id, row]));
    return { account: this.qqAccount, contacts, hasMore: Boolean(friends.hasNext || groups.hasNext) };
  }
  worker(request, { progress = () => {}, events = () => {} } = {}) {
    return new Promise((resolve, reject) => {
      const l = this.layout, temp = path.join(l.wechatRoot, 'runtime/temp');
      const child = spawn(path.join(l.wechatRoot, 'runtime/venv-export/Scripts/python.exe'), ['-B', path.join(l.appRoot, 'server/wechat-export-worker.py')], {
        cwd: l.studioRoot, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', TEMP: temp, TMP: temp }, stdio: ['pipe', 'pipe', 'ignore'],
      });
      let buffer = '', result, failed, cancelled = false, settled = request.action === 'accounts', cleanup = {};
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => { buffer += chunk; let split; while ((split = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, split); buffer = buffer.slice(split + 1);
        let event; try { event = JSON.parse(line); } catch { failed = '微信处理进程返回了无效事件。'; continue; }
        events(event);
        if (event.type === 'progress') progress(safeMessage(event.message));
        if (event.type === 'result') result = event.data;
        if (event.type === 'error') failed = safeMessage(event.message);
        if (event.type === 'cancelled') cancelled = true;
        if (event.type === 'cleanup') cleanup = { sensitive_cache_cleanup: event.sensitive_cache_cleanup, sensitive_cache_cleanup_error: event.sensitive_cache_cleanup_error };
        if (event.type === 'settled') settled = true;
      } });
      child.on('error', () => reject(new Error('微信处理环境无法启动。')));
      child.on('close', code => { if (code || failed) reject(new Error(failed || '微信处理进程未完成。')); else if (!settled) reject(new Error('微信处理进程未完成安全收尾。')); else if (cancelled) resolve({ cancelled: true, ...cleanup }); else if (result !== undefined) resolve({ ...result, ...cleanup }); else reject(new Error('微信处理进程未返回结果。')); });
      child.stdin.on('error', () => {}); child.stdin.end(JSON.stringify({ ...request, studioRoot: l.studioRoot }));
    });
  }
  async accounts() { return this.worker({ action: 'accounts' }); }
  async wechatList(body) {
    if (typeof body.account !== 'string' || typeof body.dbDir !== 'string' || body.account.length > 200 || body.dbDir.length > 500) throw new Error('请先选择微信账号。');
    const result = await this.worker({ action: 'contacts', account: body.account, dbDir: body.dbDir });
    this.wechatContacts.set(body.account + ':' + body.dbDir, new Set(result.contacts.map(row => row.username))); return result;
  }
  persist(job) {
    const directory = path.join(this.layout.studioRoot, '.local/export-jobs'), value = JSON.stringify(job);
    const task = (this.writes.get(job.id) || Promise.resolve()).catch(() => {}).then(async () => {
      await fs.mkdir(directory, { recursive: true }); const file = path.join(directory, job.id + '.json'), temporary = file + '.' + crypto.randomUUID() + '.tmp';
      await fs.writeFile(temporary, value, { mode: 0o600 }); await fs.rename(temporary, file);
    });
    this.writes.set(job.id, task); return task;
  }
  saveLater(job) { void this.persist(job).catch(() => { job.connectionNotice = '任务记录暂未写入磁盘，请保留当前页面并检查磁盘空间。'; }); }
  async create(body) {
    await this.ready;
    if (!['qq', 'wechat'].includes(body.channel)) throw new Error('导出渠道无效。');
    if (body.channel === 'wechat') await this.reconcileWechat();
    const id = crypto.randomUUID(), job = { id, channel: body.channel, account: body.account, contactId: body.contactId, status: 'pending', progress: null, message: '正在准备导出', createdAt: new Date().toISOString() };
    if (body.channel === 'qq') {
      const info = await this.qce('/api/system/info');
      if (info.mode !== 'plugin' || !info.napcat?.online || String(info.napcat.selfInfo?.uin) !== body.account || body.account !== this.qqAccount) throw new Error('QQ 登录账号已变化，请重新读取联系人后导出。');
      const contact = this.qqContacts.get(body.contactId); if (!contact) throw new Error('请从当前账号联系人列表选择会话。');
      const formats = { JSON: '/api/messages/export', TXT: '/api/messages/export', HTML: '/api/messages/export', EXCEL: '/api/messages/export', STREAMING_ZIP: '/api/messages/export-streaming-zip', STREAMING_JSONL: '/api/messages/export-streaming-jsonl' };
      if (!formats[body.format]) throw new Error('QQ 导出格式无效。');
      const filter = { includeRecalled: body.includeRecalled === true };
      for (const name of ['startTime', 'endTime']) if (body[name] !== undefined && body[name] !== null) { if (!Number.isSafeInteger(body[name]) || body[name] < 0) throw new Error('导出时间范围无效。'); filter[name] = body[name]; }
      if (filter.startTime && filter.endTime && filter.startTime > filter.endTime) throw new Error('结束时间不能早于开始时间。');
      const value = await this.qce(formats[body.format], 'POST', { peer: { chatType: contact.chatType, peerUid: contact.uid, ...(contact.uin ? { peerUin: contact.uin } : {}), guildId: '' }, sessionName: contact.name, format: body.format, filter,
        options: { batchSize: body.format.startsWith('STREAMING') ? 3000 : 5000, includeResourceLinks: true, includeSystemMessages: true, prettyFormat: true, preferGroupMemberName: true, debugExport: false, outputDir: path.join(this.layout.qceRoot, 'exports'), skipDownloadResourceTypes: ['image','video','audio','file'].filter(type => body.media?.[type] !== true) } });
      if (!value.taskId) throw new Error('QQ 提取器未返回任务编号。');
      Object.assign(job, { nativeId: String(value.taskId), contactName: contact.name, format: body.format });
    } else {
      if (!this.wechatContacts.get(body.account + ':' + body.dbDir)?.has(body.contactId)) throw new Error('请先读取所选微信账号的会话列表。');
      if ([...this.jobs.values()].some(row => row.channel === 'wechat' && !TERMINAL.has(row.status))) throw new Error('已有微信导出任务，请完成或取消后再启动。');
      Object.assign(job, { outputDir: path.join(this.layout.wechatRoot, 'data/exports/studio-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + id.slice(0,8)) });
      const cancelFile = path.join(this.layout.studioRoot, '.local/export-jobs', id + '.cancel');
      this.jobs.set(id, job);
      try { await this.persist(job); } catch (error) { this.jobs.delete(id); throw error; }
      this.activeWorkers.add(id);
      this.worker({ action: 'export', account: body.account, dbDir: body.dbDir, contactId: body.contactId, outputDir: job.outputDir, cancelFile, statusFile: path.join(this.layout.studioRoot, '.local/export-jobs', id + '.worker.json'),
        export_images: body.media?.image === true, export_files: body.media?.file === true, export_voices: body.media?.audio === true, export_videos: body.media?.video === true, transcribe_voices: body.transcribeVoices === true },
        { progress: message => { job.status = job.cancelRequested ? 'cancelling' : 'running'; job.message = message; this.saveLater(job); } })
        .then(result => { job.status = result.cancelled ? 'cancelled' : 'completed'; job.message = result.cancelled ? '已取消，原始聊天保留。' : '导出完成'; job.result = result; })
        .catch(error => { job.status = 'failed'; job.message = safeMessage(error.message); })
        .finally(() => { this.activeWorkers.delete(id); job.finishedAt = new Date().toISOString(); this.saveLater(job); });
      return job;
    }
    this.jobs.set(id, job); await this.persist(job); return job;
  }
  async reconcileWechat() {
    for (const job of this.jobs.values()) if (job.channel === 'wechat' && !TERMINAL.has(job.status)) {
      try {
        const state = JSON.parse(await fs.readFile(path.join(this.layout.studioRoot, '.local/export-jobs', job.id + '.worker.json'), 'utf8'));
        const alive = typeof this.platform.workerAlive === 'function' ? await this.platform.workerAlive(state.pid, state.created) : this.activeWorkers.has(job.id);
        Object.assign(job, { status: job.cancelRequested && state.status === 'running' ? 'cancelling' : state.status, message: safeMessage(state.message || job.message), result: { ...(state.result || job.result || {}), sensitive_cache_cleanup: state.sensitive_cache_cleanup, sensitive_cache_cleanup_error: state.sensitive_cache_cleanup_error } });
        if (!alive && !TERMINAL.has(job.status)) { job.status = 'interrupted'; job.message = '上次处理进程已结束且没有完整终态，已有文件保留；请确认后重新创建任务。'; this.saveLater(job); }
      } catch { if (!this.activeWorkers.has(job.id) && Date.now() - Date.parse(job.createdAt) > 60000) { job.status = 'interrupted'; job.message = '上次处理未返回完整状态，已有文件保留。'; this.saveLater(job); } }
    }
  }
  async list() {
    await this.ready; await this.reconcileWechat();
    const qq = [...this.jobs.values()].filter(row => row.channel === 'qq' && !TERMINAL.has(row.status));
    if (qq.length) {
      try {
        const raw = await this.qce('/api/tasks'); const tasks = raw.tasks || [];
        for (const job of qq) {
          const task = tasks.find(t => String(t.id || t.taskId) === job.nativeId); if (!task) continue;
          let outputDir; if (task.filePath) { try { outputDir = (await fs.stat(task.filePath)).isDirectory() ? task.filePath : path.dirname(task.filePath); } catch { outputDir = path.dirname(task.filePath); } }
          Object.assign(job, { status: task.status, progress: task.progress, message: safeMessage(task.progressMessage || task.message || task.error), outputDir, result: { filePath: task.filePath, messageCount: task.messageCount } }); this.saveLater(job);
        }
      } catch (error) { for (const job of qq) job.connectionNotice = safeMessage(error.message); }
    }
    return { jobs: [...this.jobs.values()].slice(-100) };
  }
  async cancel(id) {
    const job = this.jobs.get(id); if (!job || TERMINAL.has(job.status)) throw new Error('该导出任务不存在或已经结束。');
    if (job.channel === 'qq') await this.qce('/api/tasks/' + encodeURIComponent(job.nativeId) + '/cancel', 'POST', {});
    else await fs.writeFile(path.join(this.layout.studioRoot, '.local/export-jobs', id + '.cancel'), 'cancel');
    job.cancelRequested = true; job.status = 'cancelling'; job.message = '正在取消，等待当前处理步骤结束并清理临时密钥…'; await this.persist(job); return job;
  }
  async open(id) {
    const job = this.jobs.get(id); if (!job?.outputDir) throw new Error('任务尚未生成输出目录。');
    const actual = await fs.realpath(job.outputDir);
    const roots = [await fs.realpath(job.channel === 'wechat' ? path.join(this.layout.wechatRoot, 'data/exports') : path.join(this.layout.qceRoot, 'exports'))];
    if (!roots.some(root => { const relative = path.relative(root, actual); return !relative.startsWith('..') && !path.isAbsolute(relative); })) throw new Error('任务输出目录越界。');
    return this.platform.start({ exe: path.join(process.env.WINDIR || 'C:\\Windows', 'explorer.exe'), args: [actual], cwd: actual, gui: true, log: path.join(this.layout.appRoot, 'data/logs/tools.log') });
  }
}
