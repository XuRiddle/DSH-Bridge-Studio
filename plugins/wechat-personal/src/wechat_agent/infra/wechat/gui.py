# -*- coding: utf-8 -*-
"""发送队列：所有发送（AI 回复 / 日程提醒 / 主动发言）唯一入口。

- 单一工作线程串行操作微信窗口（GUI 操作不能并发）；
- **复用同一个 WeChatGUI/UIA 实例**：UIA 驱动向 Weixin 进程挂接（热激活）
  一次要 10~30 秒，每次发送都新建实例等于每次都付这笔激活税；
  现在只建一次，会话失效（窗口重开）时才重建；
- **启动预热**：worker 线程启动时先做一次完整初始化，首个真实发送直接走快速路径；
- 失败自动重试（send_retry 次），重试后仍失败默认记日志；
  interactive_failover 开启时才阻塞等人工回车；
- 队列超限时丢弃 drop_ok 任务（主动发言），不丢 AI 回复；
- 纯 UIA 发送（不走会挂死的 OCR 兜底）。
"""
from __future__ import annotations

from wechat_agent.infra.studio_reply import get_gate, is_paused_error

import queue
import tempfile
from pathlib import Path
import threading
import time

from wechat_agent.domain.message import truncate_text
from wechat_agent.infra.wechat import layout
from wechat_agent.logging_setup import log


