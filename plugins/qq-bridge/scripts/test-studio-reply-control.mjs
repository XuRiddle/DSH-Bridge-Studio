import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const core = fileURLToPath(new URL('../../../packages/reply-control/core.cjs', import.meta.url));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function harness(config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-qq-integration-'));
  fs.mkdirSync(path.join(root, 'packages/reply-control'), { recursive: true }); fs.copyFileSync(core, path.join(root, 'packages/reply-control/core.cjs'));
  const state = path.join(root, '.local/reply-control/state.json'); fs.mkdirSync(path.dirname(state), { recursive: true });
  const set = (enabled, epoch) => { const temp = state + '.tmp'; fs.writeFileSync(temp, JSON.stringify({ enabled, epoch })); fs.renameSync(temp, state); };
  set(true, 1);
  const h = await bridgeHarness({ config: { studioRoot: root, instanceId: 'main', snowluma: { expectedSelfQQ: '999' }, sendDelayMs: 0, ...config } });
  await h.studioGate.transition;
  return { ...h, set, root, async close() { await h.close(); fs.rmSync(root, { recursive: true, force: true }); } };
}
test('managed queued QQ send is refused after a fast off/on cycle', async () => {
  const h = await harness();
  try {
    const sending = h.studioGate.run(() => h.sendToQQ('private:123', 'must remain unsent'));
    h.set(false, 2); h.set(true, 3); await sending;
    assert.equal(h.calls.sent.length, 0);
  } finally { await h.close(); }
});

function busyMinutes(h, minutes) {
  fs.writeFileSync(path.join(h.root, '.local/reply-control/busy.json'),
    JSON.stringify({ revision: 1, probability: minutes ? 100 : 0, minMinutes: minutes, maxMinutes: minutes }));
}
function receive(h, peer, id, text, kind = 'private') {
  const event = { self_id: 999, user_id: peer, message_id: id, message: [{ type: 'text', data: { text } }] };
  return h.studioGate.run(() => h.handleIncoming(kind, peer, event, h.cfg));
}
async function eventually(check) {
  const deadline = Date.now() + 4000;
  while (!check() && Date.now() < deadline) await wait(15);
  assert.ok(check(), 'timed out waiting for the synthetic QQ turn');
}

async function setSleep(h, enabled) {
  const { InsightStore } = await import('../../../packages/chat-insights/store.mjs');
  const { scheduleView } = await import('../../../packages/chat-insights/busy-schedule.mjs');
  const store = new InsightStore(path.join(h.root, '.local/chat-insights/insights.sqlite'));
  try {
    const hours = { label: 'sleep', days: [1,2,3,4,5,6,7], replyProbability: 0, probability: 0, minMinutes: 0, maxMinutes: 0 };
    const windows = enabled ? [{...hours,start:'00:00',end:'12:00'},{...hours,start:'12:00',end:'00:00'}] : [];
    const { revision } = scheduleView(store, {});
    store.transaction(() => scheduleView(store, {}, { scope: 'global', revision, windows }));
  } finally { store.close(); }
}

test('sleep retains the journal without ack, model, unread, or retry; commands, groups and closed-agent still work', async () => {
  const h = await harness({ ackMessage: 'ack' });
  try {
    await setSleep(h, true);
    for (const [i, mode] of ['chat', 'reserved', 'reserved2'].entries()) {
      h.setMode(mode);
      await receive(h, 123, i, 'asleep');
    }
    const key = 'private:123', st = h.getSocialV2State(key);
    assert.equal(h.studioGate.records(key).length, 3);
    assert.equal(h.studioGate.pending().length, 0);
    assert.equal(h.calls.sent.length, 0);
    assert.equal(h.calls.created.length, 0);
    assert.equal(h.queued.size, 0);
    assert.equal(st.unread.length, 0);
    assert.equal(h.isConversationBusy(key, st), false);
    h.setMode('chat');
    await receive(h, 123, 4, '/status');
    assert.equal(h.calls.sent.length, 1);
    await receive(h, 456, 5, 'group query', 'group');
    h.setMode('closed-agent');
    await receive(h, 123, 6, 'admin query');
    assert.equal(h.calls.prompts.length, 2);
    h.setMode('chat');
    await setSleep(h, false);
    await receive(h, 123, 7, 'morning');
    assert.equal(h.calls.prompts.length, 3);
    assert.match(h.calls.prompts.at(-1).content[0].text, /morning/);
    assert.doesNotMatch(h.calls.prompts.at(-1).content[0].text, /asleep/);
  } finally { await h.close(); }
});

