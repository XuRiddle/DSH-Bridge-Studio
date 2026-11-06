"""Validate explicit contact configuration before connecting the personal account."""
from pathlib import Path
import sys
import yaml


def main() -> int:
    config_dir = Path(sys.argv[1])
    settings = yaml.safe_load((config_dir / "settings.yaml").read_text(encoding="utf-8"))
    account = settings.get("wechat", {})
    targets = [account.get("master_chat", ""), *account.get("group_chats", [])]
    if not any(str(target).strip() for target in targets):
        print("尚未设置联系人：请在 settings.yaml 中填写 master_chat 或 group_chats。")
        return 2
    if not str(account.get("self_nick", "")).strip():
        print("尚未填写 self_nick（电脑端微信本人的昵称）。")
        return 2
    if not str(account.get("bot_account", "")).strip():
        print("尚未填写 bot_account（登录账号的数据目录名），请先确认目标账号，避免读错。")
        return 2
    print("目标联系人与账号配置完整；继续启动会读取该账号消息并按配置回复。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
