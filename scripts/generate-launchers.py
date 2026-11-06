"""Generate the reviewed root launchers; every command is a fixed allowlisted operation."""
from pathlib import Path
import sys

COMMANDS = {
    "Start-All": ("start", "all"), "Stop-All": ("stop", "all"),
    "Start-SnowLuma": ("start", "snowluma"), "Stop-SnowLuma": ("stop", "snowluma"),
    "Start-QQ-Bridge": ("start", "qq"), "Stop-QQ-Bridge": ("stop", "qq"),
    "Start-QQ-Main": ("start", "qq-main"), "Stop-QQ-Main": ("stop", "qq-main"),
    "Start-QQ-Small": ("start", "qq-small"), "Stop-QQ-Small": ("stop", "qq-small"),
    "Start-WeChat-Bridge": ("start", "wechat-personal"), "Stop-WeChat-Bridge": ("stop", "wechat-personal"),
    "Start-QQ-Chat-Exporter": ("start", "qq-exporter"), "Stop-QQ-Chat-Exporter": ("stop", "qq-exporter"),
    "Start-QQ-Chat-Viewer": ("start", "qq-viewer"), "Stop-QQ-Chat-Viewer": ("stop", "qq-viewer"),
    "Start-WeChat-Chat-Exporter": ("start", "wechat-export"), "Stop-WeChat-Chat-Exporter": ("stop", "wechat-export"),
    "Stop-Bridge-Studio": ("stop-control", ""),
    "Build-WeChat-Prompt": ("open", "wechat-prompt"), "Process-QQ-Records": ("open", "qq-process"),
    "Stop-Record-Processing": ("stop-processing", ""), "Check-Bridge-Studio": ("status", ""),
    "Open-WeChat-Exports": ("open", "exports"), "Open-QQ-Exports": ("open", "qq-exports"),
}


def generate(root):
    for name, (action, service) in COMMANDS.items():
        extra = "" if not service else f' -Service "{service}"'
        text = (
            '@echo off\nchcp 65001 >nul\nsetlocal\n'
            + ('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\\start-control-center.ps1"\nif errorlevel 1 exit /b 1\n' if name == 'Start-All' else '')
            +
            f'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\\control.ps1" -Action "{action}"{extra}\n'
            'set "studio_exit=%errorlevel%"\n'
            'if not "%studio_exit%"=="0" pause\n'
            'exit /b %studio_exit%\n'
        )
        (root / f"{name}.cmd").write_bytes(text.replace("\n", "\r\n").encode("utf-8"))
    print(f"Generated root launchers: {len(COMMANDS)}")


if __name__ == "__main__":
    generate(Path(sys.argv[1]).resolve())
