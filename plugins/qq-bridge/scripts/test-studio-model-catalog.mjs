import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { NodeApiClient } from '../src/dsh-client.js';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const catalog = { groups: [{ id: 'fixture-provider', models: [{
  id: 'fixture-model', reasoning: { defaultEffort: 'high', efforts: [{ id: 'high', name: '合成档位' }] }
}] }] };

// Exercise the real client and its parent SDK postJson. The transport boundary
// is replaced before use, so the fixture cannot read credentials or call DSH.
async function lookup(...results) {
  const h = await bridgeHarness({ config: { dsh: {
    authToken: 'fixture-only', provider: 'fixture-provider', model: 'fixture-model',
  } } });
  const requests = [];
  const client = new NodeApiClient('http://127.0.0.1:9', 3000, {});
  client.doFetch = async (input, init) => {
    const request = JSON.parse(init.body);
    requests.push({ path: input.pathname, method: request.method, payload: request.payload });
    const result = results[requests.length - 1];
    if (typeof result === 'number') return new Response('', { status: result });
    if (result instanceof Error) throw result;
    if (result === 'malformed') return Response.json({ type: 'unrelated' });
    return Response.json({ type: 'server-response', rpcId: request.rpcId, result });
  };
  h.api.callUnary = client.callUnary.bind(client);
  const server = h.startConsoleServer();
  try {
    if (!server.listening) await once(server, 'listening');
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/dsh/model`, {
      headers: { 'x-console-token': 'fixture-console-token' }, signal: AbortSignal.timeout(5000)
    });
    assert.equal(response.status, 200);
    for (const { path, method, payload } of requests) {
      assert.equal(path, '/api/' + method);
      assert.deepEqual(payload, { args: {} });
    }
    return { calls: requests.map(row => row.method), body: await response.json() };
  } finally {
    await new Promise(resolve => server.close(resolve));
    await h.close();
  }
}

const success = { ok: true, value: catalog };
const failure = (code, message, details={}) => ({ ok: false, error: { code, message, details } });

test('the QQ console reads efforts from the DSH 0.3 models/catalog endpoint', async () => {
  const { calls, body } = await lookup(success);
  assert.deepEqual(calls, ['models/catalog']);
  assert.equal(body.catalogSource, 'dsh');
  assert.deepEqual(body.options, ['high']);
  assert.equal(body.labels.high.name, '合成档位');
  assert.equal(body.providerDefault, 'high');
});

test('missing model catalog endpoints fall back across two generations of DSH', async () => {
  for (const unavailable of [
    404,
    failure('gateway/not-found', 'unknown endpoint'),
    failure('gateway/invocation-unavailable', 'no active Remote method exports this endpoint', { endpoint: 'models/catalog' }),
  ]) {
    const { calls, body } = await lookup(unavailable, success);
    assert.deepEqual(calls, ['models/catalog', 'session/modelCatalog']);
    assert.equal(body.catalogSource, 'dsh');
  }
  const { calls, body } = await lookup(404, failure('gateway/method-not-found', 'missing method'), success);
  assert.deepEqual(calls, ['models/catalog', 'session/modelCatalog', 'session/models']);
  assert.equal(body.catalogSource, 'dsh');
});

test('authentication, timeout, service, provider and protocol errors do not trigger legacy RPCs', async () => {
  for (const issue of [
    401, 403, 500, 'malformed', new Error('timeout'),
    failure('gateway/invocation-unavailable', 'only owner Peers may call this'),
    failure('gateway/not-found', 'provider not found'),
    failure('gateway/internal', 'unsupported model returned HTTP 404'),
    failure('gateway/method-unavailable', 'missing method', { endpoint: 'other/method' }),
  ]) {
    const { calls, body } = await lookup(issue, success);
    assert.deepEqual(calls, ['models/catalog']);
    assert.equal(body.catalogSource, 'fallback');
  }
});
