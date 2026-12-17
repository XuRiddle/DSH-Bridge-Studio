import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export class WindowsPlatform {
  constructor(layout) { this.layout = layout; this.pending = null; this.cached = null; this.cachedAt = 0; }
  helper(request) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.layout.python, ['-B', path.join(this.layout.appRoot, 'server', 'processes.py')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '', error = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('本机进程检查超时。')); }, 14000);
      child.stdout.on('data', chunk => output += chunk);
      child.stderr.on('data', chunk => error += chunk);
      child.on('error', cause => { clearTimeout(timer); reject(cause); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) return reject(new Error(error.includes('identity changed') ? '进程身份发生变化，已拒绝停止。' : '本机进程操作未完成。'));
        try { resolve(JSON.parse(output)); } catch { reject(new Error('本机进程检查返回了无效结果。')); }
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ layout: this.layout, ...request }));
    });
  }
  async inspect(force = false) {
    if (!force && this.cached && Date.now() - this.cachedAt < 1800) return this.cached;
    if (this.pending) return this.pending;
    this.pending = this.helper({ action: 'inspect', includeOccupied: true }).then(({ items, occupied }) => {
      this.occupied = new Set(occupied);
      this.cached = items; this.cachedAt = Date.now(); return items;
    }).finally(() => this.pending = null);
    return this.pending;
  }
  async stop(process) { const result = await this.helper({ action: 'stop', process }); this.cachedAt = 0; return result; }
  async workerAlive(pid, created) { return (await this.helper({ action: 'worker-alive', worker: { pid, created } })).alive; }
  start({ exe, args = [], cwd, env = {}, log, gui = false }) {
    if (!fs.existsSync(exe)) throw new Error('程序或运行环境不存在，请检查本机安装路径。');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const output = fs.openSync(log, 'a');
    try {
      const child = spawn(exe, args, { cwd, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', ...env }, windowsHide: !gui, detached: true, stdio: ['ignore', output, output] });
      child.on('error', () => {});
      child.unref();
      this.cachedAt = 0;
      return { pid: child.pid };
    } finally { fs.closeSync(output); }
  }
}