test('a probabilistic skip never becomes a negative delay timer; sleep cancels batches on follow-up or release', async () => {
  const h = await harness({ allow: { private: ['123', '234'], groups: [] }, ackMessage: 'ack' });
  try {
    const draw = h.studioGate.busyUntil;
    h.studioGate.busyUntil = () => -1;
    await receive(h, 123, 1, 'declined');
    assert.equal(h.isConversationBusy('private:123'), false);
    h.studioGate.busyUntil = draw;
    busyMinutes(h, 0.005);
    await receive(h, 123, 2, 'first');
    await receive(h, 234, 3, 'later');
    await setSleep(h, true);
    await receive(h, 123, 4, 'follow-up in sleep');
    assert.equal(h.isConversationBusy('private:123'), false);
    await eventually(() => !h.isConversationBusy('private:234'));
    assert.equal(h.calls.prompts.length, 0);
    assert.equal(h.calls.sent.length, 0);
    assert.equal(h.studioGate.records('private:123').length, 3);
    await setSleep(h, false);
    busyMinutes(h, 0);
    h.setReady(false);
    await receive(h, 123, 5, 'during DSH restart');
    assert.equal(h.queued.size, 1);
    await setSleep(h, true);
    h.setReady(true);
    await h.flushQueue();
    assert.equal(h.calls.prompts.length, 0);
    assert.equal(h.queued.size, 0);
  } finally { await h.close(); }
});

test('reserved2 suppresses scheduled wakes and disarms the retry queue without marking unread messages read', async () => {
  const h = await harness();
  try {
    h.setMode('reserved2');
    const key = 'private:123', st = h.getSocialV2State(key);
    st.wakeConfig.batchWindowMs = 1000;
    await receive(h, 123, 1, 'before sleep');
    assert.ok(st.pendingWakeTimer);
    await setSleep(h, true);
    await eventually(() => !st.pendingWakeTimer);
    h.pushPendingWakeReason(st, 'private', st.lastUnreadSeq);
    await h.drainPendingWakeReasons(key);
    await h.sendWakePromptV2(key, 'timeout');
    h.scheduleWakeV2(key, 'replyCheck');
    await receive(h, 123, 2, 'during sleep');
    assert.equal(h.calls.prompts.length, 0);
    assert.equal(st.pendingWakeReasons.length, 0);
    assert.equal(st.pendingWakeTimer, null);
    assert.equal(st.lastReadThroughSeq, 0);
    assert.equal(st.unread.length, 1);
    assert.equal(h.getPendingWakeDrainCount(), 0);
  } finally { await h.close(); }
});

test('tool sends respect sleep at admission and again after the send lock; manual test messages stay available', async () => {
  const h = await harness();
  const server = h.startConsoleServer();
  try {
    if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
    h.setMode('reserved2');
    const key = 'private:123', st = h.getSocialV2State(key);
    const post = (route, body, agent = true) => fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-console-token': 'fixture-console-token',
        ...(agent ? { 'x-agent-token': st.agentToken, 'x-agent-call': '1', 'x-studio-epoch': '1' } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000)
    });
    const tool = () => post('socialV2/send-message', { key, messages: ['fixture'] });
    const release = await h.studioGate.lock();
    let pending;
    try {
      pending = tool();
      await eventually(() => st.sendTimes.length === 1);
      await setSleep(h, true);
    } finally { release(); }
    const refused = await pending;
    assert.equal(refused.ok, false);
    assert.match((await refused.json()).error, /勿扰/);
    assert.equal(st.sendTimes.length, 0);
    assert.equal((await tool()).status, 403);
    assert.equal((await post('send/private', { userId: 123, token: st.agentToken, message: 'fixture' })).status, 403);
    assert.equal(h.calls.http.length, 0);
    assert.equal((await post('test-send', { kind: 'private', id: 123, message: 'manual' }, false)).status, 200);
    assert.equal(h.calls.sent.length, 1);
  } finally { await new Promise(resolve => server.close(resolve)); await h.close(); }
});

