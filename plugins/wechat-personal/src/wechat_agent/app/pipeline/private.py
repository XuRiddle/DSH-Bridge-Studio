# -*- coding: utf-8 -*-
"""私聊流水线：大号消息全部自动处理。

阶段：规范化 → 过滤 → 指令识别（不走 AI）→ 模式路由 → 确认 → AI 对话
→ 指令执行 → 历史保存 → 发送。
"""
from __future__ import annotations

import time
from wechat_agent.infra.studio_reply import get_gate, studio_task, is_paused_error

from wechat_agent.config import Settings
from wechat_agent.domain.message import truncate_text
from wechat_agent.logging_setup import log, new_trace_id, set_trace_id


class PrivatePipeline:
    def __init__(self, *, db, store, commands, chat_service, sender,
                 settings: Settings):
        self._db = db
        self._store = store
        self._commands = commands
        self._chat = chat_service
        self._sender = sender
        self._s = settings

    @studio_task
    def handle(self, chat_id: str, msg: dict, listener=None) -> None:
        set_trace_id(new_trace_id())
        try:
            body = (msg.get("content") or "").strip()
            mtype = msg.get("type", "")
            if self._s.wechat.ignore_self and msg.get("sender_id") == 2:
                return
            gate = get_gate()
            if gate:
                route = gate.personal_profile(self._s.wechat.bot_account, chat_id, routing=True) or {}
                if route.get('transport') == 'wechaty':
                    return
            nick = self._db.nickname(chat_id)
            if not body:
                return
            # 占位符（微信把长文本加密/压缩，wechatauto 读不出）：
            # 先尝试从会话摘要恢复明文；恢复不了就明确告知，不静默丢弃
            if body == f"[{mtype}]":
                recovered = self._db.recover_placeholder_text(chat_id, msg)
                if recovered:
                    log(f"  📩 收到大号消息（全文索引恢复明文）：{recovered[:40]}...")
                    body = recovered
                elif mtype == "文本":
                    log(f"  ⚠️ 收到文本消息但读不出内容（微信加密/压缩），已通知对方重发", "warning")
                    self._sender.enqueue(nick, self._s.behavior.unreadable_notice,
                                         chat_id=chat_id, drop_ok=True)
                    return
                else:
                    return  # 图片/语音等占位：正常跳过
            body = truncate_text(body, self._s.behavior.max_input_chars)
            from wechat_agent.infra.webui import get_status
            get_status().incr("inbound")
            log(f"[in] 收到大号消息：{body[:80]}")

            mask = self._chat.resolve_mask(chat_id)   # 面具来源：会话语义状态 → 历史

            # 1. 指令（直接处理，不走 AI）
            reply = self._commands.try_handle(chat_id, body, is_group=False,
                                              mask=mask)
            if reply is not None:
                log(f"  [cmd] 命中指令，走本地处理（不调用 AI）：{reply[:40]}")
                self._sender.enqueue(nick, reply, chat_id=chat_id)
                get_status().incr("sent")
                return

            # 2. 模式路由 + 慢通道先发确认
            mode, body = self._chat.resolve_private_mode(chat_id, body)
            if not body:
                # 只发了模式标记（如"【直连】"）：直接确认切换，不调 AI
                confirm = ("已切换到 API 直连模式（快速回复，无工具）"
                           if mode == "api"
                           else "已切换到本地 harness 模式（全权限，可操作电脑）")
                log(f"  [模式] {confirm}")
                self._sender.enqueue(nick, confirm, chat_id=chat_id)
                get_status().incr("sent")
                return
            if mode == "harness":
                if self._s.behavior.ack_message:
                    self._sender.enqueue(nick, self._s.behavior.ack_message, chat_id=chat_id)
                    get_status().incr("sent")
            else:
                log("  [模式] API 直连（快速，不先发确认）")

            # 3. AI 对话
            started = time.monotonic()
            md = self._chat.channel_label(mode)
            log(f"  [plan] 将调用 {md} 处理这条消息")
            reply, mode = self._chat.private_turn(chat_id, body, mask=mask,
                                                  mode=mode)
            log(f"  [out] 私聊回复（{mode}）：{reply[:60]}...")
            if not reply or reply.strip() == '[STUDIO_NO_REPLY]':
                return
            gate = gate if mode == 'harness' else None
            profile = (gate.personal_profile(self._s.wechat.bot_account, chat_id, routing=True) or {}) if gate else {}
            if profile.get('transport') == 'wechaty':
                return
            tempo = profile.get('behavior') or {}
            parts = [reply]
            if tempo.get('enough'):
                limit = max(1, min(3, tempo.get('burstMax', 1)))
                parts = [s.strip() for s in reply.split('\n', limit - 1) if s.strip()]
                remaining = min(8, tempo.get('quietMs', 0) / 1000) - (time.monotonic() - started)
                if remaining > 0:
                    time.sleep(remaining)
            for i, part in enumerate(parts):
                if i:
                    time.sleep(min(3, max(.4, tempo.get('burstGapMs', 0) / 1000)))
                if gate:
                    gate.check()
                self._sender.enqueue(nick, part, chat_id=chat_id)
                get_status().incr("sent")
        except Exception as e:
            if is_paused_error(e):
                return
            log(f"  [X] 私聊处理失败：{e}", "error")
        finally:
            set_trace_id("-")
