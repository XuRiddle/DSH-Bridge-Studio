// Feed the real pumpMux loop: metadata after turn/end must not recreate a busy
// collector, while genuine running turns must still defer concurrent wakes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bridgeHarness } from './audit-bridge-harness.mjs';

async function fixture(run) {
  const h = await bridgeHarness({ config: { socialV2: {
    proactive: { enabled: false }, sticker: { enabled: false },
  } } });
  h.setMode('reserved2');
  const key = 'private:123';
  const sid = await h.ensureSession(key);
  const st = h.getSocialV2State(key);
  let pending;
  let reads = 0;
  // The pump blocks on this in-memory peer when idle. An unresolved promise
  // holds no sockets/timers, and h.close() removes all fixture-owned timers.
  h.api.events.mux = () => ({
    [Symbol.asyncIterator]() { return this; },
    next() { reads++; return new Promise(resolve => { pending = resolve; }); },
  });
  void h.pumpMux();
  const push = async event => {
    assert.ok(pending, 'pump must be waiting on the fixture peer');
    const before = reads;
    const resolve = pending;
    pending = null;
    resolve({ done: false, value: { payload: { type: 'session/event', sessionId: sid, event } } });
    const deadline = Date.now() + 2000;
    while (reads === before && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(reads > before, 'pump must finish handling the event without reconnecting');
  };
  const start = turn => push({ type: 'turn/start', data: { turn } });
  const end = turn => push({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } });
  const metadata = () => push({ type: 'model/selection', data: { next: { provider: 'fixture', model: 'fixture' } } });
  try { await run({ h, key, sid, st, push, start, end, metadata }); }
  finally { await h.close(); }
}

test('idle session metadata never creates an active collector or lease', () => fixture(async ({ h, key, metadata }) => {
  await metadata();
  assert.equal(h.collectorStats().collectors, 0);
  assert.equal(h.collectorStats().leases, 0);
  assert.equal(h.conversationBusyReasonV2(key, h.getSocialV2State(key)), null);
}));

test('completed turn followed by model selection changes stays idle', () => fixture(async ({ h, key, sid, start, end, metadata }) => {
  await start(1);
  assert.equal(h.collectorStats().collectors, 1);
  assert.equal(h.hasCollectorLease(sid), true);
  await end(1);
  for (let i = 0; i < 4; i++) await metadata();
  assert.equal(h.collectorStats().collectors, 0);
  assert.equal(h.collectorStats().leases, 0);
  assert.equal(h.collectorStats().since, 0);
  assert.equal(h.conversationBusyReasonV2(key, h.getSocialV2State(key)), null);
}));

test('metadata does not renew a real turn lease; matching turn activity does', () => fixture(async ({ h, sid, start, push, metadata }) => {
  await start(1);
  const original = h.collectorLeaseFor(sid);
  await metadata();
  assert.equal(h.collectorLeaseFor(sid), original, 'unrelated settings activity cannot keep a stale turn alive');
  await push({ type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'fixture' }] } } });
  assert.notEqual(h.collectorLeaseFor(sid), original, 'genuine turn activity still renews the lease');
}));

test('unread messages after a completed turn and metadata are delivered in the next wake snapshot', () => fixture(async ({ h, key, st, start, end, metadata }) => {
  await start(1);
  await end(1);
  await metadata();
  h.appendSocialV2Message(key, 'fixture-person', 'pending user message', 'pending user message', false, false, 'fixture-message', [], '123', []);
  h.pushPendingWakeReason(st, 'private', st.lastUnreadSeq);
  const accepted = await h.sendWakePromptV2(key, 'private');
  assert.equal(accepted, true, 'metadata cannot suppress the next real wake');
  assert.equal(h.calls.prompts.length, 1);
  const prompt = h.calls.prompts[0].content.find(block => block.type === 'text').text;
  assert.match(prompt, /pending user message/);
  assert.equal(st.pendingWakeReasons.length, 0, 'delivery must retain the earlier backlog fix');
  assert.equal(st.unread.length, 1, 'delivery alone must not acknowledge unread');
}));

test('a genuine running turn still defers the next wake instead of creating concurrent work', () => fixture(async ({ h, key, st, start, metadata }) => {
  await start(1);
  await metadata();
  h.appendSocialV2Message(key, 'fixture-person', 'arrived during real work', 'arrived during real work', false, false, 'fixture-message', [], '123', []);
  assert.equal(await h.sendWakePromptV2(key, 'private'), false);
  assert.equal(h.calls.prompts.length, 0);
  assert.equal(st.pendingWakeReasons.length, 1);
  assert.equal(h.conversationBusyReasonV2(key, st).code, 'turnInFlight');
}));
