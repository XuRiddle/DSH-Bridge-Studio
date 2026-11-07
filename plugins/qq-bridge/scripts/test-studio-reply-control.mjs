import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const core = fileURLToPath(new URL('../../../packages/reply-control/core.cjs', import.meta.url));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function harness() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-qq-integration-'));
  fs.mkdirSync(path.join(root, 'packages/reply-control'), { recursive: true }); fs.copyFileSync(core, path.join(root, 'packages/reply-control/core.cjs'));
  const state = path.join(root, '.local/reply-control/state.json'); fs.mkdirSync(path.dirname(state), { recursive: true });
  const set = (enabled, epoch) => { const temp = state + '.tmp'; fs.writeFileSync(temp, JSON.stringify({ enabled, epoch })); fs.renameSync(temp, state); };
  set(true, 1);
  const h = await bridgeHarness({ config: { studioRoot: root, instanceId: 'main', snowluma: { expectedSelfQQ: '999' }, sendDelayMs: 0 } });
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
