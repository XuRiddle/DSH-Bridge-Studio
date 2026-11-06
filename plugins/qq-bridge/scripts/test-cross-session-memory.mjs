// 跨会话记忆的隔离矩阵回归。
//
// 这个文件存在的唯一理由：跨会话记忆一旦判错作用域，私聊内容就会流进群聊，
// 而它是"注入到每条消息"的，影响面比会话内记忆大得多。所以安全边界
// （memoryVisibleTo / memoryWriteAllowed）必须被直接断言，而不是靠人工点控制台。
//
// 全部离屏执行：bridgeHarness 在系统临时目录里跑真实 bridge.js，
// 不读生产 config.json、不连 QQ、不碰 state/。
import assert from 'node:assert/strict';
import http from 'node:http';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const OWNER = '123';
// harness 的 allow.private 固定为 ['123']，所以"普通私聊"必须用白名单内的号码，
// 否则会在模式/白名单门槛处先吃 403，测不到作用域逻辑本身。
const STRANGER = '321';
const GROUP_A = '111222333';
const GROUP_B = '444555666';

// harness 的默认白名单只有 private:['123'] / groups:['456']，而端点会先过
// v2SessionAllowed（模式 + 白名单）。这里把测试用到的会话都显式放进白名单，
// 否则测到的是白名单门槛而不是作用域逻辑。
const ALLOW = { private: [OWNER, STRANGER], groups: [GROUP_A, GROUP_B] };

const MEMORY_ON = { allow: ALLOW, socialV2: { memoryGlobal: { enabled: true, injectMax: 8, injectMaxChars: 800 } } };

async function test(name, run) {
  const h = await bridgeHarness({ config: MEMORY_ON });
  try {
    await run(h);
    console.log(`ok - ${name}`);
  } finally {
    await h.close();
  }
}

/** 往测试实例的记忆库里塞条目（push 保持同一个数组引用，桥接内部看到的是同一份）。 */
function seed(h, entries) {
  h.getMemoryEntries().length = 0;
  h.getMemoryEntries().push(...entries);
  return h.getMemoryEntries();
}

function entry(scope, scopeId, status = 'confirmed', extra = {}) {
  return {
    id: `mem_${scope}_${scopeId || 'x'}`,
    scope,
    scopeId,
    text: `${scope} 记忆 ${scopeId || ''}`.trim(),
    status,
    origin: { key: 'group:x', messageId: '1', by: '某人', at: 1 },
    audience: [],
    createdAt: 1,
    updatedAt: 1,
    hitCount: 0,
    lastHitAt: 0,
    reviewedBy: '',
    reviewedAt: 0,
    ...extra,
  };
}

const ownerCfg = { ownerQQ: OWNER };

// ── 可见性：铁律 ────────────────────────────────────────────────────────────

await test('person 记忆在群内永远不可见（哪怕当事人就在群里）', async (h) => {
  const e = entry('person', STRANGER);
  assert.equal(h.memoryVisibleTo(ownerCfg, e, `group:${GROUP_A}`), false);
  assert.equal(h.memoryVisibleTo(ownerCfg, e, `private:${STRANGER}`), true);
  assert.equal(h.memoryVisibleTo(ownerCfg, e, `private:${OWNER}`), false, '别人的 person 记忆不该进我的私聊');
});

await test('group 记忆默认不进私聊，除非该私聊对象在可见名单里', async (h) => {
  const e = entry('group', GROUP_A, 'confirmed');
  assert.equal(h.memoryVisibleTo(ownerCfg, e, `group:${GROUP_A}`), true);
  assert.equal(h.memoryVisibleTo(ownerCfg, e, `group:${GROUP_B}`), false, '别的群看不到');
  assert.equal(h.memoryVisibleTo(ownerCfg, e, `private:${STRANGER}`), false, '不在 audience 里就不放行');
  const withAudience = entry('group', GROUP_A, 'confirmed', { audience: [STRANGER] });
  assert.equal(h.memoryVisibleTo(ownerCfg, withAudience, `private:${STRANGER}`), true);
  assert.equal(h.memoryVisibleTo(ownerCfg, withAudience, `private:${OWNER}`), false, '只放行名单内的那个人');
});

await test('admin 记忆只在管理员私聊可见', async (h) => {
  const e = entry('admin', '');
  assert.equal(h.memoryVisibleTo(ownerCfg, e, `private:${OWNER}`), true);
  assert.equal(h.memoryVisibleTo(ownerCfg, e, `private:${STRANGER}`), false);
  assert.equal(h.memoryVisibleTo(ownerCfg, e, `group:${GROUP_A}`), false);
  // 未配置 ownerQQ 时不得放行（fail-closed）
  assert.equal(h.memoryVisibleTo({ ownerQQ: null }, e, `private:${OWNER}`), false);
});

await test('global 记忆对所有会话可见', async (h) => {
  const e = entry('global', '');
  for (const key of [`group:${GROUP_A}`, `private:${OWNER}`, `private:${STRANGER}`]) {
    assert.equal(h.memoryVisibleTo(ownerCfg, e, key), true, key);
  }
});

await test('非法的会话 key / 未知作用域一律不可见', async (h) => {
  assert.equal(h.memoryVisibleTo(ownerCfg, entry('global', ''), 'garbage'), false);
  assert.equal(h.memoryVisibleTo(ownerCfg, entry('weird', ''), `group:${GROUP_A}`), false);
});