test('a turn finishing after sleep starts cannot send its text or enqueue a recovery wake', async () => {
  const h = await harness();
  try {
    const sid = await h.ensureSession('private:123');
    let done;
    const drained = new Promise(resolve => { done = resolve; });
    const frame = (type, extra = {}) => ({ payload: { type: 'session/event', sessionId: sid,
      event: { type, data: { turn: 1, ...extra } } } });
    h.api.events.mux = async function* () {
      yield frame('turn/start');
      yield frame('assistant/message', { message: { content: [{ type: 'text', text: 'stale draft' }] } });
      await setSleep(h, true);
      yield { payload: { type: 'question/requested', sessionId: sid, clientId: 'fixture',
        eventId: 'late', questions: [{ id: 1, question: 'late question' }] } };
      yield frame('turn/end', { reason: { kind: 'completed' } });
      done();
      await new Promise(() => {});
    };
    void h.pumpMux();
    await drained;
    assert.equal(h.pending.size, 0);
    assert.equal(h.collectorStats().collectors, 0);
    assert.equal(h.calls.sent.length, 0);
    assert.equal(h.calls.prompts.length, 0);
  } finally { await h.close(); }
});

test('busy chat delays one batch including its ack without blocking another peer or restarting the wait', async () => {
  const h = await harness({ allow: { private: ['123', '234'], groups: [] }, ackMessage: 'synthetic ack' });
  try {
    busyMinutes(h, 0.006);
    const started = Date.now();
    await receive(h, 123, 1, 'first');
    assert.equal(h.calls.created.length, 0);
    assert.equal(h.calls.sent.length, 0);
    busyMinutes(h, 0);
    await receive(h, 123, 2, 'changed my mind');
    await receive(h, 123, 2, 'changed my mind');
    await receive(h, 234, 3, 'different peer');
    assert.equal(h.calls.prompts.length, 1);
    assert.match(h.calls.prompts[0].content[0].text, /different peer/);
    assert.equal(h.calls.sent[0].id, 234);
    await eventually(() => h.calls.sent.length === 2);
    assert.ok(Date.now() - started >= 355);
    assert.equal(h.calls.prompts.length, 2);
    const batch = h.calls.prompts[1].content[0].text;
    assert.match(batch, /first\nchanged my mind/);
    assert.equal(batch.match(/changed my mind/g).length, 1);
    assert.equal(h.calls.sent[1].id, 123);
    assert.equal(h.studioGate.records('private:123').length, 2);
  } finally { await h.close(); }
});

test('QQ resolves the busy rule for the receiving account and private peer before a persona is published', async () => {
  const h = await harness({ allow: { private: ['123', '234'], groups: [] } });
  const { DatabaseSync } = await import('node:sqlite');
  const dir = path.join(h.root, '.local/chat-insights');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'insights.sqlite'));
  try {
    db.exec('CREATE TABLE rules(platform,account,peer,policy); CREATE VIEW busy_effective AS SELECT * FROM rules');
    const put = db.prepare('INSERT INTO rules VALUES(?,?,?,?)');
    const rule = probability => JSON.stringify({ revision: 1, probability, minMinutes: 0.005, maxMinutes: 0.005 });
    put.run('qq', '999', '123', rule(0));
    put.run('qq', '998', '234', rule(0));
    put.run('wechat', '999', '234', rule(0));
    busyMinutes(h, 0.005);
    await receive(h, 123, 1, 'no extra wait');
    assert.equal(h.calls.prompts.length, 1);
    await receive(h, 234, 2, 'global wait');
    assert.equal(h.conversationBusyReasonV2('private:234').code, 'studioBusy');
    busyMinutes(h, 0);
    db.prepare("UPDATE rules SET policy=? WHERE peer='123'").run(rule(100));
    await receive(h, 123, 3, 'updated policy');
    assert.equal(h.conversationBusyReasonV2('private:123').code, 'studioBusy');
    await eventually(() => h.calls.prompts.length === 3);
  } finally { db.close(); await h.close(); }
});

