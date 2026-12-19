import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { startServer } from '../server/index.mjs';
import { InsightStore } from '../../../packages/chat-insights/store.mjs';
import { busyView, updateBusy } from '../../../packages/chat-insights/busy-overrides.mjs';
import { personaView, updatePersona } from '../../../packages/chat-insights/persona.mjs';
import { hash } from '../../../packages/chat-insights/importers.mjs';
import gateModule from '../../../packages/reply-control/core.cjs';

const policy = (probability, minMinutes = 2, maxMinutes = 8) => ({ probability, minMinutes, maxMinutes });
const defaults = { revision: 1, ...policy(100, 1, 1) };
const disabled = policy(0);
const delayed = policy(100, 0.5, 0.5);
const values = ({ probability, minMinutes, maxMinutes }) => ({ probability, minMinutes, maxMinutes });

function fixture(t, seed) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-busy-overrides-'));
  const file = path.join(root, '.local/chat-insights/insights.sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (seed) {
    const db = new DatabaseSync(file);
    try { seed(db); } finally { db.close(); }
  }
  const store = new InsightStore(file);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  function add(peerId, relation = '', extra = {}, options = {}) {
    const header = { platform: 'qq', selfId: '100001', account: '100001', peerId, ...extra };
    return store.importData({ header, participants: [{ id: header.selfId }, { id: peerId }],
      sources: [{ file: 'fixture.json' }], quality: {}, rows: [], digest: 'fixture' },
      { relation, peerName: '同名好友', ...options }).datasetId;
  }
  const view = id => busyView(store, id, defaults);
  const put = (id, body) => updateBusy(store, id, { revision: view(id).revision, ...body }, defaults);
  const set = (id, scope, policy) => put(id, { scope, policy });
  const persona = (id, body) => updatePersona(store, id, { revision: personaView(store, id).revision, ...body });
  function runtime(peer, account = '100001', platform = 'qq') {
    const rows = store.db.prepare('SELECT policy FROM busy_effective WHERE platform=? AND account=? AND peer=?')
      .all(platform, account, peer);
    assert.ok(rows.length <= 1, 'a runtime recipient must have at most one rule');
    if (!rows[0]?.policy) return null;
    const selected = JSON.parse(rows[0].policy);
    assert.ok(gateModule.validBusy(selected));
    return values(selected);
  }
  return { root, store, file, add, view, put, set, persona, runtime };
}

test('a contact can opt out of a delayed group and a group can opt out of the global default', t => {
  const { add, view, set, runtime, root } = fixture(t);
  const a = add('100002', 'classmate'), b = add('100003', 'classmate'), c = add('100004', 'partner');
  assert.equal(view(b).source, 'global');
  assert.deepEqual(values(view(b).effective), values(defaults));
  set(a, 'relation', delayed);
  set(c, 'relation', disabled);
  set(a, 'contact', disabled);
  assert.equal(view(a).source, 'contact');
  assert.equal(view(b).source, 'relation');
  assert.equal(view(c).source, 'relation');
  assert.deepEqual(runtime('100002'), disabled);
  assert.deepEqual(runtime('100003'), delayed);
  assert.deepEqual(runtime('100004'), disabled);

  // Exercise the same persisted rules through a separate read-only bridge connection.
  const gate = new gateModule.ReplyGate(root, 'qq-main');
  t.after(() => gate.close());
  gateModule.atomic(gate.file, { enabled: true, epoch: 5 });
  gateModule.atomic(gate.busyFile, defaults);
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const until = peer => gate.busyUntil('private:' + peer, '100001');
  assert.equal(until('100002'), 0);
  assert.equal(until('100003'), 130000);
  assert.equal(until('100004'), 0);
  assert.equal(until('100005'), 160000);
  set(a, 'contact', null);
  assert.equal(view(a).source, 'relation');
  assert.equal(until('100002'), 130000);
  set(b, 'relation', null);
  assert.equal(view(a).source, 'global');
  assert.equal(runtime('100002'), null);
  assert.equal(until('100002'), 130000); // The current deadline is frozen.
  t.mock.timers.tick(30000);
  assert.equal(until('100002'), 190000);
});

