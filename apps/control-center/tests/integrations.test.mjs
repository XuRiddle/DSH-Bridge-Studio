import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createLayout, Integrations } from '../server/integrations.mjs';

test('existing known processes are reused rather than starting duplicates', async () => {
  let starts = 0;
  const platform = { inspect: async () => [{ role: 'snowluma', pid: 40, created: 10 }], start: () => starts++ };
  const manager = new Integrations(createLayout(path.resolve('test-app')), { platform });
  const result = await manager.start('snowluma');
  assert.equal(result.reused, true); assert.equal(starts, 0);
  await assert.rejects(manager.start('unknown'), /未知服务/);
});
test('one-click start and stop honor dependency order and keep the shared DSH application', async () => {
  const manager = new Integrations(createLayout(path.resolve('test-app')), { platform: {} });
  const calls = [];
  manager.start = async id => { calls.push('start:' + id); return {}; };
  manager.stop = async id => { calls.push('stop:' + id); return {}; };
  const start = manager.operate('start', ['wechat-personal', 'qq-small', 'dsh', 'qq-main', 'snowluma']);
  while (start.state === 'running') await new Promise(resolve => setTimeout(resolve, 2));
  assert.deepEqual(calls, ['start:dsh', 'start:snowluma', 'start:qq-main', 'start:qq-small', 'start:wechat-personal']);
  calls.length = 0;
  const stop = manager.operate('stop', ['dsh', 'snowluma', 'qq-main', 'qq-small', 'wechat-personal']);
  while (stop.state === 'running') await new Promise(resolve => setTimeout(resolve, 2));
  assert.deepEqual(calls, ['stop:wechat-personal', 'stop:qq-small', 'stop:qq-main', 'stop:snowluma']);
});
test('PID lock must still match a known bridge and precede lock creation', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-process-test-'));
  try {
    const layout = createLayout(path.join(root, 'app'), { qqRoot: root, wechatRoot: path.join(root, 'wechat') });
    const directory = path.join(layout.bridgeRoot, 'state-main'); await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(layout.bridgeRoot, 'config.json'), JSON.stringify({ stateDir: 'state-main' }));
    await fs.writeFile(path.join(directory, 'bridge.lock'), '120');
    const manager = new Integrations(layout, { platform: {} });
    assert.equal((await manager.processFor('qq-main', [{ pid: 120, role: 'unrelated', created: 1 }])).length, 0);
    assert.equal((await manager.processFor('qq-main', [{ pid: 120, role: 'qq-bridge', created: Date.now() / 1000 + 100 }])).length, 0);
    assert.equal((await manager.processFor('qq-main', [{ pid: 120, role: 'qq-bridge', created: Date.now() / 1000 - 10 }])).length, 1);
    await assert.rejects(manager.stop('dsh'), /桌面应用/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test('personal chat cannot start when the peer is the own account or the restriction adapter is absent', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-wechat-test-'));
  try {
    const layout = createLayout(path.join(root, 'app'), { qqRoot: root, wechatRoot: path.join(root, 'wechat') });
    const config = path.join(layout.personalRoot, 'config'); await fs.mkdir(config, { recursive: true });
    const file = path.join(config, 'settings.yaml');
    await fs.writeFile(file, 'wechat:\n  self_nick: Myself\n  bot_account: my_account\n  master_chat: my_account\n  group_chats: []\n');
    const manager = new Integrations(layout, { platform: {} });
    assert.equal((await manager.wechatReadiness()).ready, false);
    await fs.writeFile(file, 'wechat:\n  self_nick: Myself\n  bot_account: my_account\n  master_chat: Friend\n  group_chats: []\n');
    assert.equal((await manager.wechatReadiness()).ready, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
