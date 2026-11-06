# -*- coding: utf-8 -*-
"""本地 DeepSeek Harness headless 网关（全权限，慢）。

调用方式：node dsh --profile headless [--patch 补丁] "任务文本"
安全约定：
- 指定了安全补丁但文件不存在 → 拒绝运行（绝不退化成全权限）；
- 任务文本有硬上限（headless 经命令行 argv 传入，Windows 命令行约 32k）；
- 并发受限（信号量）：headless 每次全新 Node 进程，冷启动吃资源。
"""
from __future__ import annotations

import os
import subprocess
import threading
import time

from wechat_agent.logging_setup import log
from wechat_agent.ports.llm import LLMResult


class HeadlessGateway:
    def __init__(self, node: str, bin_path: str, work_dir: str,
                 timeout: int = 240, concurrency: int = 2,
                 max_task_chars: int = 20000):
        self._node = node
        self._bin = bin_path
        self._work_dir = work_dir
        self._timeout = timeout
        self._max_task_chars = max_task_chars
        self._sem = threading.Semaphore(max(1, concurrency))

    def call(self, prompt: str, patch: str | None = None) -> LLMResult:
        if len(prompt) > self._max_task_chars:
            raise RuntimeError(
                f"提示词超长（{len(prompt)} > {self._max_task_chars}），"
                "请减小历史/上下文配置。")
        if patch and not os.path.isfile(patch):
            raise RuntimeError(
                f"安全补丁文件不存在：{patch}\n拒绝以全权限运行受限模式。")

        cmd = [self._node, self._bin, "--profile", "headless"]
        if patch:
            cmd += ["--patch", patch]
        cmd.append(prompt)

        log(f"  ├ [harness] 等待并发槽位（上限 {self._sem._value if hasattr(self._sem, '_value') else '?'}）...")
        t0 = time.time()
        with self._sem:
            try:
                result = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=self._timeout,
                    cwd=self._work_dir,
                )
            except subprocess.TimeoutExpired:
                raise RuntimeError(f"DSH 调用超时（>{self._timeout}s）")
            except FileNotFoundError as e:
                raise RuntimeError(f"DSH 无法启动（{e}）——检查 node/dsh 路径配置")
        dt = time.time() - t0

        if result.returncode != 0:
            raise RuntimeError(
                f"DSH 调用失败（退出码 {result.returncode}）："
                f"{result.stderr[-800:] or result.stdout[-800:]}")
        reply = result.stdout.strip()
        if not reply:
            raise RuntimeError("DSH 返回了空回复")
        log(f"  ├ [harness] 完成（{dt:.1f}s，回复 {len(reply)} 字）")
        return LLMResult(text=reply, mode="harness", elapsed=dt)
