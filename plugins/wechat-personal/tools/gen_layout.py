# -*- coding: utf-8 -*-
"""布局配置工具：确保微信布局配置匹配当前窗口，避免 OCR 校准卡死。

背景：本机 WinRT OCR 不可用（调用挂起），而 wechatauto 在"布局配置与窗口
尺寸不匹配"时会触发 OCR 校准（卡死）。本模块用库内置默认比例 + 当前窗口
尺寸直接生成配置，让库认为"已校准过"从而跳过 OCR。

用法：
1. 作为脚本运行：python gen_layout.py  （强制重新生成一次）
2. 作为模块 import：gen_layout.ensure_layout()  （检查，不匹配才重新生成）
"""
import ctypes
import json
import os
import sys
import time

from wechatauto import guia

u = ctypes.windll.user32


def find_windows_by_class_prefix(prefix):
    """按类名前缀枚举顶级窗口，返回句柄列表"""
    found = []
    WNDENUMPROC = ctypes.WINFUNCTYPE(
        ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

    def cb(hwnd, lparam):
        buf = ctypes.create_unicode_buffer(256)
        u.GetClassNameW(hwnd, buf, 256)
        if buf.value.startswith(prefix):
            found.append(hwnd)
        return True

    u.EnumWindows(WNDENUMPROC(cb), 0)
    return found


def get_rect(hwnd):
    """获取窗口矩形 (left, top, right, bottom)"""
    class RECT(ctypes.Structure):
        _fields_ = [
            ("left", ctypes.c_long),
            ("top", ctypes.c_long),
            ("right", ctypes.c_long),
            ("bottom", ctypes.c_long),
        ]
    r = RECT()
    u.GetWindowRect(hwnd, ctypes.byref(r))
    return r.left, r.top, r.right, r.bottom


def _current_window_size():
    """返回当前微信窗口尺寸 (w, h)，找不到返回 (None, None)"""
    render_windows = find_windows_by_class_prefix(guia.WX_RENDER_WIN_CLASS_PREFIX)
    main_windows = find_windows_by_class_prefix(guia.WX_MAIN_WIN_CLASS_PREFIX)
    if not main_windows:
        return None, None
    hwnd = render_windows[0] if render_windows else main_windows[0]
    l, t, r, b = get_rect(hwnd)
    return r - l, b - t


def _write_layout(render_w, render_h):
    """用默认比例写布局配置文件"""
    layout = {
        "machine": guia._machine_id(),
        "sidebar_ratio": guia.SIDEBAR_RATIO,
        "send_button_ratio": list(guia.SEND_BUTTON_RATIO),
        "render_w": render_w,
        "render_h": render_h,
        "date": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    path = guia._layout_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(layout, f, ensure_ascii=False, indent=2)
    return path


def ensure_layout():
    """
    检查布局配置是否匹配当前微信窗口尺寸；不匹配则用默认比例重新生成。
    返回 True 表示布局可用（不需要 OCR 校准）。
    注意：窗口最小化时会先恢复窗口再测尺寸，避免把"最小化的小尺寸"
    错误写进布局配置（否则窗口恢复后又触发 OCR 校准卡死）。
    """
    # 1. 若微信窗口处于最小化状态，先恢复（发送本来就需要窗口可见）
    SW_RESTORE = 9
    main_windows = find_windows_by_class_prefix(guia.WX_MAIN_WIN_CLASS_PREFIX)
    for hwnd in main_windows:
        try:
            if u.IsIconic(hwnd):
                u.ShowWindow(hwnd, SW_RESTORE)
                time.sleep(0.6)
                break
        except Exception:
            continue

    w, h = _current_window_size()
    if w is None:
        return False
    # 读现有配置，判断是否匹配（阈值与 guia._load_layout 一致：>15% 视为不匹配）
    path = guia._layout_path()
    if os.path.isfile(path):
        try:
            with open(path, encoding="utf-8") as f:
                d = json.load(f)
            old_w = float(d.get("render_w", 0) or 0)
            if old_w > 0 and abs(old_w - w) / max(w, 1) <= 0.15:
                return True  # 匹配，无需重新生成
        except Exception:
            pass
    # 不匹配：用默认比例重新生成（不调 OCR）
    try:
        _write_layout(w, h)
        print(f"[布局] 窗口尺寸变化，已自动重新生成布局配置 {w}x{h}", flush=True)
        return True
    except Exception as e:
        print(f"[布局] 重新生成失败：{e}", flush=True)
        return False


def main():
    """强制重新生成一次布局配置"""
    render_windows = find_windows_by_class_prefix(guia.WX_RENDER_WIN_CLASS_PREFIX)
    main_windows = find_windows_by_class_prefix(guia.WX_MAIN_WIN_CLASS_PREFIX)
    if not main_windows:
        print("错误：找不到微信主窗口，请先打开微信并登录")
        sys.exit(1)
    hwnd = render_windows[0] if render_windows else main_windows[0]
    l, t, r, b = get_rect(hwnd)
    render_w, render_h = r - l, b - t
    print(f"找到微信窗口：主窗口 {len(main_windows)} 个，渲染窗口 {len(render_windows)} 个")
    print(f"使用 hwnd={hwnd}，渲染区域尺寸 {render_w}x{render_h}")
    path = _write_layout(render_w, render_h)
    print("✅ 已写入布局配置：", path)


if __name__ == "__main__":
    main()
