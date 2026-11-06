"""Owner-invoked local processing; never uploads or edits original chat exports."""
from datetime import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import tkinter as tk
from tkinter import filedialog, messagebox
import uuid


def main():
    action, studio_arg = sys.argv[1:3]
    if action not in {"wechat-prompt", "qq-process"}:
        raise ValueError("Unknown processing action")
    studio = Path(studio_arg).resolve()
    mapping = json.loads((studio / ".local/installations.json").read_text(encoding="utf-8-sig"))
    wechat, qq = Path(mapping["wechatRoot"]), Path(mapping["qqRoot"])
    root = tk.Tk()
    root.withdraw()
    child = None
    controls = studio / ".local/processing"
    controls.mkdir(parents=True, exist_ok=True)
    stop_file = controls / f"{os.getpid()}.stop"
    stop_file.unlink(missing_ok=True)

    def check_stop():
        if stop_file.exists():
            stop_file.unlink(missing_ok=True)
            if child is not None and child.poll() is None:
                child.terminate()
                child.wait(timeout=8)
            root.destroy()
            return
        root.after(300, check_stop)

    root.after(300, check_stop)
    suffix = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
    if action == "wechat-prompt":
        source = filedialog.askopenfilename(title="选择包含本人身份标记的微信聊天 JSON", initialdir=wechat / "data/exports", filetypes=[("JSON", "*.json")])
        if not source:
            root.destroy()
            return
        output = wechat / "data/persona" / suffix
        command = [str(wechat / "runtime/venv-persona/Scripts/python.exe"), "-B", str(wechat / "ops/build_persona.py"), source, "--out-dir", str(output)]
    else:
        if not messagebox.askokcancel("处理已有 QQ 导出", "从本机已整理的 QQ 记录生成一份新的表达风格分析。只处理此前配置的本人消息，原始导出保持完整。继续吗？"):
            root.destroy()
            return
        output = qq / "chat-exports/analysis" / suffix
        command = [str(wechat / "runtime/venv-persona/Scripts/python.exe"), "-B", str(qq / "ops/analyze-qq-style.py"), "profile", "--out", str(output)]
    root.deiconify()
    root.title("正在本机处理聊天记录")
    tk.Label(root, text="正在生成新的草稿，请稍候。\n原始聊天文件会保留。", padx=36, pady=30).pack()
    child = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)

    def close():
        if child.poll() is None and not messagebox.askokcancel("停止处理", "将停止本次草稿生成，未完成的草稿目录会保留。继续吗？"):
            return
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=8)
        root.destroy()

    root.protocol("WM_DELETE_WINDOW", close)

    def poll():
        result = child.poll()
        if result is None:
            root.after(300, poll)
            return
        if result:
            messagebox.showerror("处理未完成", "输入格式或本人身份标记未通过检查。请核对所选导出文件及处理工具要求。", parent=root)
        else:
            os.startfile(str(output))
            messagebox.showinfo("草稿已生成", f"输出目录：\n{output}\n\n请本人审阅后再用于自动回复。", parent=root)
        root.destroy()

    root.after(300, poll)
    root.mainloop()


if __name__ == "__main__":
    main()