class SenderQueue:
    def __init__(self, max_size: int = 50, retry: int = 1,
                 interactive: bool = False, max_chars: int = 1500):
        self._gate = get_gate()
        self._task_lease = None
        self._sharing = None
        self._q: queue.Queue = queue.Queue()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._max_size = max_size
        self._retry = max(0, retry)
        self._interactive = interactive
        self._max_chars = max_chars
        self._gui = None          # 复用的 WeChatGUI 实例（仅 worker 线程访问）

    # ---- Sender 协议 ----

    def enqueue(self, target: str, text: str, *,
                chat_id: str = "", drop_ok: bool = False) -> None:
        if self._gate and (not self._gate.valid() or str(text).strip() == "[STUDIO_NO_REPLY]"): return
        if not str(text or '').strip():
            return
        text = truncate_text(text, self._max_chars)
        if self._q.qsize() >= self._max_size:
            if drop_ok:
                log(f"  ⚠️ 发送队列已满，丢弃低优先级消息（→ {target}）", "warning")
                return
            # 关键消息也塞入（队列会被 worker 逐步消化）
            log(f"  ⚠️ 发送队列已满，但仍入队关键消息（→ {target}）", "warning")
        self._q.put((target, text, chat_id, self._gate.lease() if self._gate else None))

    # ---- 生命周期 ----

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._worker, name="sender-queue",
                                        daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)

    @property
    def size(self) -> int:
        return self._q.qsize()

    # ---- 内部 ----

    def _worker(self) -> None:
        import pythoncom
        pythoncom.CoInitialize()
        log("  ├ [发送] 发送队列已启动，预热微信窗口/UIA（首次约 10-30s，仅一次）...")
        t0 = time.time()
        try:
            if self._gate is None:
                self._ensure_gui()
            log(f"  ├ [发送] 预热完成（{time.time() - t0:.1f}s），后续发送走快速路径")
        except Exception as e:
            log(f"  ⚠️ [发送] 预热失败（{e}），首次发送时重试", "warning")
        while not self._stop.is_set():
            try:
                task = self._q.get(timeout=0.5)
            except queue.Empty:
                if self._sharing and self._gate and self._gate.valid() and time.monotonic() >= getattr(self, '_poll_at', 0):
                    self._poll_at = time.monotonic() + 2.5
                    try:
                        self._gate.dispatch_share(self._sharing[0], self._deliver_share)
                    except Exception:
                        log("个人分享队列不可用，请检查本地记忆库。", "warning")
                continue
            if task is None:
                break
            self._send_with_retry(*task)
        pythoncom.CoUninitialize()

    def configure_sharing(self, account, db, listener, sessions, chat):
        self._sharing = (account, db, listener, sessions, chat)

    def _deliver_share(self, peer, body, media, mark, *, reaction=False):
        """Run on the existing sender thread, under the Studio send barrier."""
        account, db, listener, sessions, chat = self._sharing
        target = db.nickname(peer)
        # Exact-match reactions may be queued while DSH is composing a text
        # reply. They still run on this single sender thread, never in parallel.
        if reaction and (body or not media):
            raise ValueError('invalid reaction')
        def allowed():
            st = sessions.get(peer)
            if (not db.self_username or not (account == db.self_username or account.startswith(db.self_username + '_'))
                    or not st or not st.listen or peer not in listener.attached or (not reaction and peer in self._gate.active_keys)
                    or peer.endswith('@chatroom') or chat.resolve_private_mode(peer, '')[0] != 'harness'):
                raise ValueError('inactive private session')
        allowed()
        # The UI shows nicknames. A duplicate search hit cannot prove the recipient.
        matches = db.raw.search_contact(target)
        if not target or len(matches) != 1 or matches[0].get('username') != peer:
            raise ValueError('ambiguous recipient')
        gui = self._ensure_gui()
        uia = gui._get_uia()
        if not uia or (uia.current_chat() != target and not uia.open_chat(target)):
            raise ValueError('chat unavailable')

        def before_send():
            allowed()
            if uia.current_chat() != target:
                raise ValueError('target changed')
            entry = uia._chat_input()
            if entry is None or uia._read_edit_value(entry) != '':
                raise ValueError('cannot verify an empty message input')
            mark()

        if media:
            suffix = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif'}[media['mime']]
            with tempfile.TemporaryDirectory(prefix='studio-share-') as tmp:
                file = Path(tmp) / ('picture' + suffix)
                file.write_bytes(media['content'])
                before_send()
                if not gui.send_image(str(file), who=target, verify=True):
                    raise RuntimeError('image submission not confirmed')
        if body:
            before_send()
            if not uia.send_text(body):
                raise RuntimeError('text submission not confirmed')

    def _ensure_gui(self):
        """复用 GUI 实例：存在且窗口仍存活就直接用，否则重建（含 UIA 激活）。"""
        if self._gui is not None:
            try:
                if self._gui.is_alive():
                    return self._gui
            except Exception:
                pass
        self._gui = None
        # 关键：先确保布局配置匹配当前窗口尺寸，否则 WeChatGUI 构造会触发
        # OCR 校准而挂死（本机 WinRT OCR 不可用）。
        layout.ensure_layout()
        from wechatauto import WeChatGUI
        self._gui = WeChatGUI()
        uia = self._gui._get_uia()   # 触发 UIA 驱动初始化/热激活（慢，仅一次）
        if uia is None:
            log("  ⚠️ [发送] UIA 引擎不可用", "warning")
        return self._gui

    _MAX_INTERACTIVE_RETRIES = 5

    def _send_with_retry(self, target: str, text: str, chat_id: str, lease=None) -> None:
        self._task_lease = lease
        if self._gate and not self._gate.valid(lease): return
        t0 = time.time()
        interactive_rounds = 0
        while True:
            for attempt in range(self._retry + 1):
                try:
                    ok = self._send_via_uia(text, target)
                    if ok:
                        if self._gate and self._sharing:
                            try:
                                self._gate.note_generated(self._sharing[0], chat_id, text)
                            except Exception:
                                log("个人行为学习的代发标记未能记录。", "warning")
                        log(f"  ├ [发送] → {target} 成功（{time.time() - t0:.1f}s）")
                        return
                except Exception as e:
                    # 会话/驱动可能已失效：丢弃实例，下次发送重建
                    if is_paused_error(e): return
                    self._gui = None
                    log(f"  ⚠️ [发送] → {target} 异常：{e}", "warning")
                time.sleep(2)
            log(f"  ✗ [发送] → {target} 失败（已重试 {self._retry} 次）", "error")
            if not self._interactive:
                return
            interactive_rounds += 1
            if interactive_rounds > self._MAX_INTERACTIVE_RETRIES:
                log(f"  ✗ [发送] → {target} 交互重试已达上限（{self._MAX_INTERACTIVE_RETRIES}），放弃", "error")
                return
            try:
                input(
                    "\n⚠️ 未识别到微信对话框。\n"
                    "   请确认：① 微信窗口已打开且没锁屏 ② 微信窗口没被完全遮挡\n"
                    "   确认后按【回车】重试一次；或按 Ctrl+C 放弃这条消息……")
            except (KeyboardInterrupt, EOFError):
                log("  [发送] 用户放弃重试", "warning")
                return

    def _send_via_uia(self, text: str, target: str) -> bool:
        if self._gate:
            with self._gate.send(self._task_lease):
                return self._send_via_uia_inner(text, target)
        return self._send_via_uia_inner(text, target)

    def _send_via_uia_inner(self, text: str, target: str) -> bool:
        """纯 UIA 发送：打开目标会话 → 输入文字 → 回车。任一步失败返回 False。"""
        try:
            gui = self._ensure_gui()
        except Exception as e:
            log(f"  ✗ [发送] 微信窗口初始化失败：{e}", "error")
            return False

        if self._gate: self._gate.check(self._task_lease)
        uia = gui._get_uia()
        if uia is None:
            log("  ✗ [发送] UIA 引擎不可用", "warning")
            return False
        cur = uia.current_chat()
        if cur != target:
            if not uia.open_chat(target):
                log(f"  ✗ [发送] 打开会话失败 目标='{target}'（当前='{cur}'）", "warning")
                return False
        if self._gate: self._gate.check(self._task_lease)
        sent = uia.send_text(text)
        if not sent:
            log(f"  ✗ [发送] 输入/发送失败 目标='{target}'", "warning")
            return False
        return True
