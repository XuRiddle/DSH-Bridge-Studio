import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { startServer } from '../server/index.mjs';
import { ReplyControl, BusySettings } from '../server/reply-control.mjs';
import gateModule from '../../../packages/reply-control/core.cjs';
import { attachStudio } from '../../../plugins/wechaty-studio/index.mjs';

const { defaultBusy, busyDelay, atomic, ReplyGate } = gateModule;
const policy = (probability, minMinutes = 1, maxMinutes = 5) =>
  ({ revision: 0, probability, minMinutes, maxMinutes });

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-busy-'));
  const controller = new ReplyControl({ studioRoot: root }, {});
  const gate = new ReplyGate(root, 'qq-main');
  atomic(gate.file, { enabled: true, epoch: 5 });
  t.after(() => {
    gate.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, controller, gate };
}

test('busy probability and uniform duration use independent draws with exact boundary behavior', () => {
  const never = () => assert.fail('unnecessary draw');
  assert.equal(busyDelay(policy(0), never), 0);
  assert.equal(busyDelay(policy(100, 0, 0), never), 0);
  assert.equal(busyDelay(policy(100, 0.5, 0.5), never), 30000);
  assert.equal(busyDelay(policy(100, 1440, 1440), never), 86400000);
  assert.equal(busyDelay(policy(25), () => 0.25), 0);
  const draws = [0.2499, 0.625];
  assert.equal(busyDelay(policy(25), () => draws.shift()), 210000);
  assert.deepEqual(draws, []);
  assert.equal(busyDelay(policy(100), () => 0), 60000);
  assert.equal(busyDelay(policy(100), () => 0.99999999), 300000);
  for (const value of [null, {}, policy(-1), policy(100.1), policy('50'), policy(50,-1),
    policy(50,2,1), policy(50,0,1441), policy(100,NaN), policy(100,0,Infinity)]) {
    assert.equal(busyDelay(value, never), 0);
    assert.throws(() => new BusySettings().save(value));
  }
});

test('new turns pick up saved settings without touching the takeover epoch or extending a peer deadline', async t => {
  const { gate, root, controller } = fixture(t);
  const other = new ReplyGate(root, 'qq-small');
  t.after(() => other.close());
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const peer = 'private:100002';
  assert.equal(gate.busyUntil(peer), 0);
  const first = controller.busy.save(policy(100, 1, 1));
  assert.equal(gate.busyUntil(peer), 160000);
  assert.equal(new ReplyControl({ studioRoot: root }, {}).busy.read().revision, first.revision);
  t.mock.timers.tick(30000);
  controller.busy.save({ ...first, probability: 0 });
  assert.throws(() => controller.busy.save(first), { status: 409 });
  assert.equal(gate.busyUntil(peer), 160000);
  assert.equal(gate.busyUntil('private:100003'), 0);
  assert.equal(other.busyUntil(peer), 0);
  t.mock.timers.tick(30000);
  assert.equal(gate.busyUntil(peer), 0);
  assert.deepEqual(gate.state(), { enabled: true, epoch: 5 });
  controller.busy.save({ ...controller.busy.read(), probability: 100 });
  assert.equal(gate.busyUntil(peer), 220000);
  gate.clearBusy(peer);
  t.mock.timers.tick(5000);
  assert.equal(gate.busyUntil(peer), 225000);
  atomic(gate.file, { enabled: false, epoch: 6 });
  assert.equal(gate.busyUntil(peer), 0);
  atomic(gate.file, { enabled: true, epoch: 7 });
  t.mock.timers.tick(5000);
  assert.equal(gate.busyUntil(peer), 230000);
  fs.writeFileSync(gate.busyFile, '{corrupt');
  assert.equal(controller.busy.read().invalid, true);
  assert.equal(other.busyUntil(peer), 0);
});

