import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createLayout, SERVICE_IDS } from '../apps/control-center/server/integrations.mjs';
import { CHAT_TOOL_IDS } from '../apps/control-center/server/chat-tools.mjs';
import { WindowsPlatform } from '../apps/control-center/server/platform.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const layout = createLayout(path.join(root, 'apps/control-center'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const base = 'http://127.0.0.1:3190';
async function health() {
  try {
    const response = await fetch(base + '/health', { signal: AbortSignal.timeout(1500) });
    const value = await response.json();
    if (value.app !== 'dsh-bridge-control-center' || value.demo) throw new Error('管理端口被其他程序占用。');
    return true;
  } catch (error) { if (error.message === '管理端口被其他程序占用。') throw error; return false; }
}
async function ensureControl() {
  if (await health()) return;
  const platform = new WindowsPlatform(layout);
  platform.start({ exe: layout.node, args: [layout.controlEntry], cwd: layout.appRoot, log: path.join(root, '.local/logs/control-center.log') });
  for (const until = Date.now() + 20000; Date.now() < until;) { await delay(400); if (await health()) return; }
  throw new Error('统一控制台未就绪，请查看 .local/logs。');
}
async function stopProcessing() {
  const platform = new WindowsPlatform(layout);
  const targets = (await platform.inspect(true)).filter(p => p.role === 'record-processing');
  const control = path.join(root, '.local/processing');
  await fs.mkdir(control, { recursive: true });
  for (const target of targets) await fs.writeFile(path.join(control, `${target.pid}.stop`), String(Date.now()));
  for (const until = Date.now() + 12000; Date.now() < until;) {
    if (!(await platform.inspect(true)).some(p => targets.some(t => t.pid === p.pid && t.created === p.created))) return;
    await delay(400);
  }
  throw new Error('处理窗口还在等待文件选择，请先取消选择或关闭该窗口。');
}
async function main() {
  const [action, ...requested] = process.argv.slice(2);
  if (action === 'stop-control') {
    const platform = new WindowsPlatform(layout);
    const targets = (await platform.inspect(true)).filter(p => p.role === 'studio-control');
    for (const target of targets) await platform.stop(target);
    console.log('统一管理网页已停止。桥接与导出工具保留当前状态。'); return;
  }
  if (action === 'stop-processing') { await stopProcessing(); console.log('聊天处理窗口已关闭。'); return; }
  if (!['start', 'stop', 'open', 'status'].includes(action)) throw new Error('Unknown control action.');
  if (['start', 'stop'].includes(action) && (requested.length !== 1 || ![...SERVICE_IDS, ...CHAT_TOOL_IDS, 'all', 'qq'].includes(requested[0]))) throw new Error('Unknown service selection.');
  const openIds = ['qq-exporter-open', 'qq-viewer-open', 'wechat-prompt', 'qq-process', 'exports', 'persona', 'qq-exports', 'qq-analysis'];
  if (action === 'open' && !openIds.includes(requested[0])) throw new Error('Unknown local tool.');
  await ensureControl();
  const home = await fetch(base), cookie = home.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('管理会话未建立。');
  const api = async (route, body) => {
    const response = await fetch(base + route, { method: body ? 'POST' : 'GET',
      headers: { cookie, 'content-type': 'application/json', 'x-control-request': '1' },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(25000) });
    const value = await response.json(); if (!response.ok) throw new Error(value.error || '管理操作未完成。'); return value;
  };
  if (action === 'status') { const value = await api('/api/status'); console.log(JSON.stringify({ services: value.services.map(({ id, state, detail }) => ({ id, state, detail })), tools: value.tools }, null, 2)); return; }
  if (action === 'open') { await api('/api/tools', { id: requested[0] }); console.log('已打开所选本机工具。'); return; }
  const ids = requested[0] === 'all' ? SERVICE_IDS : requested[0] === 'qq' ? ['qq-main', 'qq-small'] : requested;
  const auxiliary = CHAT_TOOL_IDS.includes(ids[0]);
  const job = await api(auxiliary ? '/api/chat-tools' : '/api/services', { action, ids });
  let current = job;
  const deadline = Date.now() + 180000;
  while (current.state === 'running') {
    if (Date.now() > deadline) throw new Error('任务仍在处理，请打开管理网页查看进度。');
    await delay(900); current = (await api('/api/status')).jobs.find(item => item.id === job.id) || current;
  }
  for (const result of current.results) console.log(`${result.ok ? 'OK' : 'FAILED'} ${result.id}: ${result.error || result.detail || '完成'}`);
  if (current.state !== 'done') throw new Error(current.detail);
  if (action === 'start' && ['qq-viewer', 'qq-exporter'].includes(ids[0])) await api('/api/tools', { id: ids[0] + '-open' });
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