// ── 写入权限矩阵 ────────────────────────────────────────────────────────────

await test('群聊不能写 admin，且 group 只能写本群', async (h) => {
  const asGroup = `group:${GROUP_A}`;
  assert.match(h.memoryWriteAllowed(ownerCfg, asGroup, 'admin', '', []), /管理员私聊/);
  assert.equal(h.memoryWriteAllowed(ownerCfg, asGroup, 'global', '', []), null);
  assert.equal(h.memoryWriteAllowed(ownerCfg, asGroup, 'group', GROUP_A, []), null);
  assert.match(h.memoryWriteAllowed(ownerCfg, asGroup, 'group', GROUP_B, []), /本群/);
});

await test('群聊写 person 时当事人必须在群里', async (h) => {
  const asGroup = `group:${GROUP_A}`;
  assert.match(h.memoryWriteAllowed(ownerCfg, asGroup, 'person', STRANGER, []), /本群内/);
  assert.equal(h.memoryWriteAllowed(ownerCfg, asGroup, 'person', STRANGER, [STRANGER]), null);
});

await test('普通私聊只能为本人写 person，且不能写 admin', async (h) => {
  const asStranger = `private:${STRANGER}`;
  assert.match(h.memoryWriteAllowed(ownerCfg, asStranger, 'admin', '', []), /管理员私聊/);
  assert.match(h.memoryWriteAllowed(ownerCfg, asStranger, 'person', OWNER, []), /只能为本人/);
  assert.equal(h.memoryWriteAllowed(ownerCfg, asStranger, 'person', STRANGER, []), null);
});

await test('管理员私聊可以写全部四种作用域', async (h) => {
  const asOwner = `private:${OWNER}`;
  // 管理员私聊写 group 记忆时同样要求"你确实在该群"：管理员可能管着多个群，
  // 不能凭空给一个自己不在的群写记忆。这里先把管理员记进该群。
  h.getMemberGroups()[OWNER] = [GROUP_A];
  for (const scope of ['global', 'admin', 'group', 'person']) {
    const id = scope === 'group' ? GROUP_A : scope === 'person' ? STRANGER : '';
    assert.equal(h.memoryWriteAllowed(ownerCfg, asOwner, scope, id, []), null, scope);
  }
  // 不在其中的群仍然拒绝
  assert.match(h.memoryWriteAllowed(ownerCfg, asOwner, 'group', GROUP_B, []), /你不在该群中/);
});

await test('非法作用域与非法 id 被拒绝', async (h) => {
  assert.match(h.memoryWriteAllowed(ownerCfg, `group:${GROUP_A}`, 'nope', '', []), /作用域/);
  assert.match(h.memoryWriteAllowed(ownerCfg, `group:${GROUP_A}`, 'group', 'abc', []), /合法的群号/);
  assert.match(h.memoryWriteAllowed(ownerCfg, `group:${GROUP_A}`, 'person', '', []), /合法的 QQ 号/);
});

// ── 注入 ────────────────────────────────────────────────────────────────────

await test('只有 confirmed 的记忆会被注入，pending 一律不进上下文', async (h) => {
  seed(h, [
    entry('global', '', 'confirmed'),
    entry('person', STRANGER, 'pending'),
    entry('group', GROUP_A, 'rejected'),
  ]);
  // 用 harness 里那份真实融合配置（含 socialV2.memoryGlobal.enabled），
  // 而不是"只有 ownerQQ"的裸对象 —— 后者 inject 开关是关的，必然空串。
  const text = h.formatMemoryContext(h.cfg, `private:${STRANGER}`);
  assert.match(text, /global 记忆/, '确认过的应当注入');
  assert.doesNotMatch(text, /person 记忆/, '待确认不得注入');
  assert.doesNotMatch(text, /group 记忆/, '已拒绝不得注入');
});

await test('关闭开关后完全不注入', async (h) => {
  seed(h, [entry('global', '', 'confirmed')]);
  assert.equal(h.formatMemoryContext({ ownerQQ: OWNER, socialV2: { memoryGlobal: { enabled: false } } }, `private:${OWNER}`), '');
});

await test('注入条数上限生效', async (h) => {
  seed(h, Array.from({ length: 20 }, (_, i) => entry('global', '', 'confirmed', { id: `mem_g${i}`, text: `第 ${i} 条全局记忆` })));
  const cfg = { ownerQQ: OWNER, socialV2: { memoryGlobal: { enabled: true, injectMax: 3, injectMaxChars: 8000 } } };
  const lines = h.formatMemoryContext(cfg, `private:${OWNER}`).split('\n').filter((l) => l.startsWith('- '));
  assert.equal(lines.length, 3);
});

await test('注入字符上限生效（不是只靠条数兜底）', async (h) => {
  seed(h, Array.from({ length: 10 }, (_, i) => entry('global', '', 'confirmed', { id: `mem_long${i}`, text: 'x'.repeat(120) })));
  const cfg = { ownerQQ: OWNER, socialV2: { memoryGlobal: { enabled: true, injectMax: 20, injectMaxChars: 300 } } };
  const text = h.formatMemoryContext(cfg, `private:${OWNER}`);
  assert.ok(text.length > 0);
  assert.ok(text.length < 700, `注入文本应被字符额度压住，实际 ${text.length}`);
});

