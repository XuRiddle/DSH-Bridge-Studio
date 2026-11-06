import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCANNER = Path(__file__).resolve().parents[3] / "scripts/scan-sensitive.py"


class SourceScanTests(unittest.TestCase):
    def test_ignored_runtime_stays_local_and_a_forced_index_entry_is_rejected(self):
        with tempfile.TemporaryDirectory(prefix="studio-source-scan-") as temporary:
            root = Path(temporary)
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            (root / ".gitignore").write_text("/runtime/\n/.local/\napps/control-center/data/\n", encoding="utf-8")
            (root / "safe.txt").write_text("public source", encoding="utf-8")
            for directory in [root / "runtime/qq/dsh-qq-bridge", root / ".local", root / "apps/control-center/data/logs"]:
                directory.mkdir(parents=True)
            (root / ".local/installations.json").write_text(json.dumps({"qqRoot": str(root / "runtime/qq")}), encoding="utf-8")
            private = root / "runtime/qq/dsh-qq-bridge/config.json"
            private.write_text(json.dumps({"consoleToken": "synthetic-local-only-credential"}), encoding="utf-8")
            (root / "apps/control-center/data/logs/native.log").write_text("synthetic-local-only-credential", encoding="utf-8")
            result = subprocess.run([sys.executable, str(SCANNER), str(root)], capture_output=True, text=True, check=True)
            self.assertTrue(json.loads(result.stdout)["passed"])
            self.assertEqual(json.loads(result.stdout)["files"], 2)
            subprocess.run(["git", "-C", str(root), "add", "-f", str(private)], check=True, capture_output=True)
            result = subprocess.run([sys.executable, str(SCANNER), str(root), "--staged"], capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            issues = json.loads(result.stdout)["issues"]
            self.assertIn("forbidden-runtime-or-data-file", {item["kind"] for item in issues})
            self.assertIn("exact-live-credential", {item["kind"] for item in issues})
            self.assertNotIn("synthetic-local-only-credential", result.stdout)


if __name__ == "__main__":
    unittest.main()