test('per-recipient overrides respect the original deadline, absent or legacy databases, and account boundaries', t => {
  const { root, gate, controller } = fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const file = path.join(root, '.local/chat-insights/insights.sqlite');
  const key = 'private:100002', owner = '100001';
  assert.equal(gate.busyUntil(key, owner), 0);
  assert.equal(fs.existsSync(file), false);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    const initial = controller.busy.save(policy(100, 1, 1));
    assert.equal(gate.busyUntil(key, owner), 160000);
    db.exec('CREATE TABLE rules(platform,account,peer,policy); CREATE VIEW busy_effective AS SELECT * FROM rules');
    const add = db.prepare('INSERT INTO rules VALUES(?,?,?,?)');
    add.run('qq', owner, '100002', JSON.stringify(policy(0)));
    add.run('qq', '100003', '100002', JSON.stringify(policy(100, 0.5, 0.5)));
    add.run('qq', owner, '100004', null);
    assert.equal(gate.busyUntil('private:100004', owner), 160000);
    assert.equal(gate.busyUntil(key, owner), 160000);
    t.mock.timers.tick(60000);
    assert.equal(gate.busyUntil(key, owner), 0);
    controller.busy.save({ ...initial, probability: 0 });
    assert.equal(gate.busyUntil(key, '100003'), 190000);
    assert.equal(gate.busyUntil(key, owner), 0);
    assert.equal(gate.busyUntil('private:100004', owner), 0);
  } finally { db.close(); }
});

test('authenticated busy settings persist in the demo session, reject stale writes and stay separate from takeover', async t => {
  const app = await startServer({ port: 0, demo: true });
  t.after(() => app.close());
  const cookie = (await fetch(app.url)).headers.get('set-cookie').split(';')[0];
  const headers = { cookie, 'content-type': 'application/json', 'x-control-request': '1' };
  const url = app.url + '/api/reply-control/busy';
  const save = body => fetch(url, { method: 'PUT', headers, body: JSON.stringify(body) });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { method: 'PUT', headers: { cookie } })).status, 403);
  assert.deepEqual(await (await fetch(url, { headers })).json(), defaultBusy);
  assert.equal((await save(policy(101))).status, 400);
  assert.equal((await save(policy(15, 4, 3))).status, 400);
  const chosen = policy(32.5, 0.5, 7.75);
  const saved = await (await save({ ...chosen, enabled: true })).json();
  assert.deepEqual(saved, { ...chosen, revision: 1 });
  assert.equal((await save(chosen)).status, 409);
  const { replyControl } = await (await fetch(app.url + '/api/status', { headers })).json();
  assert.deepEqual(replyControl.busy, saved);
  assert.equal(replyControl.enabled, false);
  assert.equal(replyControl.epoch, 0);
  assert.deepEqual((await app.manager.replyControl.set(true, 0)).busy, saved);
  assert.equal((await save({ ...saved, probability: 0 })).status, 200);
  assert.deepEqual(await (await fetch(url, { headers })).json(), { ...chosen, probability: 0, revision: 2 });
});