await test('特异作用域优先于全局（额度紧张时先保私密/本群记忆）', async (h) => {
  seed(h, [
    entry('global', '', 'confirmed', { id: 'mem_glob', text: '全局的事' }),
    entry('person', STRANGER, 'confirmed', { id: 'mem_person', text: '关于你的事' }),
  ]);
  const cfg = { ownerQQ: OWNER, socialV2: { memoryGlobal: { enabled: true, injectMax: 1, injectMaxChars: 800 } } };
  const text = h.formatMemoryContext(cfg, `private:${STRANGER}`);
  assert.match(text, /关于你的事/);
  assert.doesNotMatch(text, /全局的事/);
});

await test('群会话的注入里绝不出现 person 记忆（端到端串一遍可见性）', async (h) => {
  seed(h, [
    entry('global', '', 'confirmed', { id: 'mem_g', text: '公开设定' }),
    entry('person', OWNER, 'confirmed', { id: 'mem_owner_private', text: '主人的私事' }),
    entry('person', STRANGER, 'confirmed', { id: 'mem_stranger_private', text: '某人的私事' }),
    entry('group', GROUP_A, 'confirmed', { id: 'mem_ga', text: '本群约定' }),
    entry('group', GROUP_B, 'confirmed', { id: 'mem_gb', text: '他群约定' }),
  ]);
  const text = h.formatMemoryContext(h.cfg, `group:${GROUP_A}`);
  assert.match(text, /公开设定/);
  assert.match(text, /本群约定/);
  assert.doesNotMatch(text, /主人的私事/, 'person 记忆泄进群聊是最严重的一类错误');
  assert.doesNotMatch(text, /某人的私事/);
  assert.doesNotMatch(text, /他群约定/, '别的群的记忆不该串群');
});

// ── 自动批准（当事人在自己私聊里写的 person 记忆）──────────────────────────

