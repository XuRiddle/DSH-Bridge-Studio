import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createLayout, Integrations, SERVICE_IDS } from './integrations.mjs';
import { DemoIntegrations } from './demo.mjs';
import { redact } from './config-store.mjs';
import { InsightManager } from './chat-insights.mjs';
import { Sharing, routeSharing } from './sharing.mjs';
import { routeInsights } from './insights-routes.mjs';
import { busySchedule } from '../../../packages/chat-insights/busy-overrides.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const headers = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" };
const sameToken = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
async function readBody(request,limit=1024*1024) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw Object.assign(new Error('请求必须使用 JSON。'), { status: 415 });
  let size = 0, chunks = [];
  for await (const chunk of request) { size += chunk.length; if (size > limit) throw Object.assign(new Error('请求内容过大。'), { status: 413 }); chunks.push(chunk); }
  try { const result = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error(); return result; }
  catch { throw Object.assign(new Error('JSON 格式不正确。'), { status: 400 }); }
}
export async function startServer({ port = 3190, demo = false, integrations, layout = createLayout(APP_ROOT), host = '127.0.0.1' } = {}) {
  if (host !== '127.0.0.1') throw new Error('控制台只监听本机回环地址。');
  const manager = integrations ?? (demo ? new DemoIntegrations() : new Integrations(layout));
  const insights = new InsightManager(layout, manager, { demo });
  await insights.ready;
  insights.sharing=new Sharing(insights,manager);
  const token = crypto.randomBytes(32).toString('hex');
  const server = http.createServer(async (request, response) => {
    const boundPort = server.address().port, cookieName = `dsh_control_${boundPort}`;
    const hostHeader = String(request.headers.host || '').toLowerCase();
    const validHosts = [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`];
    const send = (status, value) => { response.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value)); };
    try {
      if (!validHosts.includes(hostHeader)) return send(403, { error: 'Host 不被允许。' });
      const url = new URL(request.url, `http://${hostHeader}`);
      if (url.pathname === '/health' && request.method === 'GET') return send(200, { app: 'dsh-bridge-control-center', version: '1.0.0', demo });
      if (url.pathname === '/favicon.ico') { response.writeHead(204, headers); response.end(); return; }
      if (['/', '/app.js', '/weixin-ui.js', '/exports-ui.js', '/insights-ui.js', '/insights-visuals.js', '/insights-upload.js', '/style.css', '/insights.css', '/persona.css', '/persona-ui.js', '/persona-busy.js', '/busy-schedule.js', '/sharing-ui.js', '/sharing.css', '/learning-ui.js', '/learning.css', '/icons.svg', '/bridge.webp'].includes(url.pathname) && request.method === 'GET') {
        const file = path.join(layout.appRoot, 'public', url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
        const content = await fs.readFile(file);
        response.writeHead(200, { ...headers, 'content-type': url.pathname.endsWith('.svg') ? 'image/svg+xml' : url.pathname.endsWith('.webp') ? 'image/webp' : url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : url.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8',
          ...(url.pathname === '/' ? { 'set-cookie': `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/` } : {}) }); response.end(content); return;
      }
      if (!url.pathname.startsWith('/api/')) return send(404, { error: '页面不存在。' });
      const cookie = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1) || '';
      if (!sameToken(cookie, token)) return send(401, { error: '请重新打开控制台首页后操作。' });
      const origin = request.headers.origin;
      if (origin && origin !== `http://${hostHeader}`) return send(403, { error: '只接受本机控制台的同源请求。' });
      if (!['GET', 'PUT', 'POST'].includes(request.method)) return send(405, { error: '方法不被允许。' });
      if (request.method !== 'GET' && request.headers['x-control-request'] !== '1') return send(403, { error: '缺少控制台请求标记。' });
      const uploadMatch=/^\/api\/insights\/uploads\/([a-f0-9-]{36})\/file$/.exec(url.pathname);
      if(uploadMatch&&request.method==='POST'){await insights.ready;return send(200,await insights.uploads.receive(uploadMatch[1],url.searchParams.get('path'),request));}
      const body = request.method === 'GET' ? null : await readBody(request,/^\/api\/insights\/persona\/[a-f0-9]{32}\/share$/.test(url.pathname)?6*1024*1024:undefined);
      if (await routeSharing({request,response,send,headers,url,body,insights})) return;
      if (await routeInsights({ request, response, url, body, insights, send, headers })) return;
      let match;
      if (request.method === 'GET' && url.pathname === '/api/status') return send(200, await manager.snapshot(url.searchParams.get('refresh') === '1'));
      if (url.pathname === '/api/reply-control/busy/schedule' && ['GET','PUT'].includes(request.method))
        return send(200, busySchedule(insights.store, null, manager.replyControl.busy.read(), request.method==='PUT'?body:undefined));
      if (url.pathname === '/api/reply-control/busy') {
        if (request.method === 'GET') return send(200, manager.replyControl.busy.read());
        if (request.method === 'PUT') return send(200, manager.replyControl.busy.save(body));
      }
      if (url.pathname === '/api/reply-control') {
        if (request.method === 'GET') return send(200, await manager.replyControl.snapshot());
        if (request.method === 'PUT') return send(200, await manager.replyControl.set(body.enabled, body.epoch));
      }
      if (request.method === 'GET' && url.pathname === '/api/exports/qq/contacts') return send(200, await manager.exports.qqList());
      if (request.method === 'GET' && url.pathname === '/api/exports/wechat/accounts') return send(200, await manager.exports.accounts());
      if (request.method === 'POST' && url.pathname === '/api/exports/wechat/contacts') return send(200, await manager.exports.wechatList(body));
      if (url.pathname === '/api/exports/jobs') {
        if (request.method === 'GET') return send(200, await manager.exports.list());
        if (request.method === 'POST') return send(202, await manager.exports.create(body));
      }
      if ((match = /^\/api\/exports\/jobs\/([a-f0-9-]{36})\/(cancel|open)$/.exec(url.pathname)) && request.method === 'POST') return send(200, await manager.exports[match[2]](match[1]));
      if (request.method === 'POST' && url.pathname === '/api/services') {
        if (!['start', 'stop', 'restart'].includes(body.action) || !Array.isArray(body.ids) || !body.ids.length || body.ids.length > 10 || body.ids.some(id => !SERVICE_IDS.includes(id))) throw new Error('启停请求无效。');
        return send(202, manager.operate(body.action, [...new Set(body.ids)]));
      }
      if (request.method === 'POST' && url.pathname === '/api/prepare-qq-export') return send(202, manager.prepareQqExport());
      if (request.method === 'POST' && url.pathname === '/api/chat-tools') return send(202, manager.operateTools(body.action, body.ids));
      if ((match = /^\/api\/config\/([a-z-]+)$/.exec(url.pathname))) {
        if (request.method === 'GET') return send(200, await manager.config(match[1]));
        if (request.method === 'PUT') return send(200, await manager.saveConfig(match[1], body));
      }
      if ((match = /^\/api\/qq\/(qq-main|qq-small)\/roles$/.exec(url.pathname))) {
        if (request.method === 'GET') { const value = await manager.roleState(match[1]); return send(200, { current: value.current, roles: value.roles }); }
        if (request.method === 'POST') return send(200, await manager.setRole(match[1], body));
      }
      if (url.pathname === '/api/role-document') {
        if (request.method === 'GET') return send(200, await manager.roleDocument(url.searchParams.get('name')));
        if (request.method === 'PUT') return send(200, await manager.saveRoleDocument(body.name, body));
      }
      if (request.method === 'POST' && url.pathname === '/api/snowluma/login') return send(200, await manager.snowLogin(body));
      if (request.method === 'GET' && url.pathname === '/api/snowluma/processes') return send(200, redact(await manager.snowCall('/api/processes')));
      if (request.method === 'POST' && url.pathname === '/api/snowluma/hook') {
        if (!Number.isInteger(body.pid) || body.pid < 1 || !['load', 'unload', 'refresh'].includes(body.action)) throw new Error('QQ 接入操作无效。');
        if (body.action !== 'unload' && !demo && (await manager.platform.inspect(true)).some(p => p.qceHost || p.role === 'qce-launcher' || p.role === 'qce-server' && p.ports.includes(40652))) throw new Error('请先退出 QQ 导出框架启动的 QQ，再加载 SnowLuma 接入。');
        return send(200, redact(await manager.snowCall(`/api/processes/${body.pid}/${body.action}`, 'POST', {})));
      }
      if (request.method === 'POST' && url.pathname === '/api/weixin') return send(200, await manager.weixin(body.method, body.payload || {}));
      if (request.method === 'GET' && url.pathname === '/api/wechat/sessions') return send(200, await manager.wechatCall('/api/sessions'));
      if (request.method === 'POST' && url.pathname === '/api/wechat/session') {
        if (typeof body.id !== 'string' || !/^[A-Za-z0-9_@.-]{1,160}$/.test(body.id) || ['.','..'].includes(body.id)
          || !['listen', 'active-speak', 'mode', 'mask'].includes(body.action)) throw new Error('微信会话操作无效。');
        // The desktop bridge matches the raw URL path, including @chatroom.
        return send(200, await manager.wechatCall(`/api/sessions/${body.id}/${body.action}`, 'POST', body.payload || {}));
      }
      if (request.method === 'GET' && url.pathname === '/api/logs') return send(200, { text: await manager.logs(url.searchParams.get('id') || 'control') });
      if (request.method === 'POST' && url.pathname === '/api/tools') return send(200, await manager.openTool(body.id));
      return send(404, { error: '接口不存在。' });
    } catch (error) {
      const status = error.status || (['ENOENT', 'ENOTDIR'].includes(error.code) ? 404 : error.code === 'EACCES' ? 403 : 400);
      const message = error.code === 'EACCES' ? '当前账号无法访问该配置，请使用本人账号运行控制台。' : error.code === 'ENOENT' ? '所需配置或程序尚不存在。' : error.message || '操作失败。';
      send(status, { error: String(message).slice(0, 800) });
    }
  });
  server.keepAliveTimeout = 3000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  const url = `http://${host}:${server.address().port}`;
  return { server, manager, insights, url, close: async () => { await insights.sharing.close(); await insights.close(); await new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }); } };
}
if (import.meta.main) {
  const port = Number(process.argv.find(value => value.startsWith('--port='))?.split('=')[1] || process.env.DSH_CONTROL_PORT || 3190);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口无效。');
  const running = await startServer({ port, demo: process.argv.includes('--demo') });
  console.log(`Control center: ${running.url}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => running.close().then(() => process.exit(0)));
}