test('Wechaty uses the actual recipient and bound account rather than the borrowed style', async t => {
  const { root, controller } = fixture(t);
  const file = path.join(root, '.local/chat-insights/insights.sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  const bot = new EventEmitter(), out = [];
  bot.currentUser = { id: 'wx_me' };
  bot.Contact = { find: async ({ id }) => ({ id, say: async text => out.push([id,text]) }) };
  const account = 'wx_me_abcd';
  db.exec('CREATE TABLE persona_profiles(platform,account,peer,published,published_at); CREATE TABLE rules(platform,account,peer,policy); CREATE VIEW busy_effective AS SELECT * FROM rules');
  const profile = { transport: 'wechaty', prefix: 'source A', memories: [], selection: { promptSource: 'wx_a' } };
  db.prepare("INSERT INTO persona_profiles VALUES('wechat',?,'wx_b',?,1)").run(account, JSON.stringify(profile));
  const put = db.prepare('INSERT INTO rules VALUES(?,?,?,?)');
  put.run('wechat', account, 'wx_b', JSON.stringify(policy(0)));
  put.run('wechat', 'wx_me', 'wx_b', JSON.stringify(policy(100)));
  put.run('wechat', account, 'wx_a', JSON.stringify(policy(100)));
  controller.busy.save(policy(100));
  const plugin = attachStudio({ bot, root, account, selfId: 'wx_me', peers: ['wx_b'], poll: false,
    FileBox: { fromBuffer() {} }, reply: async ({ text }) => text });
  try {
    await plugin.ready;
    const msg = { self: () => false, text: () => 'now', room: () => null, date: () => new Date(),
      talker: () => ({ id: 'wx_b' }), listener: () => bot.currentUser };
    await plugin.receive({ ...msg, id: '1' });
    assert.deepEqual(out, [['wx_b','now']]);
    db.prepare("DELETE FROM rules WHERE account=? AND peer='wx_b'").run(account);
    await plugin.receive({ ...msg, id: '2' });
    assert.equal(out.length, 1);
  } finally { plugin.close(); db.close(); }
});

test('Wechaty batches a burst, never blocks another peer and cancels on owner reply, publication changes, pause and shutdown', async t => {
  const { root, gate, controller } = fixture(t);
  const file = path.join(root, '.local/chat-insights/insights.sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE persona_profiles(platform,account,peer,published,published_at)');
  const peers = ['wx_a','wx_b'];
  for (const peer of peers) db.prepare("INSERT INTO persona_profiles VALUES('wechat','wx_me',?,?,1)")
    .run(peer, JSON.stringify({ transport: 'wechaty', prefix: 'fixture', memories: [] }));
  db.close();
  const bot = new EventEmitter(), calls = [], out = [], errors = [];
  bot.currentUser = { id: 'wx_me' };
  bot.Contact = { find: async ({ id }) => ({ id, say: async text => out.push([id, text]) }) };
  t.mock.timers.enable({ apis: ['setTimeout','Date'], now: 1789000000000 });
  const plugin = attachStudio({ bot, root, account: 'wx_me', selfId: 'wx_me', peers, poll: false,
    FileBox: { fromBuffer() {} }, reply: async ({ text }) => { calls.push(text);return text; }, onError: e => errors.push(e) });
  try {
    await plugin.ready;
    let seq = 0;
    const receive = (text, peer = 'wx_a', self = false) => plugin.receive({
      id: String(++seq), text: () => text, room: () => null, self: () => self, date: () => new Date(),
      talker: () => self ? bot.currentUser : { id: peer }, listener: () => self ? { id: peer } : bot.currentUser,
    });
    const advance = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)); };
    const on = controller.busy.save(policy(100, 1, 1));
    await receive('第一句');
    await advance(40000);
    const off = controller.busy.save({ ...on, probability: 0 });
    await receive('补充');
    await receive('立即', 'wx_b');
    await advance(19999);
    assert.deepEqual(calls, ['立即']);
    await advance(1);
    assert.deepEqual(out, [['wx_b','立即'],['wx_a','第一句\n补充']]);
    controller.busy.save({ ...off, probability: 100 });
    await receive('已解决');
    await receive('本人已回复', 'wx_a', true);
    await advance(60000);
    await receive('旧人设');
    const edit = new DatabaseSync(file);
    edit.exec("UPDATE persona_profiles SET published_at=2 WHERE peer='wx_a'");
    edit.close();
    await advance(60000);
    await receive('暂停前');
    await advance(30000);
    await receive('关闭前', 'wx_b');
    atomic(gate.file, { enabled: false, epoch: 6 });
    await advance(30000);
    plugin.close();
    await advance(30000);
    assert.equal(out.length, 2);
    assert.equal(calls.length, 2);
    assert.deepEqual(errors, []);
  } finally { plugin.close(); }
});
