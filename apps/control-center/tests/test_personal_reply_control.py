import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'plugins/wechat-personal/src'))
from wechat_agent.infra import studio_reply
from wechat_agent.infra.wechat.gui import SenderQueue
from wechat_agent.infra.llm.dsh import HeadlessGateway


class PersonalControlTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='studio-personal-test-')
        self.root = Path(self.temporary.name)
        file = self.root / 'packages/reply-control/python.py'
        file.parent.mkdir(parents=True)
        file.write_bytes((ROOT / 'packages/reply-control/python.py').read_bytes())
        self.environment = patch.dict(os.environ, {'DSH_STUDIO_ROOT': str(self.root)})
        self.environment.start()
        studio_reply._gate = None
        studio_reply._loaded = False
        self.gate = studio_reply.get_gate()
        self.set_state(True, 1)

    def tearDown(self):
        self.gate.close()
        studio_reply._gate = None
        studio_reply._loaded = False
        self.environment.stop()
        self.temporary.cleanup()

    def set_state(self, enabled, epoch):
        file = self.root / '.local/reply-control/state.json'
        file.parent.mkdir(parents=True, exist_ok=True)
        temporary = file.with_suffix('.tmp')
        temporary.write_text(json.dumps({'enabled': enabled, 'epoch': epoch}), encoding='utf-8')
        temporary.replace(file)

    def test_queued_gui_send_does_not_cross_pause_and_resume(self):
        sender = SenderQueue()
        sender.enqueue('Fixture Friend', 'old queued reply', chat_id='fixture')
        task = sender._q.get_nowait()
        calls = []
        sender._send_via_uia = lambda *args: calls.append(args) or True
        self.set_state(False, 2)
        self.set_state(True, 3)
        sender._send_with_retry(*task)
        self.assertEqual(calls, [])

    def test_silence_result_is_never_enqueued(self):
        sender = SenderQueue()
        sender.enqueue('Fixture Friend', '[STUDIO_NO_REPLY]', chat_id='fixture')
        self.assertEqual(sender.size, 0)

    def test_gui_rechecks_after_window_initialization_before_typing(self):
        sender = SenderQueue()
        sender._task_lease = self.gate.lease()
        class GUI:
            def _get_uia(inner):
                raise AssertionError('Must not operate the window after takeover')
        def initialize():
            self.set_state(False, 2)
            return GUI()
        sender._ensure_gui = initialize
        with self.assertRaises(Exception):
            sender._send_via_uia('synthetic reply', 'Fixture Friend')

    def test_owned_headless_generation_is_terminated_after_an_epoch_change(self):
        script = self.root / 'synthetic_sleep.py'
        script.write_text('import time; time.sleep(30); print("synthetic result")', encoding='utf-8')
        gateway = HeadlessGateway(sys.executable, str(script), str(self.root), timeout=40)
        errors = []
        def generate():
            try:
                gateway.call('synthetic prompt')
            except BaseException as error:
                errors.append(error)
        thread = threading.Thread(target=generate)
        thread.start()
        time.sleep(.25)
        self.set_state(False, 2)
        self.set_state(True, 3)
        thread.join(timeout=4)
        self.assertFalse(thread.is_alive())
        self.assertEqual(type(errors[0]).__name__, 'ReplyPaused')

    def test_current_generation_can_send_through_the_guarded_gui_boundary(self):
        sender = SenderQueue()
        calls = []
        class UIA:
            def current_chat(inner): return 'Fixture Friend'
            def send_text(inner, text): calls.append(text); return True
        class GUI:
            def is_alive(inner): return True
            def _get_uia(inner): return UIA()
        sender._gui = GUI()
        sender.enqueue('Fixture Friend', 'fresh synthetic reply', chat_id='fixture')
        sender._send_with_retry(*sender._q.get_nowait())
        self.assertEqual(calls, ['fresh synthetic reply'])


if __name__ == '__main__':
    unittest.main()
