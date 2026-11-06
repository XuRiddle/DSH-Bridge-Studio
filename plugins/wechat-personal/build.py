# -*- coding: utf-8 -*-
"""PyInstaller 打包脚本。

用法：
    cd wechat-bridge
    python build.py

输出：
    dist-app/wechat-agent.exe    单文件 exe
    dist-app/config/             模板配置（用户改这里）
    dist-app/group-skills/       技能文件
    dist-app/tools/              工具脚本
    dist-app/使用说明.txt         快速上手指南
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist-app"
SRC = ROOT / "src"
VENV = Path(r"C:\Users\yuan6\Desktop\wxauto\.venv")


def check_pyinstaller():
    """确保 PyInstaller 已安装。"""
    pyinstaller = VENV / "Scripts" / "pyinstaller.exe"
    if not pyinstaller.is_file():
        print("[1/4] 安装 PyInstaller...")
        subprocess.run(
            [str(VENV / "Scripts" / "pip.exe"), "install", "pyinstaller"],
            check=True,
        )
    else:
        print("[1/4] PyInstaller 已就绪")
    return pyinstaller


def build_exe(pyinstaller: Path):
    """用 PyInstaller 打包成单文件 exe。"""
    print("[2/4] 打包中（首次约 1-3 分钟）...")

    cmd = [
        str(pyinstaller),
        "--noconfirm",
        "--console",                   # 显示控制台窗口
        "--name", "wechat-agent",
        "--paths", str(SRC),           # 让 PyInstaller 找到 src 下的包
        "--collect-submodules", "wechat_agent",
        # 不打包外部数据（config/group-skills/tools 由用户放 exe 同目录）
        "--exclude-module", "tkinter",
        "--exclude-module", "matplotlib",
        "--exclude-module", "PIL",
        "--distpath", str(DIST / "_build"),
        "--workpath", str(DIST / "_tmp"),
        "--specpath", str(DIST),
        str(SRC / "wechat_agent" / "__main__.py"),
    ]
    subprocess.run(cmd, check=True)
    print("[2/4] 打包完成")


def assemble_dist():
    """把 exe + 模板配置 + 说明组装到 dist-app/。"""
    print("[3/4] 组装发布目录...")

    # 移动 exe 到 dist-app 根目录
    exe_src = DIST / "_build" / "wechat-agent" / "wechat-agent.exe"
    exe_dst = DIST / "wechat-agent.exe"
    if exe_src.is_file():
        shutil.move(str(exe_src), str(exe_dst))

    # 清理临时目录
    for d in ["_build", "_tmp"]:
        p = DIST / d
        if p.is_dir():
            shutil.rmtree(p, ignore_errors=True)

    # 确保 config 模板存在（build.py 的上半部分已生成）
    assert (DIST / "config" / "settings.yaml").is_file(), "config 模板缺失，请先运行完整 build.py"

    print(f"[3/4] 发布目录：{DIST}")
    print(f"  ├ wechat-agent.exe  ({exe_dst.stat().st_size // 1024 // 1024}MB)")
    print(f"  ├ config/           ({len(list((DIST/'config').iterdir()))} 个文件)")
    print(f"  ├ group-skills/     ({len(list((DIST/'group-skills').iterdir()))} 个技能)")
    print(f"  └ tools/            ({len(list((DIST/'tools').iterdir()))} 个文件)")


def write_readme():
    """生成使用说明。"""
    print("[4/4] 生成使用说明...")
    readme = DIST / "使用说明.txt"
    readme.write_text(
        """微信 AI 桥接机器人 v3 - 使用说明
===================================

一、首次使用
  1. 用记事本打开 config/settings.yaml，填写以下必填项：
     - wechat.master_chat  ：你的大号微信昵称（如：浅华）
     - wechat.self_nick    ：小号微信昵称（如：qianhua）
     - wechat.bot_account  ：小号的账号目录（如：wxid_xxx_abcd）

  2. 确保 ~/.dsh/.credentials.yaml 里有 API Key：
     XIAOMI_API_KEY: sk-你的key

  3. 确保电脑上已登录小号微信，窗口未锁屏

  4. 双击 wechat-agent.exe 启动

二、Web 控制台
  启动后访问 http://127.0.0.1:8640
  Token 在启动日志里（[web] 登录 Token：xxx）

三、目录说明
  config/          配置文件（可改）
  group-skills/    群聊技能（可加）
  tools/           天气等工具脚本
  data/            运行时数据（自动生成，含聊天记录/记忆/日程）
  logs/            日志文件（自动生成）

四、常见问题
  Q: exe 双击闪退？
  A: 用 cmd 运行 exe 看报错信息

  Q: 收不到消息？
  A: 检查 wechat.bot_account 是否填对

  Q: AI 回复失败？
  A: 检查 API Key 是否正确，或在 config/settings.yaml 里换通道

五、风险提示
  个人微信自动化有封号风险，务必用小号，勿用于非法用途。
""",
        encoding="utf-8",
    )
    print(f"[4/4] {readme}")


def main():
    print("=" * 50)
    print("  微信 AI 桥接机器人 - 打包工具")
    print("=" * 50)

    # 确保 dist-app/config 存在
    DIST.mkdir(parents=True, exist_ok=True)

    pyinstaller = check_pyinstaller()
    build_exe(pyinstaller)
    assemble_dist()
    write_readme()

    print()
    print("=" * 50)
    print(f"  打包完成！发布目录：{DIST}")
    print("  把 dist-app 整个文件夹发给别人就能用")
    print("=" * 50)


if __name__ == "__main__":
    main()
