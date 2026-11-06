// Real HTTP handlers with isolated state and fake QQ/DSH peers. Reading a
// message retires its wake intent, but must never acknowledge the unread data.
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const seqs = messages => Array.from(messages, message => message.seq);

async function fixture(run) {
  const h = await bridgeHarness({ config: { socialV2: {
    wake: { preSleepWaitEnabled: true, preSleepWaitMs: 300000 },
    wait: { minMs: 100, maxMs: 600000, minQuietAfterNewMs: 0 },
    proactive: { enabled: false }, sticker: { enabled: false },
  } } });
  h.setMode('reserved2');
  const key = 'group:456';
  const st = h.getSocialV2State(key);
  const server = h.startConsoleServer();
  if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
  const request = (route, { body, query = '', admin = false, token = st.agentToken } = {}) => new Promise((resolve, reject) => {
    const headers = { 'x-console-token': 'fixture-console-token' };
    if (!admin) headers['x-agent-token'] = token;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port,
      path: `/api/socialV2/${route}?key=${encodeURIComponent(key)}${query}`,
      method: body === undefined ? 'GET' : 'POST', headers,
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(raw) }); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('fixture request timed out')));
    req.end(body === undefined ? undefined : JSON.stringify({ key, ...body }));
  });
  const append = (text, queued = true) => {
    h.appendSocialV2Message(key, 'fixture-person', text, text, false, false,
      `fixture-${st.lastUnreadSeq + 1}`, [], '789', []);
    if (queued) h.pushPendingWakeReason(st, 'atMention', st.lastUnreadSeq);
    return st.lastUnreadSeq;
  };
  try { await run({ h, key, st, request, append }); }
  finally { await new Promise(resolve => server.close(resolve)); await h.close(); }
}

test('unread delivery retires only displayed wake intents without advancing the committed cursor', () => fixture(async ({ st, request, append }) => {
  append('first'); append('second'); append('third');
  const read = await request('unread', { query: '&afterSeq=0&limit=2' });
  assert.equal(read.status, 200);
  assert.equal(read.data.readThroughSeq, 2);
  assert.deepEqual(seqs(st.pendingWakeReasons), [3]);
  assert.equal(st.lastReadThroughSeq, 0);
  assert.deepEqual(seqs(st.unread), [1, 2, 3]);
}));

test('recent delivery can retire a seen tail while preserving an unseen gap and its watermark guard', () => fixture(async ({ st, request, append }) => {
  append('unseen first'); append('unseen second'); append('seen third');
  const tail = await request('recent', { query: '&limit=1' });
  assert.equal(tail.data.readThroughSeq, 0);
  assert.deepEqual(seqs(st.pendingWakeReasons), [1, 2]);
  const invalid = await request('mark-read', { body: { throughSeq: 3 } });
  assert.equal(invalid.status, 400, 'a seen tail cannot authorize skipping earlier unread');
  assert.equal(st.lastReadThroughSeq, 0);
  assert.equal(st.unread.length, 3);
}));

test('backlog response records its own delivery and permits later quiet observation and acknowledgement', () => fixture(async ({ h, st, request, append }) => {
  append('pending reply');
  const first = await request('wait', { body: { timeoutMs: 300000, quietMs: 0 } });
  assert.equal(first.status, 200);
  assert.equal(first.data.backlog, true);
  assert.equal(first.data.waitedMs, 0);
  assert.equal(first.data.readThroughSeq, 1);
  assert.equal(st.pendingWakeReasons.length, 0);
  assert.equal(h.getPendingWakeDrainCount(), 0, 'no retry timer should survive an empty queue');
  assert.equal(st.lastReadThroughSeq, 0);
  assert.equal(st.unread.length, 1);
  assert.equal(st.preSleepWaitSatisfiedAt, 0);
  const blocked = await request('mark-read', { body: { throughSeq: first.data.readThroughSeq } });
  assert.equal(blocked.status, 400, 'delivery must not bypass the production five minute observation');
  assert.equal(blocked.data.preSleepWaitMs, 300000);
  // Compress only this isolated fixture's clock window, never production config.
  h.cfg.socialV2.wake.preSleepWaitMs = 600;
  const observed = await request('wait', { body: { timeoutMs: 600, quietMs: 0 } });
  assert.notEqual(observed.data.backlog, true);
  assert.equal(observed.data.preSleepWaitSatisfied, true);
  assert.ok(observed.data.waitedMs >= 600);
  const marked = await request('mark-read', { body: { throughSeq: observed.data.readThroughSeq } });
  assert.equal(marked.status, 200);
  assert.equal(marked.data.markedCount, 1);
  assert.equal(st.lastReadThroughSeq, 1);
  assert.equal(st.unread.length, 0);
}));