/** 起控制台并 GET 一个带 agent 令牌的请求，返回 { status, body }。 */
async function getJson(h, path, token) {
  const server = h.startConsoleServer();
  try {
    if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
    return await new Promise((resolve, reject) => {
      const request = http.request({
        host: '127.0.0.1',
        port: server.address().port,
        path,
        method: 'GET',
        // 控制台令牌走请求头，避免和 path 里已有的查询串拼接出错
        headers: {
          'x-console-token': 'fixture-console-token',
          ...(token ? { 'x-agent-token': token } : {}),
        },
      }, (response) => {
        const chunks = [];
        response.on('data', (c) => chunks.push(c));
        response.on('end', () => {
          let parsed = null;
          try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
          resolve({ status: response.statusCode, body: parsed });
        });
      });
      request.on('error', reject);
      request.setTimeout(3000, () => request.destroy(new Error('request hung')));
      request.end();
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

/** 起控制台并 POST 一个带 agent 令牌的请求，返回 { status, body }。
 *  timeoutMs 供 /wait 这类"会真的阻塞"的端点用，默认 3s。 */
async function postJson(h, path, body, token, timeoutMs = 3000) {
  const server = h.startConsoleServer();
  try {
    if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
    return await new Promise((resolve, reject) => {
      const request = http.request({
        host: '127.0.0.1',
        port: server.address().port,
        path: `${path}?token=fixture-console-token`,
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { 'x-agent-token': token } : {}) },
      }, (response) => {
        const chunks = [];
        response.on('data', (c) => chunks.push(c));
        response.on('end', () => {
          let parsed = null;
          try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
          resolve({ status: response.statusCode, body: parsed });
        });
      });
      request.on('error', reject);
      request.setTimeout(timeoutMs, () => request.destroy(new Error('request hung')));
      request.end(JSON.stringify(body));
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function withHarness(config, run) {
  const h = await bridgeHarness({ config: { allow: ALLOW, ...config } });
  // 跨会话记忆的端点属于二代仿真面（与其它 /api/socialV2/* 一样受模式门槛约束），
  // 而 harness 的默认模式是 chat，不切过去会一律 403。
  h.setMode('reserved2');
  assert.equal(h.getMode(), 'reserved2', 'harness 模式切换应生效');
  try { await run(h); } finally { await h.close(); }
}

await withHarness(
  { socialV2: { memoryGlobal: { enabled: true, autoApprovePerson: true } } },
  async (h) => {
    const me = `private:${STRANGER}`;
    const token = h.getSocialV2State(me).agentToken;
    const res = await postJson(h, '/api/socialV2/memory-global/append',
      { key: me, scope: 'person', scopeId: STRANGER, text: '本人私聊里写的个人记忆' }, token);
    assert.equal(res.status, 200, `服务端返回：${JSON.stringify(res.body)}`);
    assert.equal(res.body.autoApproved, true);
    assert.equal(res.body.entry.status, 'confirmed');
    assert.equal(res.body.entry.reviewedBy, 'auto:person-self');
    // 免审之后必须真的能被注入（否则"自动批准"只是换了个状态名）
    assert.match(h.formatMemoryContext(h.cfg, me), /本人私聊里写的个人记忆/);
    console.log('ok - 开关开启时，本人私聊写的 person 记忆自动生效');
  },
);

await withHarness(
  { socialV2: { memoryGlobal: { enabled: true, autoApprovePerson: true } } },
  async (h) => {
    const group = `group:${GROUP_A}`;
    const token = h.getSocialV2State(group).agentToken;
    h.getMemberGroups()[STRANGER] = [GROUP_A];
    // 群内写的 person 记忆仍然必须人工确认：它会被带进那个人的私聊，
    // 等于"代替别人记录他的事"，不能由 AI 单方面转正。
    const res = await postJson(h, '/api/socialV2/memory-global/append',
      { key: group, scope: 'person', scopeId: STRANGER, text: '群里关于某人的记忆', audience: [STRANGER] }, token);
    assert.equal(res.status, 200);
    assert.equal(res.body.autoApproved, false);
    assert.equal(res.body.entry.status, 'pending');
    assert.equal(h.formatMemoryContext(h.cfg, `private:${STRANGER}`), '', '待确认的不得注入');
    console.log('ok - 群内写的 person 记忆仍留在待确认队列');
  },
);

await withHarness(
  { socialV2: { memoryGlobal: { enabled: true, autoApprovePerson: false } } },
  async (h) => {
    const me = `private:${STRANGER}`;
    const token = h.getSocialV2State(me).agentToken;
    const res = await postJson(h, '/api/socialV2/memory-global/append',
      { key: me, scope: 'person', scopeId: STRANGER, text: '默认关闭时的个人记忆' }, token);
    assert.equal(res.body.autoApproved, false);
    assert.equal(res.body.entry.status, 'pending');
    console.log('ok - 开关默认关闭，person 记忆仍需人工确认');
  },
);

await withHarness(
  { socialV2: { memoryGlobal: { enabled: true, autoApprovePerson: true } } },
  async (h) => {
    // 自动批准只针对 person；global/group 一律走候选池。
    const group = `group:${GROUP_A}`;
    const token = h.getSocialV2State(group).agentToken;
    const globalRes = await postJson(h, '/api/socialV2/memory-global/append',
      { key: group, scope: 'global', text: '全局记忆不应被自动批准' }, token);
    assert.equal(globalRes.body.autoApproved, false);
    assert.equal(globalRes.body.entry.status, 'pending');
    const groupRes = await postJson(h, '/api/socialV2/memory-global/append',
      { key: group, scope: 'group', scopeId: GROUP_A, text: '本群记忆不应被自动批准' }, token);
    assert.equal(groupRes.body.autoApproved, false);
    assert.equal(groupRes.body.entry.status, 'pending');
    console.log('ok - 自动批准不外溢到 global/group 作用域');
  },
);

await withHarness(
  { socialV2: { memoryGlobal: { enabled: true } } },
  async (h) => {
    const me = `private:${STRANGER}`;
    const token = h.getSocialV2State(me).agentToken;
    const added = await postJson(h, '/api/socialV2/memory-global/append',
      { key: me, scope: 'person', scopeId: STRANGER, text: '原始措辞有点含糊' }, token);
    assert.equal(added.status, 200);
    const id = added.body.entry.id;
    // 管理员在控制台改措辞（editMemoryEntry 走的就是这个端点）。
    const edited = await postJson(h, '/api/socialV2/memory-global/review',
      { id, status: added.body.entry.status, text: '改清楚之后的措辞' });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.entry.text, '改清楚之后的措辞');
    assert.equal(edited.body.entry.status, 'pending', '编辑不应顺手改变审核状态');
    // 确认后，注入的必须是编辑后的文本，而不是原文
    const again = await postJson(h, '/api/socialV2/memory-global/review', { id, status: 'confirmed' });
    assert.equal(again.status, 200);
    const text = h.formatMemoryContext(h.cfg, me);
    assert.match(text, /改清楚之后的措辞/);
    assert.doesNotMatch(text, /原始措辞有点含糊/);
    // 超长文本被截断到 300 字上限
    const long = await postJson(h, '/api/socialV2/memory-global/review', { id, status: 'confirmed', text: 'x'.repeat(500) });
    assert.equal(long.body.entry.text.length, 300);
    console.log('ok - 编辑记忆：改写生效、状态不被顺手改变、超长被截断');
  },
);

// ── 繁忙暂存队列（补发机制）────────────────────────────────────────────────
// 这批断言直接对应"消息被静默吞掉"的三个根因：取出即丢、FIFO 卡队首、无过期。
// 复现手段：用 socialV2.enabled=false 让 scheduleWakeV2 走"直接返回 false"的分支，
// 从而在不模拟事件流的前提下，真实地测到"补发被挡"这条路径。

await withHarness(
  { socialV2: { enabled: false } },
  async (h) => {
    const st = h.getSocialV2State(`private:${STRANGER}`);
    st.pendingWakeReasons = [];
    // 被挡时回队、计数递增，且不丢条目
    assert.equal(h.pushPendingWakeReason(st, 'atMention', 10), true);
    const taken = h.takePendingWakeReason(st);
    assert.equal(taken.reason, 'atMention');
    assert.equal(h.requeuePendingWakeReason(st, taken, 0), true);
    assert.equal(st.pendingWakeReasons.length, 1, '被挡后必须回队，不能丢');
    assert.equal(st.pendingWakeReasons[0].attempts, 1);
    // 反复被挡（每次都先取出再回队，与真实补发路径一致）→ 达上限才放弃。
    // 上限本身不写死：它决定"能容忍多长的 AI 回合"，改这个常量时测试应随之通过。
    const MAX_ATTEMPTS = 12;
    let attempts = 1;
    let keptNow = true;
    while (keptNow && attempts < MAX_ATTEMPTS + 2) {
      const again = h.takePendingWakeReason(st);
      assert.ok(again, '重试期间条目必须还在队列里（不能丢）');
      keptNow = h.requeuePendingWakeReason(st, again, 0);
      attempts += 1;
    }
    assert.equal(keptNow, false, 'attempts 达上限应放弃');
    assert.equal(st.pendingWakeReasons.length, 0);
    assert.ok(attempts >= MAX_ATTEMPTS, `应能容忍至少 ${MAX_ATTEMPTS} 次重试，实际 ${attempts}`);
    console.log('ok - 补发被挡会回队并计次，达上限才放弃（不再取出即丢）');
  },
);

await withHarness(
  { socialV2: { enabled: false } },
  async (h) => {
    const st = h.getSocialV2State(`private:${STRANGER}`);
    st.pendingWakeReasons = [];
    h.pushPendingWakeReason(st, 'atMention', 1);
    h.pushPendingWakeReason(st, 'private', 2);
    for (const r of st.pendingWakeReasons) r.at = Date.now() - 11 * 60 * 1000;
    assert.equal(h.takePendingWakeReason(st), null, '全部过期时应无合格条目');
    assert.equal(st.pendingWakeReasons.length, 0, '过期条目应被清理');
    h.pushPendingWakeReason(st, 'question', 7);
    h.pushPendingWakeReason(st, 'question', 7);
    assert.equal(st.pendingWakeReasons.length, 1, '同因同水位应去重');
    console.log('ok - 过期条目被清理、同因同水位去重');
  },
);

await withHarness(
  { socialV2: { enabled: false } },
  async (h) => {
    const st = h.getSocialV2State(`private:${STRANGER}`);
    st.pendingWakeReasons = [];
    // 按 WAKE_PRIORITY 取：private(100) > atMention(90) > anyMessage(50)。
    // 关键是"优先级决定顺序"，而不是入队顺序（旧实现是纯 FIFO）。
    h.pushPendingWakeReason(st, 'anyMessage', 1);
    h.pushPendingWakeReason(st, 'atMention', 2);
    h.pushPendingWakeReason(st, 'private', 3);
    assert.equal(h.takePendingWakeReason(st).reason, 'private', '优先级最高者先补');
    assert.equal(h.takePendingWakeReason(st).reason, 'atMention', '其次 atMention');
    assert.equal(h.takePendingWakeReason(st).reason, 'anyMessage', '最后才是低优先级');
    console.log('ok - 补发按唤醒优先级挑选（低优先级不会因先入队而抢先补发）');
  },
);

await withHarness(
  { socialV2: { enabled: false } },
  async (h) => {
    const st = h.getSocialV2State(`private:${STRANGER}`);
    st.pendingWakeReasons = [];
    h.pushPendingWakeReason(st, 'atMention', 1);
    const a = h.takePendingWakeReason(st);
    h.requeuePendingWakeReason(st, a, 60000);
    assert.equal(h.takePendingWakeReason(st), null, '回队等待期内不应立即重试');
    console.log('ok - 回队后需等过重试时间，避免活锁');
  },
);

await withHarness(
  { socialV2: { enabled: false } },
  async (h) => {
    const st = h.getSocialV2State(`private:${STRANGER}`);
    st.pendingWakeReasons = [];
    for (let i = 0; i < 30; i += 1) h.pushPendingWakeReason(st, `keyword:${i}`, i);
    assert.equal(st.pendingWakeReasons.length, 20);
    assert.equal(st.pendingWakeReasons[st.pendingWakeReasons.length - 1].seq, 29, '应保留最新的');
    console.log('ok - 暂存队列有界（20 条），洪峰下丢最旧');
  },
);

await withHarness(
  { socialV2: { enabled: false } },
  async (h) => {
    const key = `private:${STRANGER}`;
    const st = h.getSocialV2State(key);
    st.pendingWakeReasons = [];
    st.pendingWakeTimerAt = Date.now() - 90_000;
    st.pendingWakeTimer = setTimeout(() => {}, 60_000);
    const reason = h.conversationBusyReasonV2(key, st);
    assert.equal(reason.code, 'pendingWakeTimer');
    assert.ok(reason.sinceMs >= 60_000, `应带上已持续时长，实际 ${reason.sinceMs}`);
    assert.match(h.busyReasonLabel(reason), /合并窗口/);
    assert.match(h.busyReasonLabel(reason), /min/);
    clearTimeout(st.pendingWakeTimer);
    st.pendingWakeTimer = null;
    assert.equal(typeof h.busyReasonLabel(null), 'string');
    assert.equal(typeof h.busyReasonLabel({ code: 'nope' }), 'string');
    assert.equal(typeof h.busyReasonLabel({ code: 'turnInFlight', sinceMs: -5 }), 'string');
    console.log('ok - 繁忙原因带具体来源与时长，且异常输入不抛错');
  },
);

await withHarness(
  { socialV2: { enabled: false } },
  async (h) => {
    assert.equal(h.scheduleWakeV2(`private:${STRANGER}`, 'atMention'), false);
    console.log('ok - scheduleWakeV2 用返回值表达"是否真的排上了"（未启用=false）');
  },
);

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    const key = `private:${STRANGER}`;
    const st = h.getSocialV2State(key);
    st.pendingWakeReasons = [];
    if (st.pendingWakeTimer) { clearTimeout(st.pendingWakeTimer); st.pendingWakeTimer = null; }
    assert.equal(h.scheduleWakeV2(key, 'atMention'), true, '正常调度应返回 true');
    if (st.pendingWakeTimer) { clearTimeout(st.pendingWakeTimer); st.pendingWakeTimer = null; }
    console.log('ok - 正常调度返回 true');
  },
);

// ── 暂存队列的定时兜底（不依赖回合结束事件）────────────────────────────────
// 这条路径修的是实测最常见的一类滞留：消息在"AI 回合进行中"到达被暂存，
// 而 AI 干完活直接去潜水 —— 再也没有 turn/end 来触发补发，队列永久滞留。

await withHarness(
  { socialV2: { enabled: false } },
  async (h) => {
    const key = `private:${STRANGER}`;
    const st = h.getSocialV2State(key);
    st.pendingWakeReasons = [];
    // 未启用社交时不应安排兜底定时器（避免无意义定时器把进程钉住）
    h.armPendingWakeDrain(key);
    assert.equal(h.getPendingWakeDrainCount(), 0, '社交关闭时不应安排 drain 定时器');
    console.log('ok - 定时兜底：社交关闭时不安排定时器');
  },
);

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    const key = `private:${STRANGER}`;
    const st = h.getSocialV2State(key);
    st.pendingWakeReasons = [];
    if (st.pendingWakeTimer) { clearTimeout(st.pendingWakeTimer); st.pendingWakeTimer = null; }
    // 入队即安排兜底
    h.pushPendingWakeReason(st, 'private', 5);
    assert.equal(h.getPendingWakeDrainCount(), 1, '入队后应安排一次兜底');
    h.clearPendingWakeDrain(key);
    assert.equal(h.getPendingWakeDrainCount(), 0);
    console.log('ok - 定时兜底：入队即安排、可显式撤销');
  },
);

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    // drain 在"不忙"的情况下应真的把暂存的原因投出去（scheduleWakeV2 → pendingWakeTimer）
    const key = `private:${STRANGER}`;
    const st = h.getSocialV2State(key);
    st.pendingWakeReasons = [];
    st.unread = [{ seq: 9 }];
    st.lastUnreadSeq = 9;
    if (st.pendingWakeTimer) { clearTimeout(st.pendingWakeTimer); st.pendingWakeTimer = null; }
    h.pushPendingWakeReason(st, 'atMention', 9);
    h.clearPendingWakeDrain(key);
    await h.drainPendingWakeReasons(key);
    assert.equal(st.pendingWakeReasons.length, 0, 'drain 应把原因取出并投递');
    // drain 走的是"直接投递"路径（不经过 scheduleWakeV2 的合并窗口），
    // 因为 drain 自身已经隔了 WAKE_DRAIN_DELAY_MS；投递成功的标志是进入
    // "唤醒在途"集合（pendingWakeKeys），而不是 pendingWakeTimer。
    assert.equal(h.isConversationBusy(key), true, '投出后该会话应处于"唤醒在途"状态');
    assert.equal(h.getPendingWakeDrainCount(), 0, '队列清空后不再保留兜底定时器');
    console.log('ok - 定时兜底：队列非空时真的把消息推给模型（不再依赖 turn/end）');
  },
);

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    // 队列已空时 drain 不做任何事，且不留下定时器
    const key = `private:${STRANGER}`;
    const st = h.getSocialV2State(key);
    st.pendingWakeReasons = [];
    await h.drainPendingWakeReasons(key);
    assert.equal(st.pendingWakeReasons.length, 0);
    assert.equal(h.getPendingWakeDrainCount(), 0);
    console.log('ok - 定时兜底：空队列直接收工');
  },
);

