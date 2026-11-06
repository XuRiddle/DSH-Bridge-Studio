import json
from pathlib import Path
import tempfile
import unittest

from build_persona import build_draft, select_self_messages


def message(**changes):
    row = {
        "is_self": True, "sender_username": "wxid_self", "sender_status": "resolved",
        "type_code": 1, "time": "2026-10-01 12:00:00", "content": "好呀\n我晚点再看",
        "server_id": "123", "local_id": 1, "source_db": "message_0.db",
    }
    row.update(changes)
    return row


class SelfPersonaTest(unittest.TestCase):
    def test_identity_quotes_deduplication_and_newlines(self):
        rows = [message(), message(), message(is_self=False, content="对方的独特用词"),
                message(is_self=None, content="未知身份"), message(type_code=49, content="引用了别人的原话"),
                message(sender_status="unmapped_sender_id", content="不能猜身份")]
        messages, report = select_self_messages({"messages": rows})
        self.assertEqual(len(messages), 1)
        self.assertEqual(messages[0].content, "好呀\n我晚点再看")
        self.assertEqual(report["skipped"]["duplicate_server_id"], 1)
        self.assertEqual(sum(report["skipped"].values()), 5)

    def test_mixed_accounts_and_no_known_self_are_rejected(self):
        with self.assertRaises(ValueError):
            select_self_messages({"messages": [message(), message(sender_username="wxid_other")]})
        with self.assertRaises(ValueError):
            select_self_messages({"messages": [message(is_self=None)]})

    def test_export_bom_read_only_and_existing_output_protection(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "export.json"
            source.write_text(json.dumps({"messages": [message(), message(is_self=False, content="不应进入本人样本")]}), encoding="utf-8-sig")
            before = source.read_bytes()
            output = root / "draft"
            report = build_draft(source, output)
            self.assertEqual(source.read_bytes(), before)
            self.assertFalse(report["network_used"])
            draft = (output / "my-wechat-prompt.txt").read_text(encoding="utf-8")
            self.assertNotIn("不应进入本人样本", draft)
            self.assertTrue((output / "manifest.json").exists())
            with self.assertRaises(FileExistsError):
                build_draft(source, output)


if __name__ == "__main__":
    unittest.main()
