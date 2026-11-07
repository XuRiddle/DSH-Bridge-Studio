import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from test_export_all import load_core


class StudioCancellationTests(unittest.TestCase):
    def test_cancel_before_database_work_does_not_open_any_database(self):
        core = load_core()
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(core.ExportCancelled):
                core._export_chat_impl(keyword='synthetic', out_root=directory, should_cancel=lambda: True)
        core.WeChatDB.assert_not_called()

    def test_exact_contact_is_kept_and_cancel_after_read_prevents_output(self):
        core = load_core()
        with tempfile.TemporaryDirectory() as directory:
            db = Mock()
            calls = []
            def should_cancel():
                calls.append(True)
                return len(calls) > 1
            with patch.object(core, 'load_rows', return_value=[{'synthetic': True}]) as load:
                with self.assertRaises(core.ExportCancelled):
                    core._export_chat_impl(out_root=directory, db=db, contact={'username':'stable-exact-id','name':'Same Display Name'}, should_cancel=should_cancel)
                load.assert_called_once_with(db, 'stable-exact-id')
            self.assertEqual(list(Path(directory).iterdir()), [])
        self.assertFalse(issubclass(core.ExportCancelled, Exception))


if __name__ == '__main__':
    unittest.main()