// ── 让模型"看得见"暂存队列 ─────────────────────────────────────────────────
// 这是"让 AI 自己在发完消息后查看暂存"那条方案的前提：看不到队列，
// 提示词写得再清楚也没用。断言状态端点真的把积压暴露出来（含人话标签）。

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    const key = `private:${STRANGER}`;
    const token = h.getSocialV2State(key).agentToken;
    const st = h.getSocialV2State(key);
    st.pendingWakeReasons = [];
    st.pendingWakeTimer = null;
    h.pushPendingWakeReason(st, 'atMention', 7);
    const res = await getJson(h, `/api/socialV2/state?key=${encodeURIComponent(key)}`, token);
    assert.equal(res.status, 200);
    assert.equal(res.body.pendingWakeCount, 1, '状态工具必须暴露待处理数量');
    assert.ok(Array.isArray(res.body.pendingWake) && res.body.pendingWake.length === 1);
    assert.equal(res.body.pendingWake[0].reason, 'atMention');
    assert.match(String(res.body.pendingWake[0].what), /@/, '应带人话标签，模型不必自己翻译 code');
    // 队列清理后必须归零，否则模型会以为永远有积压
    st.pendingWakeReasons.length = 0;
    const res2 = await getJson(h, `/api/socialV2/state?key=${encodeURIComponent(key)}`, token);
    assert.equal(res2.body.pendingWakeCount, 0);
    console.log('ok - 状态工具暴露暂存队列（模型能自己发现"还有话没处理"）');
  },
);

