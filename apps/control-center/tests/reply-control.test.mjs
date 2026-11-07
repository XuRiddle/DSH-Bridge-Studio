import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import control from '../../../packages/reply-control/core.cjs';
import { ReplyControl } from '../server/reply-control.mjs';
const { ReplyGate, atomic } = control;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-reply-test-'));
  const gate = new ReplyGate(root, 'qq-main');
  const set = (enabled, epoch) => atomic(gate.file, { enabled, epoch });
  const close = () => { gate.close(); fs.rmSync(root, { recursive: true, force: true }); };
  return { root, gate, set, close };
}
test('a missing or malformed gate is closed and an old result cannot cross off/on', async () => {
  const f = fixture();
  try {
    assert.equal(f.gate.valid(), false);
    f.set(true, 1); const first = f.gate.lease();
    let release;
    const result = f.gate.run(() => f.gate.operation(() => new Promise(resolve => { release = resolve; })));
    await wait(0); f.set(false, 2); f.set(true, 3); release('old draft');
    await assert.rejects(result, { code: 'STUDIO_REPLY_PAUSED' });
    await assert.rejects(f.gate.run(() => f.gate.send(() => { throw new Error('must not send'); }), first), { code: 'STUDIO_REPLY_PAUSED' });
    fs.writeFileSync(f.gate.file, '{broken'); assert.equal(f.gate.valid(), false);
  } finally { f.close(); }
});
test('close is durable before its barrier completes; an old queued part never resumes', async () => {
  const f = fixture();
  try {
    f.set(true, 1); let release; const sent = [];
    const first = f.gate.run(() => f.gate.send(async () => { await new Promise(resolve => { release = resolve; }); sent.push('already submitted'); }));
    while (!release) await wait(1);
    const queued = f.gate.run(() => f.gate.send(() => sent.push('stale second part')));
    const rejection = assert.rejects(queued, { code: 'STUDIO_REPLY_PAUSED' });
    const manager = new ReplyControl({ studioRoot: f.root }, { inspect: async () => [] });
    let done = false; const closing = manager.set(false, 1).then(value => { done = true; return value; });
    await wait(40); assert.equal(f.gate.state().enabled, false); assert.equal(done, false);
    release(); await first; await closing; f.set(true, 3); await rejection;
    assert.deepEqual(sent, ['already submitted']);
  } finally { f.close(); }
});
test('both QQ and WeChat gates consult the same persistent switch', async () => {
  const f = fixture(), wechat = new ReplyGate(f.root, 'wechat-personal');
  try {
    f.set(true, 10); let sent = 0; await wechat.send(() => sent++);
    f.set(false, 11); await assert.rejects(f.gate.send(() => sent++)); await assert.rejects(wechat.send(() => sent++)); assert.equal(sent, 1);
  } finally { wechat.close(); f.close(); }
});
test('the complete journal is retained and replay excludes delivery credentials', () => {
  const f = fixture();
  try {
    f.set(false, 1);
    for (let i = 0; i < 250; i++) f.gate.record('group:fixture', { id: String(i), direction: i === 249 ? 'self' : 'peer', sender: 'member-' + i % 3, userId: 'fixture-user', references: [{ type: 'reply', id: 'earlier' }], text: i === 249 ? 'I already handled this.' : 'quoted conversation text', raw: { context_token: 'private-canary-never-a-prompt' } });
    assert.equal(f.gate.record('group:fixture', { id: '249', text: 'duplicate' }), false);
    const item = f.gate.pending()[0];
    assert.equal(item.records.length, 250); assert.match(item.prompt, /I already handled this/); assert.match(item.prompt, /member-/); assert.match(item.prompt, /earlier/); assert.ok(!item.prompt.includes('private-canary'));
    f.gate.record('group:fixture', { id: '250', direction: 'peer', text: 'new arrival during review' });
    f.gate.reviewed(item.key, item.through); assert.equal(f.gate.pending().length, 1);
    f.gate.reviewed(item.key, 251); assert.equal(f.gate.pending().length, 0);
  } finally { f.close(); }
});
test('an ownerless orphan lock recovers while a fresh initializing lock is not stolen', async () => {
  const f = fixture();
  try {
    f.set(true, 1); const lock = path.join(f.gate.directory, 'send-lock'); fs.mkdirSync(lock); fs.utimesSync(lock, new Date(Date.now()-7000), new Date(Date.now()-7000));
    let sent = false; await f.gate.send(() => { sent = true; }); assert.equal(sent, true);
    fs.mkdirSync(lock);
    await assert.rejects(f.gate.lock(70), { code: 'STUDIO_SEND_BARRIER_TIMEOUT' }); assert.equal(fs.existsSync(lock), true); fs.rmdirSync(lock);
  } finally { f.close(); }
});
test('a blocked adapter is reported as pending and cannot enable the switch', async () => {
  const f = fixture();
  try {
    f.set(false, 1); f.gate.watch({ pause: async () => { throw new Error('fixture cancellation failed'); } }); await f.gate.transition;
    const manager = new ReplyControl({ studioRoot: f.root }, { inspect: async () => [] });
    const state = await manager.snapshot(); assert.equal(state.pending, true); assert.equal(state.adapters[0].phase, 'blocked'); assert.equal(state.adapters[0].appliedEpoch, -1);
    await assert.rejects(manager.set(true, 1), /暂停仍在收尾/); assert.equal(f.gate.state().enabled, false);
  } finally { f.close(); }
});
