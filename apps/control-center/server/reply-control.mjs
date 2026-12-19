import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import control from '../../../packages/reply-control/core.cjs';
const { ReplyGate, atomic, json, defaultBusy, validBusy } = control;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// A timing preference is independent of takeover epochs. Demo instances
// keep it entirely in memory, even when a real installation is present.
export class BusySettings {
  constructor(file) {
    this.file = file;
    this.value = defaultBusy;
  }
  read({ forWrite = false } = {}) {
    if (!this.file) return { ...this.value };
    let value;
    try { value = JSON.parse(readFileSync(this.file, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return { ...defaultBusy };
      // An unreadable preference must not prevent owner takeover. Never
      // overwrite it if the original bytes could not be read.
      if (forWrite && !(error instanceof SyntaxError)) throw error;
    }
    if (!validBusy(value)) return { ...defaultBusy, invalid: true };
    const { revision, probability, minMinutes, maxMinutes } = value;
    return { revision, probability, minMinutes, maxMinutes };
  }
  save(input) {
    if (!validBusy(input)) throw new Error('概率应为 0–100%，等待时间应为 0–1440 分钟，最短时间不能超过最长时间。');
    const previous = this.read({ forWrite: true });
    if (input.revision !== previous.revision)
      throw Object.assign(new Error('忙碌设置已在其他窗口修改，请重新读取后再保存。'), { status: 409 });
    const { probability, minMinutes, maxMinutes } = input;
    const next = { revision: previous.revision + 1, probability, minMinutes, maxMinutes };
    if (this.file) atomic(this.file, next);
    else this.value = next;
    return { ...next };
  }
}

export class ReplyControl {
  constructor(layout, platform) {
    this.layout = layout; this.platform = platform; this.gate = new ReplyGate(layout.studioRoot, 'control-center'); this.tail = Promise.resolve();
    this.busy = new BusySettings(this.gate.busyFile);
  }
  ensure() { if (!json(this.gate.file, null)) atomic(this.gate.file, { enabled: false, epoch: 0, changedAt: Date.now(), manualSince: Date.now() }); }
  async snapshot() {
    this.ensure();
    let files = []; try { files = await fs.readdir(path.join(this.gate.directory, 'adapters')); } catch {}
    const adapters = files.filter(name => name.endsWith('.json')).map(name => json(path.join(this.gate.directory, 'adapters', name), null)).filter(Boolean)
      .map(row => ({ ...row, online: Date.now() - row.updatedAt < 6000 }));
    const state = this.gate.state();
    let barrierPending = false;
    if (!state.enabled) { try { await fs.access(path.join(this.gate.directory, 'send-lock')); barrierPending = true; } catch {} }
    const processes = typeof this.platform.inspect === 'function' ? await this.platform.inspect() : [];
    const unprotected = processes.filter(p => ['qq-bridge', 'wechat-personal'].includes(p.role) && !adapters.some(a => a.online && (a.pid === p.pid || a.ppid === p.pid || a.pid === p.ppid))).map(p => ({ pid: p.pid, role: p.role }));
    return { ...state, busy: this.busy.read(), adapters, unprotected, barrierPending, pending: Boolean(unprotected.length) || adapters.some(row => row.online && (row.appliedEpoch !== state.epoch || ['blocked','pausing','resuming'].includes(row.phase) || row.error)),
      title: state.enabled ? 'DSH 自动接管' : '本人接管 · 自动回复暂停',
      detail: '暂停时保留监听和双向上下文；恢复后重新判断，不补发旧草稿。已提交到平台的消息无法撤回。' };
  }
  set(enabled, epoch) {
    if (typeof enabled !== 'boolean' || !Number.isSafeInteger(epoch)) throw new Error('接管状态参数无效。');
    const operation = this.tail.then(async () => {
      this.ensure();
      const old = this.gate.state();
      if (old.epoch !== epoch) throw Object.assign(new Error('接管状态已经变化，请刷新后再操作。'), { status: 409 });
      if (enabled && (await this.snapshot()).unprotected.length) throw new Error('部分正在运行的桥接尚未加载发送保护，请先重启对应桥接。');
      if (enabled && !old.enabled && (await this.snapshot()).pending) throw new Error('暂停仍在收尾或某个通道需要处理，请等待确认后再恢复接管。');
      if (enabled && !old.enabled) await this.gate.barrier();
      if (old.enabled === enabled) return this.snapshot();
      const next = { ...old, enabled, epoch: old.epoch + 1, changedAt: Date.now(), ...(enabled ? { resumedAt: Date.now() } : { manualSince: Date.now() }) };
      // Durable close precedes cancellation and the send barrier. All adapters read
      // this file at the last send boundary, including after a process restart.
      atomic(this.gate.file, next);
      let barrierPending = false;
      if (!enabled) { try { await this.gate.barrier(); } catch { barrierPending = true; } }
      for (const until = Date.now() + 5000; Date.now() < until;) {
        const state = await this.snapshot(); if (!state.pending) break; await delay(100);
      }
      return { ...await this.snapshot(), barrierPending };
    });
    this.tail = operation.catch(() => {}); return operation;
  }
}