test('reserved2 withholds busy input from active waits and scheduled checks, then wakes on all new messages', async () => {
  const h = await harness();
  try {
    h.setMode('reserved2');
    const key = 'private:123', st = h.getSocialV2State(key);
    st.wakeConfig.batchWindowMs = 1000;
    busyMinutes(h, 0.004);
    await receive(h, 123, 4, 'start question');
    await receive(h, 123, 5, 'follow up');
    const received = Date.now();
    assert.equal(st.unread.length, 0);
    assert.equal(h.studioGate.records(key).length, 2);
    assert.equal(h.conversationBusyReasonV2(key,st).code, 'studioBusy');
    assert.equal(await h.sendWakePromptV2(key, 'timeout'), false);
    assert.equal(h.calls.created.length, 0);
    await eventually(() => st.unread.length === 2);
    assert.ok(st.lastIncomingAt <= received);
    assert.ok(st.pendingWakeTimer);
    await receive(h, 123, 6, 'last detail');
    assert.equal(st.unread.length, 3);
    await eventually(() => h.calls.prompts.length === 1);
    assert.match(h.calls.prompts[0].content[0].text, /start question[\s\S]*follow up[\s\S]*last detail/);
    assert.equal(h.calls.sent.length, 0);
  } finally { await h.close(); }
});

test('reserved private replies merge follow-ups and a reset cancels the next busy batch', async () => {
  const h = await harness({ social: { enabled: true, activeReplyDelayMinMs: 1, activeReplyDelayMaxMs: 1 } });
  try {
    h.setMode('reserved');
    busyMinutes(h, 0.004);
    await receive(h, 123, 1, 'first note');
    await receive(h, 123, 2, 'one more note');
    assert.equal(h.calls.prompts.length, 0);
    await eventually(() => h.calls.prompts.length === 1);
    assert.match(h.calls.prompts[0].content[0].text, /first note[\s\S]*one more note/);
    await receive(h, 123, 3, 'active follow-up');
    await eventually(() => h.calls.prompts.length === 2);
    assert.match(h.calls.prompts[1].content[0].text, /active follow-up/);
    await receive(h, 123, 4, 'stale request');
    assert.equal(h.conversationBusyReasonV2('private:123').code, 'studioBusy');
    await receive(h, 123, 5, '/reset');
    assert.equal(h.conversationBusyReasonV2('private:123'), null);
    await wait(300);
    assert.equal(h.calls.prompts.length, 2);
  } finally { await h.close(); }
});

test('self response, permission loss, mode switch and owner takeover invalidate a busy batch', async () => {
  const h = await harness({ allow: { private: ['123', '234'], groups: [] } });
  try {
    busyMinutes(h, 0.003);
    await receive(h, 123, 1, 'handled');
    await receive(h, 234, 2, 'no longer allowed');
    h.studioSelfContext('private', { self_id: 999, user_id: 999, target_id: 123, message_id: 3,
      message: [{ type: 'text', data: { text: 'handled by me' } }] });
    h.cfg.allow.private = ['123'];
    await wait(260);
    assert.equal(h.calls.prompts.length, 0);
    await receive(h, 123, 4, 'before mode change');
    h.setMode('reserved2');
    await wait(260);
    assert.equal(h.getSocialV2State('private:123').unread.length, 0);
    await receive(h, 123, 5, 'before takeover');
    h.set(false, 2);
    await wait(260);
    assert.equal(h.calls.created.length, 0);
    assert.equal(h.calls.sent.length, 0);
    assert.equal(h.studioGate.pending().length, 1);
    assert.equal(h.studioGate.pending()[0].last.text, 'before takeover');
  } finally { await h.close(); }
});

