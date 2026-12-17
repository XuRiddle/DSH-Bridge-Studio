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
