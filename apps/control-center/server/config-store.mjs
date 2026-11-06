import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import yaml from 'js-yaml';

const run = promisify(execFile);
export const MASK = '••••••••';
export const isSecretKey = key => /token|password|passwd|secret|cookie|api.?key|authorization|credential|recoveryCode/i.test(key);
export const revision = text => crypto.createHash('sha256').update(text).digest('hex');
const containsSecret = value => value && typeof value === 'object' && Object.entries(value).some(([key, item]) => (isSecretKey(key) && Boolean(item)) || containsSecret(item));
export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, isSecretKey(key) && item ? MASK : redact(item)]));
}
export function restoreSecrets(proposed, previous) {
  if (proposed === MASK) {
    if (previous === undefined) throw new Error('凭据占位符没有对应的原值，请重新读取配置。');
    return previous;
  }
  if (Array.isArray(proposed)) {
    for (const [index, old] of (Array.isArray(previous) ? previous : []).entries()) {
      const key = old?.name ?? old?.id;
      if (containsSecret(old) && (key === undefined ? index >= proposed.length : !proposed.some(item => (item?.name ?? item?.id) === key))) throw new Error('删除包含凭据的连接请使用原生控制台，本页不会销毁原凭据。');
    }
    return proposed.map((item, index) => {
      const id = item && typeof item === 'object' ? item.name ?? item.id : undefined;
      const matches = id === undefined ? [] : previous?.filter?.(old => (old?.name ?? old?.id) === id) || [];
      if (matches.length > 1 && containsSecret(matches[0])) throw new Error('连接名称不唯一，无法安全匹配凭据，请使用原生控制台整理名称。');
      const match = id === undefined ? previous?.[index] : matches[0];
      return restoreSecrets(item, match);
    });
  }
  if (!proposed || typeof proposed !== 'object') return proposed;
  const restored = Object.fromEntries(Object.entries(proposed).map(([key, value]) => {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('配置包含不允许的字段。');
    // Secret editing is intentionally separate from ordinary parameter updates.
    if (isSecretKey(key) && value && value !== MASK && value !== previous?.[key]) {
      throw new Error('凭据请在对应原生控制台修改；普通参数保存会保留原凭据。');
    }
    return [key, restoreSecrets(value, previous?.[key])];
  }));
  for (const [key, value] of Object.entries(previous ?? {})) if ((isSecretKey(key) || containsSecret(value)) && !Object.hasOwn(restored, key)) restored[key] = value;
  return restored;
}
export function mergePatch(original, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const output = { ...(original && typeof original === 'object' ? original : {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('配置包含不允许的字段。');
    output[key] = value && typeof value === 'object' && !Array.isArray(value) ? mergePatch(output[key], value) : value;
  }
  return output;
}
export async function readDocument(file) {
  const text = await fs.readFile(file, 'utf8');
  let value;
  try { value = /\.ya?ml$/i.test(file) ? yaml.load(text.replace(/^\uFEFF/, '')) : JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch (cause) {
    const location = cause.mark ? `（第 ${cause.mark.line + 1} 行，第 ${cause.mark.column + 1} 列）` : '';
    throw Object.assign(new Error(`配置文件的 YAML/JSON 格式不正确${location}，请先在本机修正语法。`), { status: 422, code: 'CONFIG_PARSE_ERROR' });
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('配置必须是对象。');
  return { text, value, revision: revision(text) };
}
export class ConfigStore {
  constructor({ backups, aclScript, windows = process.platform === 'win32' }) {
    this.backups = backups; this.aclScript = aclScript; this.windows = windows; this.queues = new Map();
  }
  async get(file) { const doc = await readDocument(file); return { value: redact(doc.value), revision: doc.revision, file }; }
  async save(file, proposed, expected, validate = () => {}) {
    const prior = this.queues.get(file) ?? Promise.resolve();
    const job = prior.catch(() => {}).then(async () => {
      const old = await readDocument(file);
      if (!expected || expected !== old.revision) { const error = new Error('配置已被其他窗口修改，请重新读取后再保存。'); error.status = 409; throw error; }
      const next = restoreSecrets(proposed, old.value);
      validate(next, old.value);
      await fs.mkdir(this.backups, { recursive: true });
      const label = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${path.basename(file)}.json`;
      await fs.writeFile(path.join(this.backups, label), JSON.stringify({ file, savedAt: new Date().toISOString(), value: redact(old.value) }, null, 2), { mode: 0o600 });
      const text = /\.ya?ml$/i.test(file) ? yaml.dump(next, { lineWidth: 120, noRefs: true }) : JSON.stringify(next, null, 2) + '\n';
      const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      try {
        await fs.writeFile(temporary, text, { flag: 'wx', mode: 0o600 });
        if (this.windows) await run('powershell.exe', ['-NoProfile', '-File', this.aclScript, '-Source', file, '-Target', temporary], { windowsHide: true, timeout: 15000 });
        if ((await readDocument(file)).revision !== old.revision) { const error = new Error('保存时检测到其他修改，请重新读取配置。'); error.status = 409; throw error; }
        await fs.rename(temporary, file);
      } finally { await fs.unlink(temporary).catch(() => {}); }
      return { value: redact(next), revision: revision(text), file, backup: label };
    });
    this.queues.set(file, job);
    try { return await job; } finally { if (this.queues.get(file) === job) this.queues.delete(file); }
  }
}