test('relationship edits follow membership and reject stale saves without moving a contact override', t => {
  const { add, view, put, set, persona, runtime } = fixture(t);
  const a = add('100002', 'partner'), b = add('100003', 'classmate'), c = add('100004', 'classmate');
  set(a, 'relation', disabled);
  const stale = view(b).revision;
  set(c, 'relation', delayed);
  assert.throws(() => put(b, { scope: 'relation', revision: stale, policy: null }), { status: 409 });
  assert.deepEqual(runtime('100003'), delayed);
  set(b, 'contact', policy(62.5, 1.25, 7));
  const beforeRegroup = view(b).revision;
  persona(b, { action: 'relation', relation: 'partner' });
  assert.throws(() => put(b, { scope: 'relation', revision: beforeRegroup, policy: delayed }), { status: 409 });
  assert.deepEqual(runtime('100003'), policy(62.5, 1.25, 7));
  set(b, 'contact', null);
  assert.deepEqual(runtime('100003'), disabled);
  assert.deepEqual(runtime('100004'), delayed);
  persona(b, { action: 'relation', relation: '' });
  assert.equal(view(b).source, 'global');
  assert.equal(runtime('100003'), null);
  assert.throws(() => set(b, 'relation', disabled));
  set(b, 'contact', delayed);
  assert.deepEqual(runtime('100003'), delayed);
});

test('same-name contacts on other accounts, sender IDs and platforms never pick up a group rule', t => {
  const { add, set, view, runtime } = fixture(t);
  const a = add('100002', 'friend');
  set(a, 'relation', delayed);
  const same = add('100003', 'friend');
  assert.equal(view(same).source, 'relation');
  assert.deepEqual(runtime('100003'), delayed);
  for (const id of [add('100002', 'friend', { account: '200001', selfId: '200001' }),
    add('100004', 'friend', { selfId: 'other_uid' }), add('100002', 'friend', { platform: 'wechat' })]) {
    assert.equal(view(id).source, 'global');
  }
  assert.equal(runtime('100002', '200001'), null);
  assert.equal(runtime('100004'), null);
  assert.equal(runtime('100002', '100001', 'wechat'), null);
  assert.equal(runtime('同名好友'), null);
  const unknown = add('100005', 'friend', { importWarning: '仅有昵称' });
  assert.equal(view(unknown).binding, null);
  assert.throws(() => set(unknown, 'contact', disabled));
  assert.throws(() => set(unknown, 'relation', disabled));
  assert.equal(runtime('100005'), null);
});

test('binding a QQ UID and a WeChat account directory requires exact validated identities', t => {
  const { add, view, set, put, runtime } = fixture(t);
  const uid = add('user_uid', 'friend');
  const bind = (id, account, peer, confirm = true) => put(id, { scope: 'binding', account, peer, confirm });
  assert.equal(view(uid).binding.ready, false);
  set(uid, 'relation', delayed);
  assert.throws(() => set(uid, 'contact', disabled));
  assert.throws(() => bind(uid, '100001', '100002', false));
  assert.throws(() => bind(uid, '100001', '同名好友'));
  assert.throws(() => bind(uid, '100001', '100001'));
  assert.throws(() => bind(uid, '200001', '100002'));
  bind(uid, '100001', '100002');
  assert.deepEqual(runtime('100002'), delayed);
  const other = add('other_uid', 'classmate');
  assert.throws(() => bind(other, '100001', '100002'));
  assert.deepEqual(runtime('100002'), delayed);

  const wx = { platform: 'wechat', account: 'wx_self', selfId: 'wx_self' };
  const chat = add('wx_peer', 'partner', wx);
  set(chat, 'contact', disabled);
  assert.deepEqual(runtime('wx_peer', 'wx_self', 'wechat'), disabled);
  assert.throws(() => bind(chat, 'other_ab', 'wx_peer'));
  assert.throws(() => bind(chat, 'wx_self_ab', 'wx_wrong'));
  bind(chat, 'wx_self_ab', 'wx_peer');
  assert.deepEqual(runtime('wx_peer', 'wx_self_ab', 'wechat'), disabled);
  assert.equal(runtime('wx_peer', 'wx_self_cd', 'wechat'), null);
  assert.equal(runtime('wx_peer', 'wx_self', 'wechat'), null);
  const bound = add('wx_fixed', 'partner', wx, { exportJobId: 'job', exportAccount: 'wx_self_ab', exportContact: 'wx_fixed' });
  assert.equal(view(bound).binding.fixedAccount, true);
  assert.throws(() => bind(bound, 'wx_self_cd', 'wx_fixed'));
});

