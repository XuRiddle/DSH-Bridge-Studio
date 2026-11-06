import importlib.util
import os
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
SPEC = importlib.util.spec_from_file_location("studio_exporter", ROOT / "tools/wechat-chat-export/exporter_core.py")
CORE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CORE)


class AppDataTests(unittest.TestCase):
    def test_override_routes_models_tools_and_cache_without_replacing_localappdata(self):
        target = ROOT / "runtime/wechat-media"
        with patch.dict(os.environ, {"WECHAT_EXPORT_APPDATA_DIR": str(target), "LOCALAPPDATA": "C:/OtherApplicationData"}):
            self.assertEqual(CORE._persistent_app_data_dir(), target.resolve())
            self.assertEqual(CORE._persistent_sensevoice_dir(), target.resolve() / "models/sensevoice")
            self.assertEqual(CORE._persistent_asr_cache_path(), target.resolve() / "cache/voice_asr_cache.json")
            self.assertEqual(os.environ["LOCALAPPDATA"], "C:/OtherApplicationData")

    def test_default_installation_keeps_its_original_appdata_convention(self):
        with patch.dict(os.environ, {"WECHAT_EXPORT_APPDATA_DIR": "", "LOCALAPPDATA": "C:/AppData"}):
            self.assertEqual(CORE._persistent_app_data_dir(), Path("C:/AppData/WeChat-Chat-Export-for-LLM"))


if __name__ == "__main__":
    unittest.main()
