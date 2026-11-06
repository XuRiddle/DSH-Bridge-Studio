"""Launch the pinned exporter with its default output under the deployment data directory."""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "projects" / "wechat-chat-export"))

import app


if __name__ == "__main__":
    output = ROOT / "data" / "exports"
    output.mkdir(parents=True, exist_ok=True)
    application = app.App()
    application.out_var.set(str(output))
    application.mainloop()
