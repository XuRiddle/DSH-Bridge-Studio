import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import control from '../../../../../packages/reply-control/core.cjs';
import { wrapStudioApi, wrapStudioHarness } from '../../../src/studio-control.mjs';
import { WeixinHarnessBridge } from '../../../src/channels/weixin/weixin-bridge.mjs';
import { WeixinStateStore } from '../../../src/channels/weixin/state-store.mjs';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function eventually(predicate) { for (const end = Date.now()+2500; Date.now()<end;) { if (predicate()) return; await wait(10); } assert.fail('condition did not settle'); }
async function fixture(answer) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-weixin-control-'));
  const gate = new control.ReplyGate(root, 'weixin-fixture');
  const set = (enabled, epoch) => control.atomic(gate.file, { enabled, epoch });
  set(false, 0);
  const state = await new WeixinStateStore(path.join(root, 'state.json')).load();
  await state.setSession('p2p:owner-user', 'fixture-session');
  const calls = { sent: [], prompts: [], stopped: 0 };
  const api = Object.freeze({ sendText: async request => { calls.sent.push(request); return { messageId: 'fixture-only' }; } });
  const harness = Object.freeze({ sessionExists: async () => true,
    ask: async (id, prompt, options) => { calls.prompts.push(prompt); return answer(id, prompt, options); },
    stopActiveTurn: async () => { calls.stopped++; return true; },
  });
  const bridge = new WeixinHarnessBridge({ studioControl: gate, api, harness: wrapStudioHarness(gate, harness), state,
    token: 'fixture-local-token', baseUrl: 'https://fixture.invalid/', ownerUserId: 'owner-user', logger: { warn() {}, error() {} } });
  await gate.transition;
  return { root, gate, set, state, calls, bridge, async close() { await bridge.close(); gate.close(); fs.rmSync(root, { recursive: true, force: true }); } };
}
const message = (id, text, extra={}) => ({ message_id: id, message_type: 1, from_user_id: 'owner-user', context_token: 'fixture-context', item_list: [{ type: 1, text_item: { text } }], ...extra });
test('frozen native API wrappers keep read methods working and block every paused send', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-frozen-api-')); const gate=new control.ReplyGate(root,'fixture');
  try {
    control.atomic(gate.file,{enabled:false,epoch:1}); let sent=0;
    const api=wrapStudioApi(gate,Object.freeze({ getUpdates:async()=>({msgs:[]}),sendText:async()=>{sent++;} }));
    assert.deepEqual(await api.getUpdates(),{msgs:[]}); await assert.rejects(api.sendText({text:'old draft'})); assert.equal(sent,0);
    assert.equal(wrapStudioApi(gate,api),api);
  }finally{gate.close();fs.rmSync(root,{recursive:true,force:true});}
});
test('paused incoming and account replies become a fresh assessment that may choose silence', async () => {
  const f=await fixture(async(_id,prompt)=>JSON.stringify(prompt).includes('OWNER_ALREADY_DONE')?'[STUDIO_NO_REPLY]':'should not be used');
  try {
    await f.bridge.accept(message('peer-1','Can you help with this?'));
    await f.bridge.accept(message('self-1','OWNER_ALREADY_DONE',{message_type:2,from_user_id:'bot-user',to_user_id:'owner-user'}));
    assert.equal(f.calls.prompts.length,0);assert.equal(f.calls.sent.length,0);
    f.set(true,1);await eventually(()=>f.calls.prompts.length===1);await f.gate.transition;
    assert.match(JSON.stringify(f.calls.prompts[0]),/OWNER_ALREADY_DONE/);assert.equal(f.calls.sent.length,0);assert.equal(f.gate.pending().length,0);
  }finally{await f.close();}
});
test('owner takeover stops the owned in-progress ask while the bridge remains available', async () => {
  const f=await fixture(async(_id,_prompt,options)=>new Promise((resolve,reject)=>{ options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}); }));
  try {
    f.set(true,1);await eventually(()=>f.gate.appliedEpoch===1);
    const pending=f.bridge.accept(message('peer-live','unfinished synthetic request')).catch(()=>{});
    await eventually(()=>f.calls.prompts.length===1);f.set(false,2);
    await eventually(()=>f.gate.appliedEpoch===2);await pending;
    assert.equal(f.calls.stopped,1);assert.equal(f.calls.sent.length,0);
    await f.bridge.accept(message('peer-during-pause','new context during manual control'));
    assert.ok(f.gate.records('p2p:owner-user').some(row=>row.text.includes('during manual control')));
  }finally{await f.close();}
});
test('an unresolved conversation is reassessed and may send one fresh reply after resume', async () => {
  const f=await fixture(async()=> 'fresh synthetic answer after review');
  try {
    await f.bridge.accept(message('peer-unresolved','An unfinished synthetic request'));
    assert.equal(f.calls.sent.length,0);
    f.set(true,1);await eventually(()=>f.calls.prompts.length===1);await f.gate.transition;
    assert.equal(f.calls.sent.length,1);assert.equal(f.calls.sent[0].text,'fresh synthetic answer after review');
    assert.equal(f.gate.pending().length,0);
  }finally{await f.close();}
});
