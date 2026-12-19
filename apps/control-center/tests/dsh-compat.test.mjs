import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MASK } from '../server/config-store.mjs';
import { DemoIntegrations } from '../server/demo.mjs';
import { startServer } from '../server/index.mjs';
import { Integrations, createLayout } from '../server/integrations.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const bundle = 'synthetic IM bundle';
const healthy = { managed: true, bundle: digest(bundle) };
const success = (request, value) => ({
  type: 'server-response', rpcId: request.rpcId, result: { ok: true, value },
});

async function fixture(t, { discover = false } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-dsh-compat-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const layout = createLayout(path.join(root, 'apps/control-center'), {
    studioRoot: root, qqRoot: root, wechatRoot: root, dshRoot: root,
  });
  const manager = new Integrations(layout, { platform: { inspect: async () => [] } });
  const file = path.join(root, 'projects/dsh-im/lib/index.js');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, bundle);
  const calls = [];
  const dsh = {
    url: 'http://127.0.0.1:3080',
    guard: healthy,
    api: {
      doFetch: async (url, options) => {
        assert.equal(url, dsh.url + '/api/dsh-im/weixin');
        assert.equal(options.method, 'POST');
        assert.equal(options.headers['content-type'], 'application/json');
        assert.ok(options.signal instanceof AbortSignal);
        const request = JSON.parse(options.body);
        assert.equal(request.type, 'client-request');
        assert.equal(request.method, 'dsh-im/weixin');
        assert.match(request.rpcId, /^[a-f0-9-]{36}$/);
        assert.ok(!calls.some(call => call.rpcId === request.rpcId));
        calls.push(request);
        return dsh.respond(request);
      },
    },
    respond: request => Response.json(success(request,
      request.payload.method === 'studio.guard' ? dsh.guard : { bots: [] })),
  };
  if (!discover) manager.findDsh = async () => dsh;
  return { manager, dsh, file, calls };
}

test('DSH discovery switches to the new desktop port before the cached endpoint expires', async t => {
  const { manager } = await fixture(t, { discover: true });
  const probes = [];
  manager.qqConfig = async () => ({ dsh: { baseUrl: 'http://127.0.0.1:3080' } });
  manager.dshModule = {
    NodeApiClient: class {
      constructor(url) {
        probes.push(url);
        this.settings = { describe: async () => ({ namespaces: [] }) };
      }
    },
    unwrap: value => value,
  };
  const lookup = port => manager.findDsh([{ role: 'dsh', ports: [port] }]);
  const first = await lookup(3120);
  assert.equal(await lookup(3120), first);
  const restarted = await lookup(3121);
  assert.equal(restarted.url, 'http://127.0.0.1:3121');
  assert.deepEqual(probes, ['http://127.0.0.1:3120', 'http://127.0.0.1:3121']);
});

test('Weixin RPC accepts only a matching response envelope and a positive boolean result', async t => {
  const { manager, dsh, calls } = await fixture(t);
  const request = () => manager.weixinRpc(dsh, 'connection.status');
  assert.deepEqual(await request(), { bots: [] });
  assert.deepEqual(calls[0].payload, { method: 'connection.status', payload: {} });
  for (const patch of [{ type: 'client-request' }, { rpcId: calls[0].rpcId }, { rpcId: null }]) {
    dsh.respond = current => Response.json({ ...success(current, { bots: [] }), ...patch });
    await assert.rejects(request(), /响应不匹配/);
  }
  dsh.respond = () => new Response('not JSON');
  await assert.rejects(request(), /响应不匹配/);
  dsh.respond = current => Response.json({ ...success(current, {}), result: { ok: 'false', value: healthy } });
  await assert.rejects(request(), /拒绝操作/);
  dsh.respond = current => Response.json({
    ...success(current, {}), result: { ok: false, error: { code: 'weixin-startup-failed', message: 'internal fixture' } },
  });
  await assert.rejects(request(), error => /初始化失败/.test(error.message) && !error.message.includes('internal fixture'));
  dsh.respond = () => new Response(null, { status: 404 });
  await assert.rejects(request(), /未加载 dsh-im/);
});

