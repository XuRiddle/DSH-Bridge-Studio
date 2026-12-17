import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import sqlite3
import hashlib
from unittest.mock import Mock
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
        self.doCleanups()
        self.temporary.cleanup()

    def set_state(self, enabled, epoch):
        file = self.root / '.local/reply-control/state.json'
        file.parent.mkdir(parents=True, exist_ok=True)
        temporary = file.with_suffix('.tmp')
        temporary.write_text(json.dumps({'enabled': enabled, 'epoch': epoch}), encoding='utf-8')
        temporary.replace(file)

    def test_learned_timing_preserves_lines_and_does_not_cross_owner_takeover(self):
        from wechat_agent.app.pipeline.private import PrivatePipeline
        sender, settings, chat, commands = Mock(), Mock(), Mock(), Mock()
        settings.wechat.ignore_self = True
        settings.behavior.max_input_chars = 600
        settings.behavior.ack_message = ''
        settings.wechat.bot_account = 'wx_owner'
        commands.try_handle.return_value = None
        chat.resolve_private_mode.return_value = ('harness', 'ok')
        chat.private_turn.return_value = ('好耶！\n周六去吗？\n可以呀', 'harness')
        gate = self.gate
        gate.personal_profile = lambda *_, **kwargs: {'behavior': {'enough': True, 'burstMax': 2, 'quietMs': 7000, 'burstGapMs': 1200}}
        pipe = PrivatePipeline(db=Mock(),store=Mock(),commands=commands,chat_service=chat,sender=sender,settings=settings)
        msg = {'content':'hello', 'type':'文本'}
        with patch('wechat_agent.app.pipeline.private.log'), patch('wechat_agent.app.pipeline.private.time.sleep') as sleep:
            pipe.handle('friend', msg)
            self.assertEqual([c.args[1] for c in sender.enqueue.call_args_list if c.args[1]], ['好耶！','周六去吗？\n可以呀'])
            self.assertEqual(sleep.call_count, 2)
            self.assertAlmostEqual(sleep.call_args.args[0],1.2)
            sender.reset_mock()
            original = gate.personal_profile
            gate.personal_profile = lambda *_, **kwargs: {'transport': 'wechaty'}
            chat.private_turn.reset_mock()
            pipe.handle('friend', msg)
            chat.private_turn.assert_not_called()
            sender.enqueue.assert_not_called()
            gate.personal_profile = original
            sleep.side_effect = lambda *_: self.set_state(False,2)
            pipe.handle('friend', msg)
            self.assertEqual([c.args[1] for c in sender.enqueue.call_args_list if c.args[1]], [])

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

    def test_scoped_image_handoff_and_no_repeat_after_uncertain_outcome(self):
        dbfile = self.root / '.local/chat-insights/insights.sqlite'
        dbfile.parent.mkdir(parents=True)
        db = sqlite3.connect(dbfile, isolation_level=None)
        self.addCleanup(db.close)
        db.executescript("""
          CREATE TABLE persona_profiles(dataset,platform,account,peer,published_at,published);
          CREATE TABLE share_media(dataset,id,mime,digest,content,archived);
          CREATE TABLE share_outbox(id,dataset,status,updated,channel,account,peer,epoch,expires,activity,media,body,published_at,created,note,origin);
          INSERT INTO persona_profiles VALUES('d','wechat','me_abcd','friend',11,'{}');
        """)
        db.execute("INSERT INTO share_media VALUES('d','m','image/png',?,?,0)", (hashlib.sha256(b'fixture').hexdigest(),b'fixture'))
        self.gate.record('friend', {'content':'test','id':'p'},'peer')
        def queue(key,epoch=1):
            db.execute("INSERT INTO share_outbox VALUES(?,'d','queued',0,'wechat-personal','me_abcd','friend',?,?,1,'m','hello',11,0,'','manual')",
                       (key,epoch,int(time.time()*1000)+40000))
            db.execute('UPDATE share_outbox SET activity=? WHERE id=?', (len(self.gate.records('friend')),key))
        source, sessions, listener, chat = Mock(), Mock(), Mock(), Mock()
        source.self_username = 'me'
        source.nickname.return_value = 'Example'
        source.raw.search_contact.return_value = [{'username':'friend'}]
        sessions.get.return_value.listen = True
        listener.attached = ['friend']
        chat.resolve_private_mode.return_value = ('harness','')
        sender = SenderQueue()
        sender.configure_sharing('me_abcd',source,listener,sessions,chat)
        gui = sender._gui = Mock()
        uia = gui._get_uia.return_value
        uia.current_chat.return_value = 'Example'
        uia._read_edit_value.return_value = ''
        def image(path, who, verify):
            self.assertTrue(verify)
            self.assertEqual(who,'Example')
            self.assertEqual(Path(path).read_bytes(), b'fixture')
            self.gate.record('friend', {'content':'[图片]', 'id':'self-echo'}, 'self')
            return True
        gui.send_image.side_effect = image
        deliver = lambda: self.gate.dispatch_share('me_abcd', sender._deliver_share)
        queue('ok')
        self.assertEqual(deliver(),'submitted')
        self.assertIsNone(deliver())
        uia.send_text.assert_called_once_with('hello')
        queue('old',0)
        self.assertEqual(deliver(),'blocked')
        queue('busy')
        uia._read_edit_value.return_value = 'my draft'
        self.assertEqual(deliver(),'blocked')
        gui.send_image.assert_called_once()
        uia._read_edit_value.return_value = ''
        gui.send_image.side_effect = lambda *args, **kwargs: False
        queue('uncertain')
        self.assertEqual(deliver(),'unknown')
        self.assertIsNone(deliver())
        self.assertEqual(gui.send_image.call_count,2)
        self.assertEqual(uia.send_text.call_count,1)
        source.raw.search_contact.return_value = [{'username':'friend'},{'username':'other'}]
        queue('ambiguous')
        self.assertEqual(deliver(),'blocked')
        self.assertEqual(gui.send_image.call_count,2)
        source.raw.search_contact.return_value = [{'username':'friend'}]
        self.gate.active_keys.add('friend')
        queue('during-chat')
        self.assertEqual(deliver(),'blocked')
        queue('reaction')
        db.execute("UPDATE share_outbox SET origin='reaction',body='' WHERE id='reaction'")
        gui.send_image.side_effect = lambda *args, **kwargs: True
        self.assertEqual(deliver(),'submitted')
        self.assertEqual(gui.send_image.call_count,3)
        self.assertEqual(uia.send_text.call_count,1)
        sender.enqueue('fixture', '', chat_id='friend')
        self.assertEqual(sender.size, 0)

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
