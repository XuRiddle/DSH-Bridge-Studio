import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { ChatTools, requireFreePort, TOOL_PORTS } from '../server/chat-tools.mjs';
import { createLayout, Integrations } from '../server/integrations.mjs';

test('occupied ports are refused while the existing owner keeps listening', async () => {
  const owner = net.createServer();
  await new Promise(resolve => owner.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(requireFreePort(owner.address().port), /占用/);
    assert.equal(owner.listening, true);
  } finally { await new Promise(resolve => owner.close(resolve)); }
});
test('QQ viewer children and the full extractor remain distinct', () => {
  const tools = new ChatTools({}, {});
  const processes = [
    { pid: 10, role: 'qq-viewer', ports: [] },
    { pid: 11, ppid: 10, role: 'qce-server', ports: [TOOL_PORTS.viewer] },
    { pid: 12, ppid: 50, role: 'qce-server', ports: [TOOL_PORTS.exporter] },
    { pid: 50, role: 'qq-client', ports: [6099] },
  ];
  assert.deepEqual(tools.targets('qq-viewer', processes).map(p => p.pid), [10, 11]);
  assert.deepEqual(tools.targets('qq-exporter', processes).map(p => p.pid), [12]);
});
test('a busy or stale WeChat export window is never forcibly stopped', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-export-test-'));
  try {
    const control = path.join(root, 'data/export-control'); await fs.mkdir(control, { recursive: true });
    let forced = 0;
    const tools = new ChatTools({ wechatRoot: root }, { inspect: async () => [{ pid: 19, role: 'wechat-export' }], stop: () => forced++ });
    await fs.writeFile(path.join(control, 'status.json'), JSON.stringify({ pid: 19, busy: true, updatedAt: Date.now() }));
    await assert.rejects(tools.operate('stop', 'wechat-export'), /正在进行/);
    await fs.writeFile(path.join(control, 'status.json'), JSON.stringify({ pid: 19, busy: false, updatedAt: 0 }));
    await assert.rejects(tools.operate('stop', 'wechat-export'), /未确认/);
    assert.equal(forced, 0);
    await assert.rejects(fs.access(path.join(control, 'stop.json')));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test('chat-tool operations reject arbitrary executables and report individual errors', async () => {
  const manager = new Integrations(createLayout(path.resolve('test-app')), { platform: {} });
  assert.throws(() => manager.operateTools('start', ['cmd.exe']), /无效/);
  manager.chatTools.operate = async (action, id) => { if (id === 'qq-exporter') throw new Error('QQ is already open'); return { detail: 'ready' }; };
  const job = manager.operateTools('start', ['qq-exporter', 'qq-viewer']);
  while (job.state === 'running') await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(job.state, 'partial');
  assert.deepEqual(job.results.map(p => p.ok), [false, true]);
});
test('a malformed native security file cannot echo its credential into the API error', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-private-json-'));
  try {
    await fs.mkdir(path.join(root, 'local-config'));
    await fs.writeFile(path.join(root, 'local-config/security.json'), '{"accessToken":"synthetic-private-canary", broken');
    const tools = new ChatTools({ qceRoot: root }, { inspect: async () => [{ pid: 1, ppid: 9, role: 'qce-server', ports: [TOOL_PORTS.viewer] }] });
    await assert.rejects(tools.open('qq-viewer'), error => !error.message.includes('synthetic-private-canary') && /格式/.test(error.message));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
