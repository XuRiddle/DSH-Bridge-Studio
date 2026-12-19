import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { inflateRawSync, crc32 } from 'node:zlib';

export const hash = value => crypto.createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
export const json = text => JSON.parse(String(text).replace(/^\uFEFF/, ''));
const MAX_JSON = 256 * 1024 * 1024;
function textDocument(text,name,options){
  const messages=[],names=new Set();let current=null,ignored=0;
  for(const line of text.replace(/^\uFEFF/,'').split(/\r?\n/)){
    const match=/^(\d{4}[-/]\d{2}[-/]\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\s*\|\s*(.{1,120}?)[：:]\s?(.*)$/.exec(line);
    if(match){current={sender:match[2].trim(),timestamp:timestamp(match[1].replaceAll('/','-')),type:0,content:match[3]};if(!Number.isFinite(current.timestamp))throw new Error('TXT含无效日期。');messages.push(current);names.add(current.sender);}
    else if(current)current.content+='\n'+line;
    else if(line.trim())ignored++;
  }
  if(!messages.length)throw new Error('TXT需为“YYYY-MM-DD HH:mm:ss | 发送者：内容”格式；其他格式请使用JSON导出。');
  if(names.size>2)throw new Error('TXT出现超过两个署名，请改用带稳定账号ID的双人JSON导出。');
  for(const m of messages){const content=m.content.trim(),quote=m.content.indexOf('\n    ↳ 引用 ');if(quote>=0){m.content=m.content.slice(0,quote).trim();m.type=m.content==='[引用回复]'?26:25;}
    else if(/^\[(图片|image)\]$/i.test(content))m.type=1;else if(/^\[(语音|voice|audio)\]$/i.test(content))m.type=2;else if(/^\[(表情|表情包|emoji)\]$/i.test(content))m.type=5;else if(/^\[(视频|video)\]$/i.test(content))m.type=3;else if(/^\[(引用|转发)/.test(content))m.type=26;}
  return {chatlab:{version:'0.0.2'},meta:{name,platform:'text',type:'private',ownerId:options.selfId},members:[...names].map(id=>({platformId:id,accountName:id})),messages,textImport:{ignoredPreambleLines:ignored,warning:'TXT按文件署名识别身份；引用、媒体和稳定ID可能缺失，建议优先使用JSON。'}};
}
function jsonlDocument(text){
  const rows=text.replace(/^\uFEFF/,'').split(/\r?\n/).filter(l=>l.trim()).map(json),header=rows[0];
  if(header?._type!=='header'||!header.chatlab)throw new Error('独立JSONL需包含ChatLab header；QCE分片请连同manifest.json上传。');
  if(rows.slice(1).some(r=>!['member','message'].includes(r._type)))throw new Error('JSONL含未知记录类型。');
  return {...header,members:rows.filter(r=>r._type==='member'),messages:rows.filter(r=>r._type==='message')};
}
export async function within(file, roots) {
  const actual = await fsp.realpath(file);
  for (const root of roots) {
    let base; try { base = await fsp.realpath(root); } catch { continue; }
    const rel = path.relative(base, actual);
    if (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) return actual;
  }
  throw new Error('只能读取本项目已配置的聊天导出目录，文件路径越界。');
}
export function timestamp(value) {
  if (typeof value === 'number' || typeof value === 'string' && /^\d{9,16}$/.test(value)) {
    const n = Number(value); return Math.round(n < 1e12 ? n * 1000 : n);
  }
  if (typeof value !== 'string') return NaN;
  const s = value.trim().replace(' ', 'T');
  return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(s) ? s : s + '+08:00');
}
function scalarId(value) { return typeof value === 'string' || Number.isSafeInteger(value) ? String(value) : ''; }
const qqMedia = new Map([['image','image'],['face','emoji'],['emoji','emoji'],['sticker','emoji'],
  ['audio','audio'],['voice','audio'],['video','video'],['file','file']]);
const qqPlaceholder = new Map([['[图片]','image'],['[表情]','emoji'],['[表情包]','emoji'],
  ['[语音]','audio'],['[视频]','video'],['[文件]','file']]);
function qqContent(row, type) {
  if (!['text','mixed','reply'].includes(type)) return {type,text:''};
  const elements = row.content?.elements ?? row.elements ?? [];
  if (!Array.isArray(elements)) throw new Error('QQ 消息的 elements 字段格式无效，请检查原始导出。');
  // QCE may label an image or a face as "text". The flattened text can
  // include media placeholders and quoted messages, unlike the sender's
  // top-level text elements. Never use HTML or descend into reply data.
  const other = new Set();
  let text = '';
  for (const element of elements) {
    if (element?.type !== 'text') { other.add(element?.type); continue; }
    const part = element.data?.text ?? element.text?.content ?? element.content ?? element.text;
    if (typeof part === 'string') text += part;
  }
  if (type === 'reply' || other.has('reply') || other.has('quote') || row.content?.reply)
    return {type:'reply',text};
  if (other.size) {
    if (text.trim()) return {type:'mixed',text};
    const media = other.size === 1 && qqMedia.get(other.values().next().value);
    return {type:media || 'other',text:''};
  }
  if (!text) {
    const plain = typeof row.content === 'string' ? row.content : row.content?.text;
    if (typeof plain === 'string' && (type === 'text' || typeof row.content === 'string')) {
      const media = qqPlaceholder.get(plain.trim());
      if (media) return {type:media,text:''};
      text = plain;
    }
  }
  return {type:type === 'mixed' && !text ? 'other' : type,text};
}
const wxTypes = { 1: 'text', 3: 'image', 34: 'audio', 43: 'video', 47: 'emoji', 49: 'card', 50: 'call', 10000: 'system', 10002: 'system' };
const clTypes = { 0: 'text', 1: 'image', 2: 'audio', 3: 'video', 4: 'file', 5: 'emoji', 7: 'card', 23: 'call', 25: 'reply', 26: 'forward', 80: 'system', 81: 'system' };
function normalize(row, format, header, file, index, options) {
  const sender = typeof row.sender === 'object' ? row.sender : {};
  let actorId, type, text, origin = 'typed', ts, rawId, system;
  if (format === 'wechat') {
    actorId = row.sender_status && row.sender_status !== 'resolved' ? '' : scalarId(row.sender_username);
    type = wxTypes[Number(row.type_code ?? row.local_type) & 0xffff] || String(row.type || 'other');
    text = ['text', 'card'].includes(type) ? String(row.content || '') : '';
    if (type === 'card') { type = 'other'; text = ''; }
    if (type === 'audio' && (row.transcript || row.media?.transcript)) { text = String(row.transcript || row.media.transcript); origin = row.transcript_source || row.media?.transcript_source || 'transcript'; }
    ts = timestamp(row.timestamp ?? row.create_time ?? row.time);
    rawId = scalarId(row.server_id); if (rawId === '0') rawId = '';
    if (!rawId && row.source_db && row.local_id !== undefined) rawId = `${row.source_db}:${row.local_id}`;
    system = type === 'system';
  } else if (format === 'chatlab') {
    actorId = scalarId(row.sender); type = clTypes[row.type] || 'other'; text = ['text','reply'].includes(type) ? String(row.content || '') : '';
    ts = timestamp(row.timestamp); rawId = scalarId(row.platformMessageId); system = type === 'system';
  } else {
    actorId = scalarId(sender.uid ?? sender.uin ?? row.senderId); type = String(row.type || 'other').toLowerCase();
    ({type,text}=qqContent(row,type));
    ts = timestamp(row.timestamp ?? row.time); rawId = scalarId(row.id ?? row.messageId); system = Boolean(row.system) || type === 'system';
  }
  const selfId = options.selfId || header.selfId, peerId = options.peerId || header.peerId;
  const actor = actorId && actorId === selfId ? 'self' : actorId && actorId === peerId ? 'peer' : 'unknown';
  const recalled = Boolean(row.recalled) || row.is_recalled === true;
  if (system || recalled) text = '';
  const source = { file, row: index, rawId, senderId: actorId };
  const semantic = { actorId, ts, type, text, origin, system, recalled };
  // A file without stable platform IDs remains distinct by source + row. Do not collapse repeated genuine messages by text alone.
  const id = rawId || 'source:' + hash([header.contentHash, index]);
  const personaEligible = format !== 'wechat' || (row.sender_status === 'resolved' && typeof row.is_self === 'boolean' &&
    row.is_self === (actor === 'self') && Number.isInteger(row.type_code) && (row.type_code & 0xffff) === 1);
  const authorKind = row.is_ai === true || row.is_bot === true || ['bot','ai','dsh','assistant'].includes(row.authorKind)
    ? 'ai' : row.authorKind === 'human' ? 'human' : 'unknown';
  return { id, actor, actorId, ts, type, text, origin, authorKind, system, recalled, source, personaEligible, fingerprint: hash(semantic),
    replyTo: scalarId(row.replyToMessageId ?? row.replyTo ?? row.content?.reply?.messageId),
    duration: Number(row.media?.duration ?? row.duration ?? 0) || null, hasStableId: Boolean(rawId) };
}
function zipEntries(data) {
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) if (data.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('ZIP 中央目录不可读，请改用完整 JSONL 目录。');
  const count = data.readUInt16LE(end + 10), offset = data.readUInt32LE(end + 16);
  if (count === 65535 || offset === 0xffffffff) throw new Error('暂不读取 ZIP64，请选择解压后的 manifest.json 或导出 JSONL。');
  let p = offset, size = 0; const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (p + 46 > data.length || data.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP 目录损坏。');
    const flags = data.readUInt16LE(p+8), method = data.readUInt16LE(p+10), crc = data.readUInt32LE(p+16), packed = data.readUInt32LE(p+20), unpacked = data.readUInt32LE(p+24), len = data.readUInt16LE(p+28), extra = data.readUInt16LE(p+30), comment = data.readUInt16LE(p+32), local = data.readUInt32LE(p+42);
    const name = data.subarray(p+46,p+46+len).toString('utf8').replaceAll('\\','/'); p += 46+len+extra+comment;
    if (!/\.(json|jsonl)$/i.test(name)) continue;
    if (flags & 1 || ![0,8].includes(method) || name.split('/').includes('..') || name.startsWith('/')) throw new Error('ZIP 包含加密、不支持或越界的记录条目。');
    size += unpacked; if (size > 512 * 1024 * 1024 || unpacked > MAX_JSON) throw new Error('ZIP 解压后的记录过大，请使用 JSONL 分片目录。');
    if (local+30 > data.length || data.readUInt32LE(local) !== 0x04034b50) throw new Error('ZIP 文件头损坏。');
    const start = local+30+data.readUInt16LE(local+26)+data.readUInt16LE(local+28);
    if (start+packed > data.length || entries.has(name)) throw new Error('ZIP 包含损坏或重复的条目。');
    const bytes = method === 0 ? data.subarray(start,start+packed) : inflateRawSync(data.subarray(start,start+packed), { maxOutputLength: MAX_JSON });
    if (bytes.length !== unpacked || crc32(bytes)!==crc) throw new Error('ZIP 条目长度或 CRC 校验不通过。'); entries.set(name, bytes);
  }
  return entries;
}
export async function loadExport(input, roots, options = {}, progress = () => {}) {
  let file = await within(input, roots); const stat = await fsp.stat(file);
  if (stat.isDirectory()) {
    const candidates = ['manifest.json','chat_full_parsed.json']; let found;
    for (const name of candidates) try { found = await within(path.join(file,name), roots); break; } catch {}
    if (!found) throw new Error('请选中一个会话的 manifest.json 或 chat_full_parsed.json。'); file = found;
  }
  if ((await fsp.stat(file)).size > MAX_JSON) throw new Error('单个 JSON/ZIP 超过 256 MB，请使用分片 JSONL 导出。');
  let bytes = await fsp.readFile(file), doc, archive, entry = '', sourceHash = hash(bytes);
  if (file.toLowerCase().endsWith('.zip')) {
    archive = zipEntries(bytes); const manifests = [...archive.keys()].filter(n => /(^|\/)manifest\.json$/i.test(n));
    if (manifests.length !== 1) throw new Error('ZIP 需包含一个完整导出清单；HTML-only ZIP 请重新导出 JSON/JSONL。');
    entry = manifests[0]; doc = json(archive.get(entry));
  } else if(file.toLowerCase().endsWith('.txt'))doc=textDocument(bytes.toString('utf8'),path.basename(file),options);
  else if(file.toLowerCase().endsWith('.jsonl'))doc=jsonlDocument(bytes.toString('utf8'));
  else doc = json(bytes);
  if (!doc || typeof doc !== 'object') throw new Error('聊天记录必须是结构化 JSON。');
  const format = doc.chatlab ? 'chatlab' : doc.chatInfo ? 'qq' : doc.chat_type || doc.exporter_version ? 'wechat' : null;
  if (!format) throw new Error('未识别到 QCE、微信 chat_full_parsed 或 ChatLab 格式。');
  const info = doc.chatInfo || doc.meta || {}, rows = [], sources = [{ file, sha256: sourceHash, bytes: bytes.length }];
  if (['group', '群聊'].includes(String(info.type ?? doc.chat_type))) throw new Error('本模块用于双人私聊；群聊不能直接当成双方互动。');
  const header = { format, platform: format === 'chatlab' ? info.platform || 'other' : format, name: info.name || doc.chat_name || path.basename(path.dirname(file)),
    selfId: scalarId(info.selfUid ?? info.ownerId), peerId: scalarId(info.peerUid ?? info.peerUin), account: scalarId(info.selfUin ?? info.ownerId), contentHash: sourceHash };
  if (format === 'qq' && info.peerUin && (!options.peerId || options.peerId === header.peerId)) header.peerUin = scalarId(info.peerUin);
  if(doc.textImport)header.importWarning=doc.textImport.warning;
  if (format === 'wechat') {
    const senders = new Set((doc.messages || []).filter(m => m.is_self === true && (!m.sender_status || m.sender_status === 'resolved')).map(m => scalarId(m.sender_username)).filter(Boolean));
    if (senders.size === 1) header.selfId = [...senders][0];
    const others = [...new Set((doc.messages || []).filter(m => m.is_self === false && (!m.sender_status || m.sender_status === 'resolved')).map(m => scalarId(m.sender_username)).filter(Boolean))];
    if (others.length === 1) header.peerId = others[0]; header.account = header.selfId;
  }
  let rawCount = 0;
  const accept = (row, source, line) => { if(options.shouldCancel?.()){const e=new Error('分析已取消。');e.name='AbortError';throw e;} rawCount++; if (!row || typeof row !== 'object') throw new Error('记录包含无效的消息行。'); rows.push(normalize(row, format, header, source, line, options)); };
  if (doc.chunked?.chunks?.length) {
    const chunks = doc.chunked.chunks; if (chunks.length > 20000) throw new Error('分片清单过长。');
    for (const part of chunks) {
      const relative = String(part.relativePath || '').replaceAll('\\','/');
      if (!relative || relative.startsWith('/') || relative.split('/').includes('..') || /^[A-Za-z]:/.test(relative)) throw new Error('清单的分片路径越界。');
      let n = 0, chunkHash, label;
      const acceptLine = line => {
        if (!line.trim()) return;
        let row;
        try { row=json(line); }
        catch { throw new Error(`分片 ${sources.length} 第 ${n+1} 条记录的 JSON 无效，请检查原始导出。`); }
        accept(row,label,++n);
      };
      if (archive) {
        const name = path.posix.join(path.posix.dirname(entry),relative), data = archive.get(name);
        if (!data) throw new Error('ZIP 缺少清单指定的分片。'); label = file + '!/' + name; chunkHash = hash(data);
        for (const line of data.toString('utf8').replace(/^\uFEFF/,'').split(/\r?\n/)) acceptLine(line);
      } else {
        const child = await within(path.join(path.dirname(file),relative), [path.dirname(file)]), h = crypto.createHash('sha256'); label = child;
        // A data listener starts flowing immediately. Attach readline before
        // yielding control, or a fast disk can drop the beginning of a chunk.
        const before=await fsp.stat(child);
        const stream=fs.createReadStream(child);
        stream.on('data', b=>h.update(b));
        try {
          for await (const line of readline.createInterface({input:stream,crlfDelay:Infinity})) acceptLine(line);
        } finally { stream.destroy(); }
        const after = await fsp.stat(child); if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('分片仍在写入，请等待导出完成。'); chunkHash = h.digest('hex');
      }
      if (Number.isInteger(part.count) && n !== part.count) throw new Error('分片消息数与清单不一致，拒绝导入不完整记录。');
      if (part.sha256 && String(part.sha256).toLowerCase() !== chunkHash) throw new Error('分片 SHA-256 校验不通过。');
      sources.push({ file: label, sha256: chunkHash, rows: n }); progress({ stage: 'import', message: `已检查 ${rawCount} 条记录` });
    }
  } else {
    if (!Array.isArray(doc.messages)) throw new Error('聊天导出中没有 messages 或完整分片清单。');
    doc.messages.forEach((row,i) => accept(row,file,i+1));
  }
  const total = doc.statistics?.totalMessages ?? doc.message_count;
  if (Number.isInteger(total) && total !== rawCount) throw new Error('消息总数与导出清单不一致，请检查文件是否完整。');
  if (format === 'qq') {
    const ordinary = rows.filter(row => row.type === 'text' && !row.system && !row.recalled);
    if (ordinary.length && !ordinary.some(row => row.text.trim()))
      throw new Error('QQ 导出中的普通文本正文全部为空，请检查 QCE 原始 JSON 的文字字段或重新导出。');
  }
  const check = await fsp.stat(file); if (check.size !== bytes.length) throw new Error('导出文件仍在写入。');
  const participants = new Map();
  for (const row of rows) if (row.actorId && !row.system) participants.set(row.actorId,(participants.get(row.actorId)||0)+1);
  if (!header.peerId && participants.size === 2 && header.selfId) header.peerId = [...participants.keys()].find(id => id !== header.selfId);
  const selfId = String(options.selfId || header.selfId || ''), peerId = String(options.peerId || header.peerId || '');
  header.selfId = selfId; header.peerId = peerId;
  for (const row of rows) row.actor = row.actorId && row.actorId === selfId ? 'self' : row.actorId && row.actorId === peerId ? 'peer' : 'unknown';
  const quality = { rawRows: rawCount, unknownSenders: rows.filter(m=>!m.system&&m.actor==='unknown').length, invalidTimes: rows.filter(m=>!Number.isFinite(m.ts)||m.ts<946684800000||m.ts>Date.now()+86400000).length,
    missingStableIds: rows.filter(m=>!m.hasStableId).length, untranscribedAudio: rows.filter(m=>m.type==='audio'&&!m.text).length, unexaminedImages: rows.filter(m=>m.type==='image').length,
    systemRows: rows.filter(m=>m.system).length, recalledRows: rows.filter(m=>m.recalled).length, coverage: '仅代表本次提供的导出范围；不证明云端或线下记录完整。' };
  const labels=new Map((doc.members||[]).map(m=>[String(m.platformId),String(m.accountName||m.platformId)]));
  return { header, participants: [...participants].map(([id,count])=>({id,count,name:labels.get(id)||id})), rows, sources, quality, digest: hash(sources.map(s=>s.sha256)) };
}
