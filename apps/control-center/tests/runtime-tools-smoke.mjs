// Explicit local smoke test; not part of npm test. Does not start personal bridges.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLayout, Integrations } from '../server/integrations.mjs';
const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manager = new Integrations(createLayout(app));
const initial = await manager.platform.inspect(true);
assert.equal(manager.chatTools.targets('qq-viewer', initial).length, 0, 'Run only when the viewer is not already in use.');
assert.equal(manager.chatTools.targets('wechat-export', initial).length, 0, 'Run only when the exporter is not in use.');
try {
  await manager.chatTools.operate('start', 'qq-viewer');
  const response = await fetch('http://127.0.0.1:40653/qce/');
  assert.equal(response.ok, true);
  assert.match(await response.text(), /<html/i);
  console.log('QQ Viewer: native HTTP startup verified.');
} finally { await manager.chatTools.operate('stop', 'qq-viewer'); }
assert.equal(manager.chatTools.targets('qq-viewer', await manager.platform.inspect(true)).length, 0);
console.log('QQ Viewer: native server and wrapper stopped.');
try {
  await manager.chatTools.operate('start', 'wechat-export');
  await new Promise(resolve => setTimeout(resolve, 1800));
} finally { await manager.chatTools.operate('stop', 'wechat-export'); }
assert.equal(manager.chatTools.targets('wechat-export', await manager.platform.inspect(true)).length, 0);
console.log('WeChat GUI: startup and cooperative idle close verified.');
if (initial.some(p => p.role === 'qq-client') && !initial.some(p => p.qceHost)) {
  await assert.rejects(manager.chatTools.operate('start', 'qq-exporter'), /QQ 当前已打开/);
  const remaining = await manager.platform.inspect(true);
  assert.ok(initial.filter(p => p.role === 'qq-client').every(p => remaining.some(q => q.pid === p.pid && q.created === p.created)));
  console.log('QQ real-time preflight: running QQ preserved.');
}