// ── 管理端确认水位仍会清理对应的暂存唤醒 ───────────────────────────────────
// 模型展示回执另见 test-wait-backlog.mjs；这里保留未展示消息由管理端直接确认的兼容路径。

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    const key = `private:${STRANGER}`;
    const st = h.getSocialV2State(key);
    st.pendingWakeReasons = [];
    st.unread = [{ seq: 9 }, { seq: 10 }];
    st.lastUnreadSeq = 10;
    st.lastReadThroughSeq = 0;
    st.modelSeenSeqs = new Set();
    h.pushPendingWakeReason(st, 'private', 4);
    h.pushPendingWakeReason(st, 'private', 9);
    h.pushPendingWakeReason(st, 'atMention', 10);
    // 提交水位 8：只清理 seq <= 8 的条目，之后的必须原样保留
    h.acknowledgeMessagesV2(st, 8);
    assert.deepEqual(st.pendingWakeReasons.map((r) => r.seq), [9, 10], '水位覆盖到的条目应被清掉，之后的保留');
    // 再推到最新：队列必须整体归零（此时模型才算真的处理完这批）
    h.acknowledgeMessagesV2(st, 10);
    assert.equal(st.pendingWakeReasons.length, 0, '水位推满后队列应归零');
    console.log('ok - 管理端直接确认水位时也会清理覆盖的暂存唤醒');
  },
);