test('borrowed voice and knowledge never move busy rules, and timing changes leave publication untouched', t => {
  const { add, set, persona, store, runtime } = fixture(t);
  const a = add('100002', 'partner'), b = add('100003', 'classmate');
  persona(a, { action: 'base', text: '借用的表达风格' });
  set(a, 'relation', disabled);
  set(b, 'relation', delayed);
  const selection = { promptSource: a, memorySource: a, includeGeneral: true };
  const preview = personaView(store, b, { selection });
  persona(b, { action: 'publish', selection, previewToken: preview.previewToken, confirmBorrow: true,
    account: '100001', peer: '100003', confirm: true });
  const live = personaView(store, b).live;
  assert.deepEqual(live.selection, selection);
  assert.deepEqual(runtime('100003'), delayed);
  set(b, 'contact', policy(40));
  assert.deepEqual(personaView(store, b).live, live);
  assert.deepEqual(runtime('100003'), policy(40));
  assert.deepEqual(runtime('100002'), disabled);
  persona(b, { action: 'disable' });
  assert.deepEqual(runtime('100003'), policy(40));
});

test('WeChat imports follow one verified directory of the same owner without inferring aliases across accounts', t => {
  const { add, view, put, set, runtime } = fixture(t);
  const wx = { platform: 'wechat', selfId: 'wx_id', account: 'wx_id' };
  const a = add('wx_a', 'friend', wx), b = add('wx_b', 'friend', wx);
  set(a, 'relation', delayed);
  const stale = view(b).revision;
  put(a, { scope: 'binding', account: 'wx_id_primary', peer: 'wx_a', confirm: true });
  assert.deepEqual(runtime('wx_b', 'wx_id_primary', 'wechat'), delayed);
  assert.equal(runtime('wx_b', 'wx_id', 'wechat'), null);
  assert.throws(() => put(b, { revision: stale, scope: 'contact', policy: disabled }), { status: 409 });
  const c = add('wx_c', 'friend', wx);
  assert.equal(view(c).binding.account, 'wx_id_primary');
  assert.deepEqual(runtime('wx_c', 'wx_id_primary', 'wechat'), delayed);
  const other = add('wx_c', 'friend', { ...wx, selfId: 'wx_other', account: 'wx_other' });
  assert.equal(view(other).binding.account, 'wx_other');
  // Two verified directories make guessing inappropriate. Explicit routes
  // remain intact and unconfirmed chats use only the exact sender ID.
  put(a, { scope: 'binding', account: 'wx_id_primary', peer: 'wx_a', confirm: true });
  put(b, { scope: 'binding', account: 'wx_id_alternate', peer: 'wx_b', confirm: true });
  assert.deepEqual(runtime('wx_a', 'wx_id_primary', 'wechat'), delayed);
  assert.deepEqual(runtime('wx_b', 'wx_id_alternate', 'wechat'), delayed);
  assert.equal(runtime('wx_c', 'wx_id_primary', 'wechat'), null);
  assert.equal(runtime('wx_c', 'wx_id_alternate', 'wechat'), null);
  assert.equal(view(c).binding.account, 'wx_id');
});

