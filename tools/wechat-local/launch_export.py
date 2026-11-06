"""Run the exporter with project-local models and a cooperative, idle-only close."""
from pathlib import Path
import atexit
import json
import os
import sys
import time
from tkinter import messagebox

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("WECHAT_EXPORT_APPDATA_DIR", str(ROOT.parent / "wechat-media"))
sys.path.insert(0, str(ROOT / "projects" / "wechat-chat-export"))
import app


def launch():
    output = ROOT / "data" / "exports"
    output.mkdir(parents=True, exist_ok=True)
    control = ROOT / "data" / "export-control"
    control.mkdir(parents=True, exist_ok=True)
    status_file, stop_file = control / "status.json", control / "stop.json"
    stop_file.unlink(missing_ok=True)
    application = app.App()
    application.out_var.set(str(output))

    def busy():
        return bool(application.export_btn.instate(["disabled"]))

    def cleanup():
        try:
            if json.loads(status_file.read_text(encoding="utf-8")).get("pid") == os.getpid():
                status_file.unlink(missing_ok=True)
        except (OSError, ValueError):
            pass

    atexit.register(cleanup)

    def close():
        if busy():
            messagebox.showinfo("导出仍在进行", "请等待导出或资源处理完成后再关闭。", parent=application)
        else:
            application.destroy()

    application.protocol("WM_DELETE_WINDOW", close)

    def heartbeat():
        now = int(time.time() * 1000)
        state = {"pid": os.getpid(), "busy": busy(), "updatedAt": now}
        temporary = status_file.with_suffix(".tmp")
        temporary.write_text(json.dumps(state), encoding="utf-8")
        temporary.replace(status_file)
        try:
            request = json.loads(stop_file.read_text(encoding="utf-8"))
            stop_file.unlink(missing_ok=True)
            if request.get("pid") == os.getpid() and 0 <= now - request.get("requestedAt", 0) < 10000 and not busy():
                application.destroy()
                return
        except (OSError, ValueError):
            pass
        application.after(500, heartbeat)

    application.after(100, heartbeat)
    application.mainloop()


if __name__ == "__main__":
    launch()