test('a backlog larger than one response is delivered completely without repeating or skipping unseen messages', () => fixture(async ({ st, request, append }) => {
  for (let i = 1; i <= 25; i++) append(`message ${i}`);
  const offered = [];
  for (const through of [10, 20, 25]) {
    const result = await request('wait', { body: { timeoutMs: 100, quietMs: 0 } });
    assert.equal(result.data.backlog, true);
    offered.push(...seqs(result.data.newMessages));
    assert.equal(result.data.readThroughSeq, through);
    assert.ok(result.data.newMessages.length <= 10);
  }
  assert.deepEqual(offered, Array.from({ length: 25 }, (_, i) => i + 1));
  assert.equal(st.pendingWakeReasons.length, 0);
  assert.equal(st.lastReadThroughSeq, 0);
  const next = await request('wait', { body: { timeoutMs: 100, quietMs: 0 } });
  assert.notEqual(next.data.backlog, true);
  assert.equal(next.data.timeout, true);
}));

test('a late queued wake for an already displayed message cannot interrupt wait', () => fixture(async ({ h, st, request, append }) => {
  append('already displayed', false);
  await request('unread');
  h.pushPendingWakeReason(st, 'atMention', 1);
  const result = await request('wait', { body: { timeoutMs: 100, quietMs: 0 } });
  assert.notEqual(result.data.backlog, true);
  assert.equal(result.data.timeout, true);
  assert.ok(result.data.waitedMs >= 100);
  assert.equal(st.pendingWakeReasons.length, 0);
  assert.equal(st.lastReadThroughSeq, 0);
}));

test('a new arrival during wait is recorded once even if its wake was queued while the model was busy', () => fixture(async ({ st, request, append }) => {
  append('initial');
  await request('unread');
  const arrival = setTimeout(() => append('arrived while waiting'), 80);
  try {
    const result = await request('wait', { body: { timeoutMs: 1000, quietMs: 0 } });
    assert.equal(result.data.arrived, true);
    assert.deepEqual(seqs(result.data.newMessages), [2]);
    assert.equal(result.data.readThroughSeq, 2);
    assert.equal(st.pendingWakeReasons.length, 0);
    const next = await request('wait', { body: { timeoutMs: 100, quietMs: 0 } });
    assert.notEqual(next.data.backlog, true);
    assert.equal(next.data.timeout, true);
    assert.equal(st.lastReadThroughSeq, 0);
  } finally { clearTimeout(arrival); }
}));

test('an accepted wake snapshot retires displayed wake intents without acknowledging messages', () => fixture(async ({ h, key, st, append }) => {
  append('included in snapshot');
  const accepted = await h.sendWakePromptV2(key, 'question');
  assert.equal(accepted, true);
  assert.ok(h.calls.prompts.length > 0);
  assert.equal(st.pendingWakeReasons.length, 0);
  assert.equal(st.lastReadThroughSeq, 0);
  assert.equal(st.unread.length, 1);
}));

test('administrator reads and rejected model calls cannot create model delivery receipts', () => fixture(async ({ st, request, append }) => {
  append('must reach the model');
  assert.equal((await request('unread', { admin: true })).status, 200);
  assert.equal((await request('recent', { token: 'wrong-agent-token' })).status, 403);
  assert.equal(st.modelSeenSeqs.size, 0);
  assert.deepEqual(seqs(st.pendingWakeReasons), [1]);
  assert.equal(st.lastReadThroughSeq, 0);
}));