test('ambiguous imports cannot select a random rule and a published UID keeps its verified number after disabling', t => {
  const { add, view, put, set, runtime, persona } = fixture(t);
  const a = add('100002', 'friend');
  set(a, 'contact', delayed);
  const alias = add('qq_uid', 'partner', { peerUin: '100002' });
  assert.equal(view(a).binding.ready, false);
  assert.equal(view(alias).binding.ready, false);
  assert.equal(runtime('100002'), null);
  put(a, { scope: 'binding', account: '100001', peer: '100002', confirm: true });
  assert.deepEqual(runtime('100002'), delayed);
  assert.throws(() => put(alias, { scope: 'binding', account: '100001', peer: '100002', confirm: true }));

  const uid = add('partial_uid');
  persona(uid, { action: 'base', text: '简短' });
  persona(uid, { action: 'publish', account: '100001', peer: '100003', confirm: true });
  set(uid, 'contact', disabled);
  assert.throws(() => put(uid, { scope: 'binding', account: '100001', peer: '100004', confirm: true }));
  persona(uid, { action: 'disable' });
  assert.deepEqual(runtime('100003'), disabled);
  assert.equal(view(uid).binding.ready, true);
});

test('pre-existing imports inherit the new rules without reimport and survive reopening', t => {
  const meta = { platform: 'qq', account: '100001', selfId: 'user_me', peerId: 'user_peer', peerUin: '100002' };
  const id = hash([meta.platform, meta.account, meta.selfId, meta.peerId]).slice(0, 32);
  const { file, view, set, add, runtime } = fixture(t, db => {
    db.exec(`CREATE TABLE datasets(id TEXT PRIMARY KEY,meta TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 0,updated TEXT NOT NULL);
      CREATE TABLE persona_relations(dataset TEXT PRIMARY KEY,relation TEXT NOT NULL)`);
    db.prepare('INSERT INTO datasets VALUES(?,?,1,?)').run(id, JSON.stringify(meta), '2026-12-01T00:00:00Z');
    db.prepare('INSERT INTO persona_relations VALUES(?,?)').run(id, 'friend');
  });
  assert.equal(view(id).relation, 'friend');
  assert.equal(view(id).source, 'global');
  const fresh = add('100003', 'friend', { selfId: 'user_me' });
  set(fresh, 'relation', delayed);
  assert.deepEqual(runtime('100002'), delayed);
  set(id, 'contact', disabled);
  const reopened = new InsightStore(file);
  try {
    assert.equal(busyView(reopened, id, defaults).source, 'contact');
    assert.deepEqual(runtime('100002'), disabled);
    assert.deepEqual(runtime('100003'), delayed);
  } finally { reopened.close(); }
});

test('busy override HTTP route validates input, honors optimistic concurrency and keeps automatic replies off', async t => {
  const app = await startServer({ port: 0, demo: true });
  t.after(() => app.close());
  const base = app.url + '/api/insights/persona/' + app.insights.demoDataset;
  const cookie = (await fetch(app.url)).headers.get('set-cookie').split(';')[0];
  const headers = { cookie, 'x-control-request': '1', 'content-type': 'application/json' };
  const save = (url, body) => fetch(url, { method: 'PUT', headers, body: JSON.stringify(body) });
  const endpoint = base + '/busy';
  assert.equal((await fetch(endpoint)).status, 401);
  const original = await (await fetch(endpoint, { headers })).json();
  assert.equal(original.source, 'global');
  const override = { revision: original.revision, scope: 'contact', policy: delayed };
  for (const invalid of [policy(101), policy(-1), policy('50'), policy(25, -1), policy(25, 10, 1),
    policy(25, 0, 1441), {}, false]) {
    assert.equal((await save(endpoint, { ...override, policy: invalid })).status, 400);
  }
  assert.equal((await save(endpoint, { ...override, scope: 'global' })).status, 400);
  const changed = await (await save(endpoint, override)).json();
  assert.equal(changed.source, 'contact');
  assert.deepEqual(values(changed.effective), delayed);
  assert.equal((await save(endpoint, override)).status, 409);
  const reset = await (await save(endpoint, { ...override, revision: changed.revision, policy: null })).json();
  assert.equal(reset.source, 'global');
  const control = await app.manager.replyControl.snapshot();
  assert.equal(control.enabled, false);
  assert.equal(control.epoch, 0);
  assert.deepEqual(control.busy, gateModule.defaultBusy);
});
