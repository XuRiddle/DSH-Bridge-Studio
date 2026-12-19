import assert from 'node:assert/strict';
import test from 'node:test';
import { botLabel, botOperations, readAttempt } from '../public/weixin-ui.js';
import { validAliasPayload } from '../../../plugins/dsh-im/plugin-src/host/channels/shared/bot-alias-rpc.mjs';
import { validAgentPresetPayload } from '../../../plugins/dsh-im/plugin-src/host/channels/shared/agent-preset-rpc.mjs';
import { validModelPayload } from '../../../plugins/dsh-im/plugin-src/host/channels/shared/model-setting-rpc.mjs';
import { validMessageModePayload } from '../../../plugins/dsh-im/src/channels/shared/message-mode.mjs';
import { startServer } from '../server/index.mjs';

test('management page reads dsh-im provisioning status and supports the older demo contract', () => {
  const sample = { attemptId: 'fixture', pollIntervalMs: 1000, qrCodeDataUrl: 'data:image/png;base64,YQ==' };
  for (const status of ['starting', 'pending', 'scanned', 'needs_verification', 'connecting', 'connected', 'expired', 'failed', 'cancelled']) {
    const current = readAttempt({ ...sample, status });
    assert.equal(current.status, status);
    assert.equal(current.image, sample.qrCodeDataUrl);
    assert.equal(current.wait, 1000);
    assert.deepEqual(readAttempt({ ...sample, state: status }), current);
  }
  assert.equal(readAttempt({ ...sample, demo: true, state: 'pending' }).demo, true);
  assert.throws(() => readAttempt({ ...sample, status: 'unknown' }));
  assert.throws(() => readAttempt({ status: 'pending' }));
  assert.equal(readAttempt({ ...sample, status: 'pending', qrCodeDataUrl: 'https://invalid.example/remote.png' }).image, '');
});

test('bot labels prefer the nested account alias and robot settings match the plugin payload validators', () => {
  assert.equal(botLabel({ bot: { alias: '测试别名', name: '测试名称' } }), '测试别名');
  assert.equal(botLabel({ bot: { name: '测试名称' } }), '测试名称');
  assert.equal(botLabel({ alias: '旧别名' }), '旧别名');
  const values = { alias: '测试', agentPreset: 'standard', provider: 'fake', model: 'fixture', reasoningEffort: 'medium', busyMessageMode: 'queue' };
  const operations = botOperations('fixture', values);
  const validators = { 'bot.alias.set': validAliasPayload, 'bot.preset.set': validAgentPresetPayload,
    'bot.model.set': validModelPayload, 'bot.message-mode.set': validMessageModePayload };
  assert.deepEqual(operations.map(([name]) => name), Object.keys(validators));
  for (const [method, payload] of operations) {
    assert.equal(validators[method](payload), true);
    assert.equal(payload.botId, 'fixture');
    assert.equal(payload.sendTest, undefined);
  }
  assert.throws(() => botOperations('fixture', { reasoningEffort: 'medium' }));
  assert.throws(() => botOperations('fixture', { provider: 'missing-model' }));
});

test('the offline control center serves the Weixin module and its simulated scan has a recognized phase', async t => {
  const app = await startServer({ port: 0, demo: true });
  t.after(() => app.close());
  const script = await fetch(app.url + '/weixin-ui.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /^text\/javascript/);
  const attempt = readAttempt(await app.manager.weixin('provision.begin', { locale: 'zh-CN' }));
  assert.equal(attempt.demo, true);
  assert.equal(attempt.status, 'pending');
  assert.equal(attempt.image, '');
});