// ── collector 防卡死租约（重连重建的僵尸 collector）────────────────────────
// 复现路径：AI 在 qq_wait_for_messages(300000) 时桥接被重启 → 事件流断开清空
// collectors → 重连时 rebuildInFlightCollector 把「有 turn/start 没有 turn/end」
// 的回合重新装回 collectors → 若那个回合永远不会再发 turn/end，
// collector 永久滞留 ⇒ 会话永久繁忙（新消息只能进暂存队列），直到手动重启桥接。

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    const sid = 'session-zombie-test';
    // 模拟一段"未结束回合"的快照
    h.rebuildInFlightCollector(sid, [
      { type: 'event', event: { type: 'turn/start', data: { turn: 1 } } },
      { type: 'event', event: { type: 'assistant/message', data: { turn: 1, text: '正在说话' } } },
    ]);
    assert.equal(h.collectorStats().collectors, 1, '重建后应存在 collector');
    assert.equal(h.hasCollectorLease(sid), true, '重建出来的 collector 必须带租约（否则会永久繁忙）');
    h.refreshCollectorLease(sid); // 有事件就续租
    assert.equal(h.hasCollectorLease(sid), true);
    h.cancelCollectorLease(sid);  // turn 结束时配套撤销
    assert.equal(h.collectorStats().leases, 0, '撤销后不应残留租约');
    assert.equal(h.collectorStats().since, 0);
    console.log('ok - 重建的 collector 带租约、可续租、可撤销（僵尸 collector 会到期自愈）');
  },
);

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    const sid = 'session-zombie-2';
    h.rebuildInFlightCollector(sid, [
      { type: 'event', event: { type: 'turn/start', data: { turn: 1 } } },
    ]);
    // 事件流断开时必须一起清掉，避免旧定时器误清重连后新建的 collector
    h.clearAllCollectorLeases();
    assert.equal(h.collectorStats().leases, 0);
    assert.equal(h.collectorStats().since, 0);
    console.log('ok - 事件流断开时统一撤销 collector 租约');
  },
);

