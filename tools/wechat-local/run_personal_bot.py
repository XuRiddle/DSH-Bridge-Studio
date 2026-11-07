"""Managed personal-bot launcher: private workspace, chat-only tools and shared handoff."""
from pathlib import Path
import os
from wechat_agent import config

ROOT = Path(__file__).resolve().parents[1]
os.environ['DSH_STUDIO_ROOT'] = str(ROOT.parents[1])
config.BASE_DIR = ROOT / 'data/personal-bot'
config.CONFIG_DIR = config.BASE_DIR / 'config'

from wechat_agent import main as bot_main
from chat_only_gateway import install_chat_only_gateway
install_chat_only_gateway(bot_main)

if __name__ == '__main__':
    raise SystemExit(bot_main.main())
