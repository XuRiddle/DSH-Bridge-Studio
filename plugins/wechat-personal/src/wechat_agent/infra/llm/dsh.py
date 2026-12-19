# -*- coding: utf-8 -*-
"""本地 DeepSeek Harness headless 网关（全权限，慢）。

调用方式：DSH 桌面 CLI 或 node dsh --profile headless [--patch 补丁] -
安全约定：
- 指定了安全补丁但文件不存在 → 拒绝运行（绝不退化成全权限）；
- 保留任务文本上限，正文通过标准输入传递，不放进进程命令行；
- 并发受限（信号量）：headless 每次全新 Node 进程，冷启动吃资源。
"""
from __future__ import annotations

from wechat_agent.infra.studio_reply import get_gate, studio_generation

import os
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from pathlib import Path
import shutil
import subprocess
import threading
import time

from wechat_agent.logging_setup import log
from wechat_agent.ports.llm import LLMResult


def headless_command(node: str, bin_path: str) -> tuple[list[str], dict[str, str]] | None:
    """Resolve both Desktop layouts without changing a user's saved settings."""
    if not bin_path:
        return None
    binary = Path(bin_path)
    legacy = Path("resources/app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js")
    packaged = Path("resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js")
    for entry in (legacy, packaged):
        if Path(*binary.parts[-len(entry.parts):]) != entry:
            continue
        root = binary.parents[len(entry.parts) - 1]
        desktop = root / "DeepSeek Harness.exe"
        launcher = root / "resources/runtime/cli/bin/dsh.cmd"
        # The installed dsh.cmd uses Electron's ASAR-aware Node runtime.
        # Use the same executable directly, without passing text to cmd.exe.
        if desktop.is_file() and launcher.is_file() and (root / "resources/app.asar").is_file():
            return [str(desktop), "--expose-internals", str(root / packaged)], {"ELECTRON_RUN_AS_NODE": "1"}
    if node and binary.is_file() and (Path(node).is_file() or shutil.which(node)):
        return [node, bin_path], {}
    return None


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

    @studio_generation
    def call(self, prompt: str, patch: str | None = None) -> LLMResult:
        if len(prompt) > self._max_task_chars:
            raise RuntimeError(
                f"提示词超长（{len(prompt)} > {self._max_task_chars}），"
                "请减小历史/上下文配置。")
        if patch and not os.path.isfile(patch):
            raise RuntimeError(
                f"安全补丁文件不存在：{patch}\n拒绝以全权限运行受限模式。")

        launch = headless_command(self._node, self._bin)
        if launch is None:
            raise RuntimeError("DSH CLI 不可用，请核对桌面安装目录或 node/dsh 路径配置。")
        cmd, environment = launch
        cmd += ["--profile", "headless"]
        if patch:
            cmd += ["--patch", patch]
        cmd.append("-")

        log(f"  ├ [harness] 等待并发槽位（上限 {self._sem._value if hasattr(self._sem, '_value') else '?'}）...")
        t0 = time.time()
        with self._sem:
            try:
                gate = get_gate()
                if gate: gate.check()
                process = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL, env={**os.environ, **environment},
                    text=True, encoding="utf-8", errors="replace", cwd=self._work_dir,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                # On Windows writing a large stdin pipe can block communicate()
                # before its timeout begins. Keep the takeover check responsive.
                with ThreadPoolExecutor(max_workers=1) as io:
                    try:
                        output = io.submit(process.communicate, input=prompt)
                        deadline = time.monotonic() + self._timeout
                        while True:
                            if gate: gate.check()
                            if time.monotonic() >= deadline: raise subprocess.TimeoutExpired(cmd, self._timeout)
                            try:
                                stdout, _ = output.result(timeout=.1)
                                break
                            except FutureTimeout: continue
                        if gate: gate.check()
                    except BaseException:
                        if process.poll() is None:
                            import psutil
                            parent = psutil.Process(process.pid)
                            children = parent.children(recursive=True)
                            for child in reversed(children):
                                try: child.terminate()
                                except psutil.NoSuchProcess: pass
                            process.terminate()
                            process.wait(timeout=5)
                        raise
            except subprocess.TimeoutExpired:
                raise RuntimeError(f"DSH 调用超时（>{self._timeout}s）")
            except FileNotFoundError as e:
                raise RuntimeError(f"DSH 无法启动（{e}）——检查 node/dsh 路径配置")
        dt = time.time() - t0

        if process.returncode != 0:
            raise RuntimeError(f"DSH 调用失败（退出码 {process.returncode}），请核对 headless 模型和受限补丁。")
        reply = stdout.strip()
        if not reply:
            raise RuntimeError("DSH 返回了空回复")
        log(f"  ├ [harness] 完成（{dt:.1f}s，回复 {len(reply)} 字）")
        return LLMResult(text=reply, mode="harness", elapsed=dt)
