import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../server/index.mjs';

test('local HTTP boundary rejects unauthenticated writes and cross-origin or arbitrary process requests', async () => {
  const app = await startServer({ port: 0, demo: true });
  try {
    const noCookie = await fetch(app.url + '/api/status'); assert.equal(noCookie.status, 401);
    const home = await fetch(app.url); assert.equal(home.status, 200);
    const cookie = home.headers.get('set-cookie').split(';')[0];
    assert.match(home.headers.get('set-cookie'), /HttpOnly.*SameSite=Strict/);
    const get = await fetch(app.url + '/api/status', { headers: { cookie } });
    assert.equal(get.status, 200); assert.equal((await get.json()).demo, true);
    const foreign = await fetch(app.url + '/api/services', { method: 'POST', headers: { cookie, origin: 'https://untrusted.example', 'content-type': 'application/json', 'x-control-request': '1' }, body: JSON.stringify({ action: 'start', ids: ['snowluma'] }) });
    assert.equal(foreign.status, 403);
    const noMarker = await fetch(app.url + '/api/services', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' }); assert.equal(noMarker.status, 403);
    const arbitrary = await fetch(app.url + '/api/services', { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-control-request': '1' }, body: JSON.stringify({ action: 'start', ids: ['arbitrary.exe'] }) }); assert.equal(arbitrary.status, 400);
    const valid = await fetch(app.url + '/api/services', { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-control-request': '1' }, body: JSON.stringify({ action: 'start', ids: ['wechat-personal'] }) }); assert.equal(valid.status, 202);
    const config = await fetch(app.url + '/api/config/qq-main', { headers: { cookie } });
    assert.equal(config.status, 200); assert.ok(!(await config.text()).includes('demo-token-not-a-real-secret'));
    assert.equal((await fetch(app.url + '/api/config/not-a-config', { headers: { cookie } })).status, 400);
  } finally { await app.close(); }
});
