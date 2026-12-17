import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { startServer } from '../server/index.mjs';
import { Integrations, createLayout } from '../server/integrations.mjs';

test('the control shell serves its local images, modules and styles without exposing private paths', async t => {
  const app = await startServer({ port: 0, demo: true });
  t.after(() => app.close());
  const home = await fetch(app.url);
  const html = await home.text();
  const sprite = await (await fetch(app.url + '/icons.svg')).text();
  for (const [, name] of html.matchAll(/data-icon="(\w+)"/g)) assert.ok(sprite.includes(`id="${name}"`));
  for (const [file, type] of [['bridge.webp','image/webp'], ['icons.svg','image/svg+xml'], ['style.css','text/css'], ['insights.css','text/css'], ['app.js','text/javascript'], ['exports-ui.js','text/javascript']]) {
    const res = await fetch(app.url + '/' + file);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type').split(';')[0], type);
    assert.ok((await res.arrayBuffer()).byteLength > 0);
  }
  assert.equal((await fetch(app.url + '/server/index.mjs')).status, 404);
});

test('a conflicting OneBot listener is reported before a QQ start, using the account config rather than stale URLs', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-ports-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const layout = createLayout(path.join(root,'app'), { studioRoot:root, qqRoot:root, wechatRoot:root });
  const occupied = new Set([3300]);
  const platform = { occupied, inspect: async () => [] };
  const manager = new Integrations(layout, {platform, fetcher:async () => { throw new Error('offline'); }});
  await fs.mkdir(layout.bridgeRoot, {recursive:true});
  await fs.mkdir(path.join(layout.snowRoot,'config'), {recursive:true});
  await fs.writeFile(await manager.file('qq-main'), JSON.stringify({consolePort:3100, snowluma:{expectedSelfQQ:'10001', httpUrl:'http://127.0.0.1:3000'}}));
  const file = await manager.file('snowluma-account-main');
  await fs.writeFile(file, JSON.stringify({networks:{httpServers:[{port:3300}],wsServers:[{port:3301}]}}));
  const snapshot = async () => (await manager.snapshot(true)).services.find(s => s.id === 'qq-main');
  const blocked = await snapshot();
  assert.equal(blocked.state, 'needs-config');
  assert.equal(blocked.canStart, false);
  assert.match(blocked.detail, /HTTP.*3300/);
  await assert.rejects(manager.start('qq-main'), /3300/);
  occupied.clear(); occupied.add(3301);
  assert.match((await snapshot()).detail, /WebSocket.*3301/);
  occupied.clear();
  assert.equal((await snapshot()).canStart, true);
  assert.equal((await snapshot()).state, 'stopped');
});