test('Weixin status stays readable but unverified plugins never receive state-changing requests or test messages', async t => {
  const { manager, dsh, calls, file } = await fixture(t);
  dsh.guard = { ...healthy, managed: false };
  const normalResponse = dsh.respond;
  dsh.respond = request => request.payload.method === 'connection.status'
    ? Response.json(success(request, { bots: [], token: 'synthetic' })) : normalResponse(request);
  assert.deepEqual(await manager.weixin('connection.status'), { bots: [], token: MASK });
  assert.deepEqual(calls.map(call => call.payload.method), ['connection.status']);
  calls.length = 0;
  for (const sendTest of [true, false]) await assert.rejects(manager.weixin('bot.reconnect', { botId: 'a', sendTest }), /不发送测试消息/);
  for (const method of ['bot.delete', 'studio.guard']) await assert.rejects(manager.weixin(method), /不允许/);
  assert.equal(calls.length, 0);
  for (const guard of [null, {}, { ...healthy, managed: 'true' }, { ...healthy, managed: false },
    { managed: true }, { managed: true, bundle: digest('unrelated') }]) {
    dsh.guard = guard;
    await assert.rejects(manager.weixin('provision.begin', { locale: 'zh-CN' }), /接管保护/);
  }
  dsh.respond = request => Response.json({ ...success(request, healthy), rpcId: 'stale' });
  await assert.rejects(manager.weixin('bot.alias.set', { botId: 'a', alias: 'fixture' }), /接管保护/);
  dsh.respond = normalResponse;
  dsh.guard = healthy;
  await fs.unlink(file);
  await assert.rejects(manager.weixin('bot.reconnect', { botId: 'a' }), /接管保护/);
  assert.ok(calls.length > 0);
  assert.ok(calls.every(call => call.payload.method === 'studio.guard'));
});

test('a hot reload rechecks both the managed local digest and the already running host before each write', async t => {
  const { manager, dsh, file, calls } = await fixture(t);
  const change = () => manager.weixin('bot.alias.set', { botId: 'fixture', alias: '测试' });
  assert.equal(await manager.weixinNeedsReload(dsh), false);
  await change();
  assert.deepEqual(calls.at(-1).payload, { method: 'bot.alias.set', payload: { botId: 'fixture', alias: '测试' } });
  const next = 'a newer synthetic IM bundle';
  await fs.writeFile(file, next);
  assert.equal(await manager.weixinNeedsReload(dsh), true);
  await assert.rejects(change(), /接管保护/);
  // The process did not restart. The next guard is returned by the reloaded host.
  dsh.guard = { managed: true, bundle: digest(next) };
  await change();
  dsh.guard = healthy;
  await assert.rejects(change(), /接管保护/);
  assert.equal(calls.filter(call => call.payload.method === 'bot.alias.set').length, 2);
  assert.equal(calls.at(-1).payload.method, 'studio.guard');
});

test('WeChat session management preserves a raw @chatroom ID and rejects ambiguous path segments before dispatch', async t => {
  const mock = new DemoIntegrations();
  const calls = [];
  mock.wechatCall = async (...args) => { calls.push(args); return { ok: true }; };
  const app = await startServer({ port: 0, demo: true, integrations: mock });
  t.after(() => app.close());
  const cookie = (await fetch(app.url)).headers.get('set-cookie').split(';')[0];
  const post = (id, action = 'listen') => fetch(app.url + '/api/wechat/session', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-control-request': '1' },
    body: JSON.stringify({ id, action, payload: { enabled: false } }),
  });
  for (const id of ['fixture@chatroom', 'fixture-name.abc']) assert.equal((await post(id)).status, 200);
  for (const id of ['', '.', '..', 'a/b', 'a\\b', 'a%40chatroom', 'a?x', 'a#b', ['a'], 'a'.repeat(161)]) {
    assert.equal((await post(id)).status, 400);
  }
  assert.equal((await post('fixture', 'other')).status, 400);
  assert.deepEqual(calls, [
    ['/api/sessions/fixture@chatroom/listen', 'POST', { enabled: false }],
    ['/api/sessions/fixture-name.abc/listen', 'POST', { enabled: false }],
  ]);
});