test('busy delay skips commands, groups and closed-agent, and preserves the lease through DSH downtime', async () => {
  const h = await harness({ ackMessage: '' });
  try {
    busyMinutes(h, 0.003);
    await receive(h, 123, 1, '/status');
    assert.equal(h.calls.sent.length, 1);
    await receive(h, 456, 2, 'group query', 'group');
    h.setMode('closed-agent');
    await receive(h, 123, 3, 'admin query');
    assert.equal(h.calls.prompts.length, 2);
    h.setMode('chat');
    h.setReady(false);
    await receive(h, 123, 4, 'offline query');
    assert.equal(h.queued.size, 0);
    await eventually(() => h.queued.size === 1);
    h.setReady(true);
    await h.flushQueue();
    assert.match(h.calls.prompts.at(-1).content[0].text, /offline query/);
  } finally { await h.close(); }
});
test('reserved2 resume appends the handoff context after rebuilding the wake prompt', async () => {
  const h = await harness();
  try {
    h.setMode('reserved2');
    const result = await h.studioGate.run(() => h.deliverPrompt('private:123', 'not the transcript', { wakeReason: 'studio-resume', studioResumeContext: 'OWNER_ALREADY_REPLIED_CANARY', studioThrough: 1 }));
    assert.equal(result.accepted, true);
    assert.ok(h.calls.prompts.at(-1).content.some(part => String(part.text).includes('OWNER_ALREADY_REPLIED_CANARY')));
  } finally { await h.close(); }
});
test('ordinary chat resume actually dispatches and offline resume is not marked reviewed', async () => {
  const h = await harness();
  try {
    h.setMode('chat'); h.studioGate.record('private:123', { id: 'synthetic-peer', direction: 'peer', text: 'an unresolved synthetic question' }); h.studioGate.markPending('private:123');
    h.setReady(false);
    const queued = await h.studioGate.run(() => h.deliverPrompt('private:123', 'fresh assessment', { studioResumeContext: 'ORDINARY_RESUME_CANARY', studioThrough: 1 }));
    assert.equal(queued.queued, true); assert.equal(h.studioGate.pending().length, 1);
    h.setReady(true); await h.flushQueue();
    assert.ok(h.calls.prompts.at(-1).content.some(part => String(part.text).includes('ORDINARY_RESUME_CANARY')));
    assert.equal(h.studioGate.pending().length, 0);
  } finally { await h.close(); }
});
test('account self events are context only, deduplicated, bounded and never wake the model', async () => {
  const h = await harness();
  try {
    h.set(false, 2);
    const event = { self_id: 999, user_id: 999, target_id: 123, message_id: 44, message: [{ type: 'text', data: { text: 'I handled this manually.' } }], time: 1700000000 };
    h.studioSelfContext('private', event); h.studioSelfContext('private', event);
    assert.equal(h.studioGate.records('private:123').length, 1);
    assert.equal(h.getSocialV2State('private:123').recentMessages.filter(row => row.messageId === 44).length, 1);
    assert.equal(h.calls.prompts.length, 0); assert.equal(h.calls.sent.length, 0);
  } finally { await h.close(); }
});
test('late pending interaction cannot register after its original generation was closed', async () => {
  const h = await harness();
  try {
    const sessionId = await h.ensureSession('private:123'), lease = h.studioGate.lease();
    h.set(false, 2); h.set(true, 3);
    await h.registerPending('private:123', { kind: 'approval', sessionId, clientId: 'fixture', eventId: 'fixture' }, lease);
    assert.equal(h.pending.has('private:123'), false);
  } finally { await h.close(); }
});

test('approved personal context reaches only the matched private prompt and can be revoked live', async () => {
  const h = await harness({ snowluma: { expectedSelfQQ: '100001' }, allow: { private: ['100002','100003'], groups: ['100002'] } });
  const { DatabaseSync } = await import('node:sqlite');
  const dir = path.join(h.root, '.local/chat-insights');
  fs.mkdirSync(dir, { recursive: true });
  const pkg = path.join(h.root, 'packages/chat-insights');
  fs.mkdirSync(pkg, { recursive: true });
  fs.copyFileSync(new URL('../../../packages/chat-insights/personal-context.cjs', import.meta.url), path.join(pkg, 'personal-context.cjs'));
  const db = new DatabaseSync(path.join(dir, 'insights.sqlite'));
  try {
    db.exec('CREATE TABLE persona_profiles(platform,account,peer,published)');
    db.prepare("INSERT INTO persona_profiles VALUES('qq','100001','100002',?)")
      .run(JSON.stringify({ prefix: 'PERSONA_FIXTURE', memories: ['羽毛球约定'] }));
    h.setMode('chat');
    const prompt = async key => {
      await h.studioGate.run(() => h.deliverPrompt(key, '羽毛球'));
      return h.calls.prompts.at(-1).content[0].text;
    };
    assert.match(await prompt('private:100002'), /PERSONA_FIXTURE[\s\S]*羽毛球约定/);
    assert.doesNotMatch(await prompt('private:100003'), /PERSONA_FIXTURE/);
    assert.doesNotMatch(await prompt('group:100002'), /PERSONA_FIXTURE/);
    db.exec('UPDATE persona_profiles SET published=NULL');
    assert.doesNotMatch(await prompt('private:100002'), /PERSONA_FIXTURE/);
    assert.equal(h.calls.sent.length, 0);
  } finally { db.close(); await h.close(); }
});

