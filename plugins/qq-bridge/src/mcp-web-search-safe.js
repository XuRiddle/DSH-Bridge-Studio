// 安全版 Web Search / Fetch MCP server（stdio）。由 DSH 的 MCP 客户端 spawn。
//
// 安全设计：
// - 只暴露只读工具 `web_search` 与 `web_fetch`：查网络用语/梗/黑话、抓取网页正文。
// - 不暴露任何本地文件、命令执行、写操作。
// - 查询词做基础清洗：去 CQ 码、控制字符、超长截断。
// - `web_fetch` 仅允许 http/https：
//   - 禁止 URL 内嵌凭据；
//   - 禁止 localhost / .local / 私有 IP / 环回 / 链路本地 / CGNAT 等内网地址；
//   - 域名会先做 DNS 解析并检查全部解析结果，避免解析到内网；
//   - 手动跟随重定向，每一跳都重新校验；
//   - 响应体按字节流限量读取，避免超大响应拖垮进程。
// - 搜索结果/抓取结果仅作为“候选解释”，最终是否入库仍由控制台人工确认。
import { safeFetch } from './safe-fetch.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

function sanitizeQuery(query) {
  return String(query ?? '')
    // 去掉 CQ 码（[CQ:xxx]）
    .replace(/\[CQ:[^\]]*\]/gi, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function decodeHtml(s) {
  return String(s ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// 检索用的"主题词"：去空白、去时间词、去停用词后剩下的东西。
// 实测动机：查询「2026年10月 CS2 赛事 IEM BLAST PGL 比赛」有时会被 Bing 带偏到
// 时间/年份意图，整页返回「2026 节假日」「2026年_百度百科」这类与主题无关的结果。
// 这不是本地代码能修的（同一查询两次跑出不同结果），但可以让模型知道"这批结果不可信"。
const TIME_WORD_RE = /^(?:\d{1,4}[年.\-/]?|\d{1,2}月(?:\d{1,2}日)?|今天|今日|明天|昨日|昨天|最近|最新|现在|当前|本周|上周|下周|本月|上月|下月|今年|去年|明年|第[一二三四]季度)$/;
const QUERY_STOPWORDS = new Set(['比赛', '赛程', '赛事', '结果', '情况', '推荐', '怎么', '如何', '什么', '多少', '哪个', '哪些', '时间', '安排', '介绍', '相关', '问题', '信息']);
const ANSWER_TIME_RE = /\b(?:19|20)\d{2}\b\s*年|\d{1,2}\s*月\s*\d{1,2}\s*日/;
// 查询本身就关于时间（节假日/日历/日期…）：这时返回时间类页面是正常的，不该告警。
const TIME_TOPIC_RE = /节假日|假期|放假|调休|日历|日程|日期|时间表|几点|什么时候/;

/** 从查询里抽出真正的主题词（英文/数字整词 + 长度≥2 的中文片段，再滤掉时间词与停用词）。 */
function queryTermsOf(query) {
  const terms = [];
  for (const part of String(query ?? '').split(/\s+/)) {
    const p = part.trim();
    if (!p) continue;
    if (TIME_WORD_RE.test(p)) continue;
    // 含年月日等时间成分的片段（如「2026年10月」）里不要再拆出纯数字：
    // 那只是时间信息，当作"主题词"会让提示读起来像废话（实测会抽出 2026 / 10）。
    const timeLikePart = /[年月日]/.test(p);
    for (const w of p.match(/[A-Za-z0-9][A-Za-z0-9.+-]*|[\u4e00-\u9fa5]{2,}/g) || []) {
      if (TIME_WORD_RE.test(w) || QUERY_STOPWORDS.has(w)) continue;
      if (timeLikePart && /^\d+$/.test(w)) continue;
      if (!terms.includes(w)) terms.push(w);
    }
  }
  return terms;
}

/**
 * 结果相关性自检：判断这批搜索结果值不值得信。
 * 只在**明确可疑**时返回提示（宁可漏报也不误伤），理由写进提示里让模型自己决定是否换词重试。
 */
function buildRelevanceWarning(query, results) {
  try {
    const terms = queryTermsOf(query);
    if (!terms.length) return '';                    // 查询本身没有可判定的主题词
    // 主题词只有纯数字（年份等）时没有实质主题；而查询里含"节假日/日历/日期"
    // 这类词时，它本来就是时间类查询，返回时间类页面是正常的 —— 都不该告警。
    if (terms.every((t) => /^\d+$/.test(t))) return '';
    if (TIME_TOPIC_RE.test(query)) return '';
    const titleText = results.map((r) => `${r.title} ${r.snippet}`).join(' ');
    const hits = terms.filter((t) => titleText.toLowerCase().includes(t.toLowerCase()));
    // 1) 一个主题词都没命中：整批结果与查询主题无关（最典型就是被年份/日期意图带走）
    if (terms.length >= 2 && hits.length === 0) {
      const answerTimes = results.filter((r) => ANSWER_TIME_RE.test(r.title)).length;
      const timeHint = answerTimes >= 2
        ? '这次返回的多是时间/日期类页面（可能被查询里的年月带偏了）。'
        : '';
      return `${timeHint}本次结果与查询主题词（${terms.join('、')}）没有一个对上，很可能不是你想要的；`
        + '建议换关键词重试：去掉年份/月份这类时间词，或用更短更具体的关键词（例如只留主体名 + 赛事/比赛）。';
    }
    // 2) 结果明显是时间类页面、而查询的主题词命中太少
    const looksTimeIntent = results.length >= 2
      && results.filter((r) => ANSWER_TIME_RE.test(r.title)).length >= Math.ceil(results.length / 2);
    if (looksTimeIntent && hits.length < terms.length) {
      return '本次结果多为时间/日期类页面，可能与你要找的主题无关；建议去掉时间词、改用更具体的关键词再搜一次。';
    }
    return '';
  } catch {
    return '';                                       // 自检只做提示，任何异常都不该影响搜索本身
  }
}

async function bingSearch(query) {
  const url = new URL('https://cn.bing.com/search');
  url.searchParams.set('q', query);
  // 搜索也使用同一条受限传输链路，重定向必须重新校验，正文最多 512K 字符。
  const res = await safeFetch(url.toString(), 512000);
  if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`搜索服务 HTTP ${res.statusCode}`);
  const html = res.body;
  const results = [];
  const blocks = html.split('<li class="b_algo"').slice(1);
  for (const block of blocks) {
    const hrefMatch = block.match(/<a[^>]+href="(https?:\/\/[^"]+)"/i);
    if (!hrefMatch) continue;
    const urlStr = decodeHtml(hrefMatch[1]);
    const titleMatch = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const title = titleMatch ? decodeHtml(titleMatch[1]) : '';
    const snippetMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = snippetMatch ? decodeHtml(snippetMatch[1]) : '';
    if (urlStr && title) results.push({ title, url: urlStr, snippet });
    if (results.length >= 8) break;
  }
  const payload = { query, results };
  const warning = buildRelevanceWarning(query, results);
  if (warning) payload.warning = warning;
  return payload;
}

const server = new McpServer({ name: 'web-search-safe', version: '0.2.0-r3' });

// 启动时打一行到 stderr（MCP 的 stderr 会被 DSH 收进日志），便于以后判断
// "这个常驻子进程跑的是哪一版代码" —— 它只在 DSH spawn 时 import 一次，
// 改了 safe-fetch.js 后若不重启 DSH，进程仍会用旧代码。
// 注意：只用 Date/console，**不要碰 process** —— 安全回归
// （scripts/test-audit-security-mcp.mjs）会用 vm.runInNewContext 加载本文件做
// 静态检查，那个沙箱里没有 process，引用它会直接 ReferenceError 弄红安全用例。
// 进程启动时间可用 `Get-CimInstance Win32_Process` 查到，不必在这里打印。
console.error(`[web-search-safe] started at=${new Date().toISOString()}`);

server.tool(
  'web_search',
  '只读搜索网络用语/梗/黑话的含义，返回 Bing 搜索结果（标题/URL/摘要）。仅用于理解词义，不执行任何本地操作。'
    + '注意：返回里若带 warning 字段，说明这批结果与查询主题词几乎对不上（常见于查询里含年份/月份，'
    + '被 Bing 带到时间意图），不要把这种结果当结论用，换关键词再搜：去掉时间词、或改用更短更具体的关键词（主体名 + 赛事/比赛）。',
  { query: z.string().describe('要搜索确认的网络用语/黑话/梗') },
  async ({ query }) => {
    const clean = sanitizeQuery(query);
    if (!clean) {
      return { content: [{ type: 'text', text: '查询词为空，已拒绝。' }], isError: true };
    }
    try {
      const result = await bingSearch(clean);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `搜索失败：${error?.message ?? error}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'web_fetch',
  '只读抓取 HTTP(S) 网页正文，返回纯文本/HTML 前 50000 字符。禁止访问内网/本机地址，不执行任何本地操作。',
  { url: z.string().describe('要抓取的 http(s) URL') },
  async ({ url }) => {
    try {
      const result = await safeFetch(url);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `抓取失败：${error?.message ?? error}` }],
        isError: true,
      };
    }
  }
);

await server.connect(new StdioServerTransport());