// ── qq_wait_for_messages 的积压预检 ─────────────────────────────────────────
// wait 会占满整个回合（最长 maxMs），期间 drain 尝试补发会被"繁忙"挡回；而 wait
// 原来只盯 lastUnreadSeq 有没有变大，**本轮被暂存的消息它自己看不见**。
// 现在 wait 入口先看队列：真有未处理积压就立即返回，让 AI 先把它们处理掉。

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    const key = `private:${STRANGER}`;
    const token = h.getSocialV2State(key).agentToken;
    const st = h.getSocialV2State(key);
    // 一条"本轮被暂存、尚未处理"的积压：seq 12 > 已读水位 10
    st.pendingWakeReasons = [];
    st.unread = [{ seq: 12, sender: '某人', text: '你还没回我' }];
    st.lastUnreadSeq = 12;
    st.lastReadThroughSeq = 10;
    st.waitBacklogNotifiedSeq = 0;
    h.pushPendingWakeReason(st, 'private', 12);
    const res = await postJson(h, '/api/socialV2/wait', { key, purpose: 'messages', timeoutMs: 2000 }, token, 15000);
    assert.equal(res.status, 200);
    assert.equal(res.body.backlog, true, '有未处理积压时应立即返回并标记 backlog');
    assert.equal(res.body.backlogCount, 1);
    assert.equal(res.body.waitedMs, 0, '积压预检不应真的等待');
    assert.ok(Array.isArray(res.body.newMessages) && res.body.newMessages.length === 1, '应把积压消息直接带回来，省一次查询');
    console.log('ok - wait 入口发现暂存积压时立即返回（不再把消息晾在队列里干等）');
  },
);

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    const key = `private:${STRANGER}`;
    const token = h.getSocialV2State(key).agentToken;
    const st = h.getSocialV2State(key);
    st.pendingWakeReasons = [];
    st.unread = [{ seq: 12, sender: '某人', text: '你还没回我' }];
    st.lastUnreadSeq = 12;
    st.lastReadThroughSeq = 10;
    st.waitBacklogNotifiedSeq = 0;
    h.pushPendingWakeReason(st, 'private', 12);
    const first = await postJson(h, '/api/socialV2/wait', { key, purpose: 'messages', timeoutMs: 300 }, token, 15000);
    assert.equal(first.body.backlog, true);
    // 同一 seq 第二次 wait：消息已展示并清除了唤醒意图，不应重复提前返回。
    const second = await postJson(h, '/api/socialV2/wait', { key, purpose: 'messages', timeoutMs: 300 }, token, 15000);
    assert.notEqual(second.body.backlog, true, '同一批积压只提示一次');
    assert.equal(second.body.timeout, true, '第二次应进入正常等待并在预算到后超时返回');
    // 水位推进 → 哨兵复位，下一批积压重新提示
    h.acknowledgeMessagesV2(st, 12);
    assert.equal(st.waitBacklogNotifiedSeq, 0, '水位推进后哨兵应复位');
    assert.equal(st.pendingWakeReasons.length, 0, '水位覆盖的积压应被清掉');
    console.log('ok - 已展示积压不重复打断 wait，水位推进后复位兜底哨兵');
  },
);

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    const key = `private:${STRANGER}`;
    const token = h.getSocialV2State(key).agentToken;
    const st = h.getSocialV2State(key);
    // 队列条目都已被已读水位覆盖：不是真积压，不该提前返回
    st.pendingWakeReasons = [];
    st.unread = [];
    st.lastUnreadSeq = 12;
    st.lastReadThroughSeq = 12;
    st.waitBacklogNotifiedSeq = 0;
    h.pushPendingWakeReason(st, 'private', 8);
    const res = await postJson(h, '/api/socialV2/wait', { key, purpose: 'messages', timeoutMs: 300 }, token, 15000);
    assert.notEqual(res.body.backlog, true, '已读水位覆盖的残留条目不应被当成积压');
    console.log('ok - 已读的残留条目不会误触发积压预检');
  },
);

// ── 主动机会（proactive）的可观测性与开关 ───────────────────────────────────
// 原先只有 setTimeout 句柄，外界完全读不到"下次什么时候检查"，也没有 per-会话开关。
// 控制台「主动唤醒」页就建立在这两个能力上。

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    const key = `private:${STRANGER}`;
    const token = h.getSocialV2State(key).agentToken;
    const st = h.getSocialV2State(key);
    st.proactiveDisabled = false;
    h.cancelProactiveCheckV2(key);
    h.scheduleProactiveCheckV2(key);
    assert.ok(Number(st.proactiveNextAt) > 0, '安排后应记录下次检查时刻（原先完全读不到）');

    const s1 = await getJson(h, `/api/socialV2/state?key=${encodeURIComponent(key)}`, token);
    assert.equal(s1.status, 200);
    assert.ok(s1.body.proactive, '状态端点必须暴露 proactive');
    assert.ok(Number(s1.body.proactive.nextCheckInMs) > 0, '应给出剩余毫秒');
    assert.equal(typeof s1.body.proactive.probability, 'number', '应给出当次生效概率');

    // 关闭：倒计时必须归零，否则页面会显示一个并不存在的检查
    const off = await postJson(h, '/api/socialV2/proactive', { key, action: 'disable' });
    assert.equal(off.status, 200);
    assert.equal(off.body.sessionDisabled, true);
    assert.equal(Number(st.proactiveNextAt), 0, '关闭后倒计时应归零');
    const s2 = await getJson(h, `/api/socialV2/state?key=${encodeURIComponent(key)}`, token);
    assert.equal(s2.body.proactive.sessionDisabled, true);
    assert.equal(s2.body.proactive.nextCheckInMs, null);
    assert.equal(s2.body.proactive.enabled, false);

    // 重新开启后应重新安排
    const on = await postJson(h, '/api/socialV2/proactive', { key, action: 'enable' });
    assert.equal(on.status, 200);
    assert.equal(on.body.sessionDisabled, false);
    assert.ok(Number(st.proactiveNextAt) > 0, '重新开启后应重新安排');
    h.cancelProactiveCheckV2(key);
    console.log('ok - 主动机会：倒计时可见、开关即时生效且会重排');
  },
);

await withHarness(
  { socialV2: { enabled: true } },
  async (h) => {
    const key = `private:${STRANGER}`;
    const st = h.getSocialV2State(key);
    // 生效概率要随加权变化：刚说过话会明显低于基础值
    const p = { probability: 0.5 };
    const base = h.computeProactiveProbabilityV2(st, p);
    assert.ok(base > 0 && base <= 1);
    st.lastAiReplyAt = Date.now();
    const afterReply = h.computeProactiveProbabilityV2(st, p);
    assert.ok(afterReply < base, '刚说过话应将生效概率打折');
    // 该接口只给控制台：AI 不该能改自己的主动机会
    const denied = await postJson(h, '/api/socialV2/proactive', { key, action: 'disable' }, st.agentToken);
    assert.equal(denied.status, 403, 'agent 令牌不得操作主动机会');
    console.log('ok - 主动机会：生效概率含加权、AI 无权改动');
  },
);

console.log('\n跨会话记忆隔离矩阵：全部通过');