test('a Studio image uses a private OneBot segment and honors the configured whitelist', async () => {
  const h = await harness({ snowluma:{expectedSelfQQ:'100001'}, allow:{private:['100002'],groups:[]} });
  const { InsightStore } = await import('../../../packages/chat-insights/store.mjs');
  const { Sharing } = await import('../../../apps/control-center/server/sharing.mjs');
  const store = new InsightStore(path.join(h.root,'.local/chat-insights/insights.sqlite'));
  const pkg = path.join(h.root,'packages/chat-insights');
  fs.mkdirSync(pkg,{recursive:true});
  fs.copyFileSync(new URL('../../../packages/chat-insights/qq-sharing.cjs',import.meta.url),path.join(pkg,'qq-sharing.cjs'));
  const service=new Sharing({store}, {replyControl:{gate:h.studioGate}}, {timer:false});
  try {
    h.setMode('chat');
    await setSleep(h, true); // Explicit sharing is independent of the automatic reply schedule.
    const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k3ioAAAAASUVORK5CYII=';
    for (const peer of ['100002','100003']) {
      const id=peer.padStart(32,'a');
      h.studioGate.record('private:'+peer,{id:'p',text:'fixture',direction:'peer'});
      store.db.prepare("INSERT INTO datasets VALUES(?,?,1,'today')").run(id,'{}');
      store.db.prepare("INSERT INTO persona_profiles(dataset,platform,account,peer,published_at,published) VALUES(?,'qq','100001',?,1,'{}')").run(id,peer);
      const media=await service.action(id,{action:'upload',revision:0,kind:'image',label:'example',content:png});
      service.queue(service.profile(id),'manual','test',media.id,{epoch:1,channel:'qq-main',meta:{count:1}});
      await h.pollStudioShare();
      assert.equal(service.view(id).records[0].status,peer==='100002'?'submitted':'blocked');
    }
    assert.equal(h.calls.sent.length,1);
    assert.equal(h.calls.sent[0].user_id,100002);
    assert.equal(h.calls.sent[0].message[0].type,'text');
    assert.equal(h.calls.sent[0].message[1].type,'image');
    assert.equal(h.calls.sent[0].message[1].data.file,'base64://'+png);
  } finally {await service.close();store.close();await h.close();}
});

test('learned timing is scoped to the published peer and marks sent text without retaining plaintext',async()=>{
  const h=await harness({snowluma:{expectedSelfQQ:'100001'},allow:{private:['100002','100003'],groups:[]}});
  const {DatabaseSync}=await import('node:sqlite');
  const dir=path.join(h.root,'.local/chat-insights');
  fs.mkdirSync(dir,{recursive:true});
  const pkg=path.join(h.root,'packages/chat-insights');
  fs.mkdirSync(pkg,{recursive:true});
  fs.copyFileSync(new URL('../../../packages/chat-insights/personal-context.cjs',import.meta.url),path.join(pkg,'personal-context.cjs'));
  const db=new DatabaseSync(path.join(dir,'insights.sqlite'));
  try {
    db.exec('CREATE TABLE persona_profiles(platform,account,peer,published); CREATE TABLE generated_sends(platform,account,peer,ts,digest)');
    db.prepare("INSERT INTO persona_profiles VALUES('qq','100001','100002',?)").run(JSON.stringify({prefix:'fixture',memories:[],behavior:{quietMs:5000}}));
    h.setMode('reserved2');
    const st=h.getSocialV2State('private:100002');
    const a=h.replyTimingV2(st,'private:100002'),b=h.replyTimingV2(st,'private:100003');
    assert.equal(a.quietMs-b.quietMs,5000);
    await h.studioGate.run(()=>h.sendToQQ('private:100002','synthetic check'));
    const sent=db.prepare('SELECT peer,digest FROM generated_sends').get();
    assert.equal(sent.peer,'100002');assert.match(sent.digest,/^[a-f0-9]{64}$/);
  }finally{db.close();await h.close();}
});
