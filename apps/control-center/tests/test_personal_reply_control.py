import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import sqlite3
import hashlib
from datetime import datetime, timezone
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

    def set_busy(self, chance, minutes):
        (self.gate.directory / 'busy.json').write_text(json.dumps({
            'revision': 1, 'probability': chance, 'minMinutes': minutes, 'maxMinutes': minutes
        }), encoding='utf-8')

    @staticmethod
    def window(start='23:00', end='07:00', *, days=(1,), reply=0, busy=0, minutes=1):
        return {'label': '测试时段', 'days': list(days), 'start': start, 'end': end,
                'replyProbability': reply, 'probability': busy,
                'minMinutes': minutes, 'maxMinutes': minutes}

    def set_windows(self, general, *, relation=(), contact=()):
        file = self.root / '.local/chat-insights/insights.sqlite'
        file.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(file, isolation_level=None)
        self.addCleanup(db.close)
        db.executescript("""
            CREATE TABLE busy_schedules(scope, windows);
            CREATE TABLE rules(platform, account, peer, contact_windows, relation_windows, policy);
            CREATE VIEW busy_windows AS SELECT * FROM rules;
            CREATE VIEW busy_effective AS SELECT platform, account, peer, policy FROM rules;
        """)
        db.execute("INSERT INTO busy_schedules VALUES('global', ?)", (json.dumps(general),))
        db.execute("INSERT INTO rules VALUES('wechat','wx_owner','a',?,?,NULL)",
                   (json.dumps(contact), json.dumps(relation)))
        return db

    def private_listener(self, sender=None):
        from wechat_agent.app.pipeline.private import PrivatePipeline
        from wechat_agent.infra.wechat.listener import ListenerAdapter
        for logger in ('wechat_agent.app.pipeline.private.log', 'wechat_agent.infra.wechat.listener.log'):
            quiet = patch(logger)
            quiet.start()
            self.addCleanup(quiet.stop)
        db, settings, chat, commands = Mock(), Mock(), Mock(), Mock()
        sender = sender or Mock()
        settings.wechat.ignore_self = True
        settings.wechat.bot_account = 'wx_owner'
        settings.behavior.max_input_chars = 100
        settings.behavior.ack_message = '先确认'
        db.is_self_sender.side_effect = lambda msg, _: msg['sender_id'] == 2
        db.nickname.side_effect = lambda key: key
        commands.try_handle.side_effect = lambda key, text, **kw: '状态正常' if text == '/status' else None
        chat.resolve_private_mode.side_effect = lambda key, text: ('harness', text)
        chat.private_turn.return_value = ('已回复', 'harness')
        pipeline = PrivatePipeline(db=db, store=Mock(), commands=commands, chat_service=chat,
                                   sender=sender, settings=settings)
        with patch('wechat_agent.infra.wechat.listener.Listener'):
            listener = ListenerAdapter(db)
        for peer in ('a', 'b'):
            listener.register(peer, lambda msg, source, key=peer: pipeline.handle(key, msg, source))

        def receive(peer, text, *, own=False):
            message = {'content': text, 'type': '文本', 'sender_id': 2 if own else 3,
                       'id': str(len(self.gate.records(peer)) + 1)}
            self.gate.callbacks[peer](message, listener)
        return listener, receive, commands, chat, sender

    def test_busy_draws_validate_and_honor_probability_and_minute_bounds(self):
        delay = sys.modules['studio_reply_control'].busy_delay_ms
        config = {'revision': 0, 'probability': 25, 'minMinutes': .5, 'maxMinutes': 3}
        with patch('random.random', side_effect=[.25, .24, .5]) as draw:
            for change in ({'probability': 0}, {'probability': -1}, {'probability': 101},
                           {'revision': True}, {'minMinutes': -1}, {'maxMinutes': 0},
                           {'maxMinutes': 1441}, {'maxMinutes': float('nan')}, {'probability': '1'}):
                self.assertEqual(delay({**config, **change}), 0)
            self.assertEqual(delay(None), 0)
            self.assertEqual(delay({**config, 'probability': 100, 'maxMinutes': .5}), 30000)
            draw.assert_not_called()
            self.assertEqual(delay(config), 0)
            self.assertEqual(delay(config), 105000)
            self.assertEqual(draw.call_count, 3)

    def test_busy_policy_uses_exact_account_and_peer_without_requiring_published_persona(self):
        _, receive, _, chat, _ = self.private_listener()
        self.set_busy(100, 2)
        file = self.root / '.local/chat-insights/insights.sqlite'
        self.assertEqual(self.gate.busy_policy('wx_owner', 'a')['minMinutes'], 2)
        self.assertFalse(file.exists())
        file.parent.mkdir(parents=True)
        db = sqlite3.connect(file)
        self.addCleanup(db.close)
        db.execute('CREATE TABLE old_dataset(id)')
        self.assertEqual(self.gate.busy_policy('wx_owner', 'a')['minMinutes'], 2)
        db.executescript('CREATE TABLE rules(platform,account,peer,policy); CREATE VIEW busy_effective AS SELECT * FROM rules;')
        immediate = json.dumps({'revision': 1, 'probability': 0, 'minMinutes': 1, 'maxMinutes': 5})
        db.executemany('INSERT INTO rules VALUES(?,?,?,?)', [
            ('wechat', 'wx_owner', 'a', immediate), ('wechat', 'wx_owner', 'b', None),
            ('wechat', 'wx_other', 'b', immediate), ('qq', 'wx_owner', 'b', immediate)])
        db.commit()
        with patch('threading.Timer') as timer:
            receive('a', '第一句')
            timer.assert_not_called()
            self.assertEqual(chat.private_turn.call_args.args, ('a', '第一句'))
            receive('b', '第二句')
            self.assertEqual(timer.call_args.args[0], 120)
            self.set_busy(0, 1)
            db.execute("UPDATE rules SET policy=? WHERE account='wx_owner' AND peer='a'",
                       [json.dumps({'revision': 2, 'probability': 100, 'minMinutes': .5, 'maxMinutes': .5})])
            db.commit()
            receive('a', '新规则')
            self.assertEqual(timer.call_args.args[0], 30)
            wake = timer.call_args.args[1]
            db.execute('DELETE FROM rules')
            db.commit()
            receive('a', '继续补充')
            self.assertEqual(timer.call_count, 2)
            wake()
            self.assertEqual(chat.private_turn.call_args.args, ('a', '新规则\n继续补充'))
            receive('a', '已恢复继承')
            self.assertEqual(chat.private_turn.call_args.args, ('a', '已恢复继承'))

    def test_sunday_night_uses_beijing_time_and_exclusive_monday_end(self):
        self.set_windows([self.window(days=(7,))])
        def quiet_at(day, hour, minute, second=0):
            # January 4, 2026 is Sunday. Supply UTC instants independent of host timezone.
            stamp = datetime(2026, 1, day, hour, minute, second, tzinfo=timezone.utc).timestamp()
            with patch('time.time', return_value=stamp):
                return self.gate.quiet_now('wx_any', 'unimported')
        self.assertFalse(quiet_at(3, 22, 59))
        self.assertFalse(quiet_at(4, 14, 59, 59))
        self.assertTrue(quiet_at(4, 15, 0))
        self.assertTrue(quiet_at(4, 22, 59, 59))
        self.assertFalse(quiet_at(4, 23, 0))
        self.assertFalse(quiet_at(5, 15, 0))
        self.assertFalse(self.gate.quiet_now('wx_any', 'group@chatroom'))

    def test_windows_resolve_contact_relation_global_then_ordinary_with_live_updates(self):
        db = self.set_windows([self.window('08:00', '12:00')],
                              relation=[self.window('09:00', '11:00', reply=60, busy=80, minutes=6)],
                              contact=[self.window('09:30', '10:00', reply=100)])
        ordinary = {'revision': 1, 'probability': 100, 'minMinutes': 15, 'maxMinutes': 15}
        db.execute('UPDATE rules SET policy=?', (json.dumps(ordinary),))
        def policy(clock, account='wx_owner', peer='a'):
            with patch('studio_reply_control._window_now', return_value=(1, clock)):
                return self.gate.busy_policy(account, peer)
        self.assertEqual(policy('08:30')['replyProbability'], 0)
        self.assertEqual(policy('09:00')['probability'], 80)
        self.assertEqual(policy('09:30')['replyProbability'], 100)
        self.assertEqual(policy('09:30')['probability'], 0)
        self.assertEqual(policy('09:30', account='wx_else')['replyProbability'], 0)
        self.assertEqual(policy('09:30', peer='b')['replyProbability'], 0)
        self.assertEqual(policy('10:00')['replyProbability'], 60)
        self.assertEqual(policy('12:00'), ordinary)
        db.execute('UPDATE rules SET contact_windows=NULL')
        self.assertEqual(policy('09:30')['replyProbability'], 60)
        db.execute('UPDATE rules SET relation_windows=NULL')
        self.assertEqual(policy('09:30')['replyProbability'], 0)
        db.execute('DELETE FROM busy_schedules')
        self.assertEqual(policy('09:30'), ordinary)

    def test_reply_and_delay_draws_are_separate_and_never_repeat_for_followup_or_release(self):
        _, receive, _, chat, sender = self.private_listener()
        self.set_windows([self.window('08:00', '12:00', reply=40, busy=70, minutes=1.5)])
        with patch('studio_reply_control._window_now', return_value=(1, '09:00')), \
                patch('random.random', side_effect=[.40, .39, .69, .39, .70]) as draw, \
                patch('threading.Timer') as timer:
            receive('a', '这条不回')
            chat.private_turn.assert_not_called()
            sender.enqueue.assert_not_called()
            timer.assert_not_called()
            self.assertEqual(draw.call_count, 1)
            receive('a', '这一条等待')
            self.assertEqual(timer.call_args.args[0], 90)
            receive('a', '追发')
            timer.assert_called_once()
            timer.call_args.args[1]()
            self.assertEqual(draw.call_count, 3)
            self.assertEqual(chat.private_turn.call_args.args, ('a', '这一条等待\n追发'))
            receive('a', '这一条正常回复')
            self.assertEqual(draw.call_count, 5)
            self.assertEqual(chat.private_turn.call_args.args, ('a', '这一条正常回复'))
            self.assertEqual(len(self.gate.records('a')), 4)

    def test_sleep_suppresses_new_turns_and_expiring_or_interrupted_waits_but_keeps_commands(self):
        _, receive, _, chat, sender = self.private_listener()
        self.set_busy(100, 10)
        self.set_windows([self.window()])
        with patch('studio_reply_control._window_now') as clock, \
                patch('random.random', side_effect=AssertionError('unexpected draw')), \
                patch('threading.Timer') as timer:
            clock.return_value = (1, '22:58')
            receive('a', '等待中')
            first = timer.call_args.args[1]
            receive('b', '等一会')
            second = timer.call_args.args[1]
            clock.return_value = (1, '23:00')
            first()
            receive('b', '睡眠中追发')
            receive('a', '夜间来信')
            self.assertEqual(timer.call_count, 2)
            self.assertFalse(self.gate._busy)
            sender.enqueue.assert_not_called()
            receive('a', '/status')
            sender.enqueue.assert_called_once_with('a', '状态正常', chat_id='a')
            clock.return_value = (2, '07:01')
            second()
            chat.private_turn.assert_not_called()
            self.assertEqual(len(self.gate.records('a')), 3)
            self.assertEqual(len(self.gate.records('b')), 2)

    def test_sleep_after_generation_or_during_gui_preparation_cancels_auto_tasks_only(self):
        sender = SenderQueue()
        _, receive, _, chat, _ = self.private_listener(sender)
        self.set_windows([self.window()])
        with patch('studio_reply_control._window_now') as clock:
            def generate(*args, **kwargs):
                clock.return_value = (1, '23:00')
                return '回复文本', 'harness'
            chat.private_turn.side_effect = generate
            clock.return_value = (1, '22:59')
            receive('a', '跨时段生成')
            self.assertEqual(sender.size, 1)  # Earlier ack only. The completed body was suppressed.
            ack = sender._q.get_nowait()
            self.assertFalse(self.gate.valid(ack[3]))
            with patch.object(sender, '_send_via_uia') as submit:
                sender._send_with_retry(*ack)
                submit.assert_not_called()
            receive('a', '/status')
            self.assertTrue(self.gate.valid(sender._q.get_nowait()[3]))
            sender.enqueue('a', '手动', chat_id='a')
            self.assertTrue(self.gate.valid(sender._q.get_nowait()[3]))

            clock.return_value = (1, '22:59')
            chat.private_turn.side_effect = None
            receive('a', '排队后进入睡眠')
            sender._q.get_nowait()
            task = sender._q.get_nowait()
            uia = Mock()
            def opening():
                clock.return_value = (2, '04:00')
                return 'a'
            uia.current_chat.side_effect = opening
            sender._gui = Mock()
            sender._gui._get_uia.return_value = uia
            sender._send_with_retry(*task)
            uia.current_chat.assert_called_once()
            uia.send_text.assert_not_called()

    def test_malformed_window_skips_reply_without_exposing_saved_text(self):
        _, receive, _, chat, sender = self.private_listener()
        db = self.set_windows([])
        for value in ('not-json-canary', json.dumps([{**self.window(), 'days': [2, 2]}]),
                      json.dumps([{**self.window(), 'replyProbability': '100'}])):
            db.execute('UPDATE busy_schedules SET windows=?', [value])
            with self.assertWarns(RuntimeWarning) as result:
                receive('a', '坏配置')
            self.assertNotIn('canary', str(result.warning))
        chat.private_turn.assert_not_called()
        sender.enqueue.assert_not_called()

    def test_busy_private_merges_followups_once_without_blocking_other_chats_or_acknowledging_early(self):
        _, receive, commands, chat, sender = self.private_listener()
        self.set_busy(100, 2.5)
        with patch('threading.Timer') as timer:
            receive('a', '周末？')
            seconds, wake = timer.call_args.args
            self.assertEqual(seconds, 150)
            self.set_busy(0, 1)
            receive('a', '一起吃饭？')
            timer.assert_called_once()
            sender.enqueue.assert_not_called()
            chat.private_turn.assert_not_called()
            self.assertFalse(self.gate.active_keys)
            self.assertFalse((self.gate.directory / 'send-lock').exists())
            receive('b', '现在有空吗')
            self.assertEqual(chat.private_turn.call_args.args, ('b', '现在有空吗'))
            self.assertEqual([args.args[1] for args in sender.enqueue.call_args_list], ['先确认', '已回复'])
            wake()
            wake()
            self.assertEqual(chat.private_turn.call_args.args, ('a', '周末？\n一起吃饭？'))
            self.assertEqual(chat.private_turn.call_count, 2)
            self.assertEqual(commands.try_handle.call_count, 3)
            self.assertEqual(len(self.gate.records('a')), 2)
            self.assertEqual(sender.enqueue.call_count, 3)
            self.assertFalse(self.gate._busy)

    def test_busy_timer_drops_stale_work_after_owner_message_command_pause_detach_or_shutdown(self):
        listener, receive, _, chat, sender = self.private_listener()
        self.set_busy(100, 1)
        with patch('threading.Timer') as timer:
            def queue():
                receive('a', '新来信')
                return timer.call_args.args[1]
            stale = queue()
            receive('a', '我来回复', own=True)
            newer = queue()
            stale()
            receive('a', '/status')
            sender.enqueue.assert_called_once_with('a', '状态正常', chat_id='a')
            sender.reset_mock()
            newer()
            after_pause = queue()
            self.set_state(False, 2)
            self.set_state(True, 3)
            after_pause()
            changed = queue()
            chat.resolve_private_mode.side_effect = lambda key, text: ('api', text)
            changed()
            detached = queue()
            listener.detach('a')
            detached()
            receive('b', '关停前的来信')
            shutting_down = timer.call_args.args[1]
            self.gate.close()
            shutting_down()
            chat.private_turn.assert_not_called()
            sender.enqueue.assert_not_called()
            self.assertFalse(self.gate._busy)

    def test_busy_deadline_racing_followup_keeps_both_messages_in_one_turn(self):
        _, receive, commands, chat, sender = self.private_listener()
        self.set_busy(100, 1)
        entered, allow = threading.Event(), threading.Event()
        with patch('threading.Timer') as timer:
            receive('a', '第一条')
            wake = timer.call_args.args[1]
            def hold_followup(*args, **kwargs):
                entered.set()
                allow.wait(3)
            commands.try_handle.side_effect = hold_followup
            followup = threading.Thread(target=receive, args=('a', '第二条'))
            followup.start()
            self.assertTrue(entered.wait(2))
            release = threading.Thread(target=wake)
            release.start()
            allow.set()
            followup.join(3)
            release.join(3)
            self.assertFalse(followup.is_alive() or release.is_alive())
            timer.assert_called_once()
            chat.private_turn.assert_called_once()
            self.assertEqual(chat.private_turn.call_args.args, ('a', '第一条\n第二条'))
            sender.enqueue.assert_called_once_with('a', '已回复', chat_id='a')

    def test_busy_takeover_cancels_timer_and_marks_journal_for_reassessment(self):
        _, receive, _, chat, sender = self.private_listener()
        self.set_busy(100, 1)
        def wait_for_epoch(epoch):
            deadline = time.monotonic() + 3
            while self.gate.applied_epoch != epoch and time.monotonic() < deadline:
                time.sleep(.02)
            self.assertEqual(self.gate.applied_epoch, epoch)
        self.gate.watch()
        wait_for_epoch(1)
        receive('a', '还有问题')
        timer = self.gate._busy['a']['timer']
        self.set_state(False, 2)
        wait_for_epoch(2)
        timer.join(1)
        self.assertFalse(timer.is_alive())
        self.assertFalse(self.gate._busy)
        meta = json.loads((self.gate.conversation('a') / 'meta.json').read_text(encoding='utf-8'))
        self.assertTrue(meta['pending'])
        sender.enqueue.assert_not_called()
        chat.private_turn.assert_not_called()

    def test_real_busy_timer_rechecks_listener_before_gui_send(self):
        sender = SenderQueue()
        listener, receive, _, chat, _ = self.private_listener(sender)
        chat.resolve_private_mode.side_effect = lambda key, text: ('api', text)
        chat.private_turn.return_value = ('私聊直连回复', 'api')
        self.set_busy(100, .002)
        start = time.monotonic()
        receive('a', '短等待')
        task = sender._q.get(timeout=3)
        self.assertGreaterEqual(time.monotonic() - start, .10)
        self.assertEqual(task[:3], ('a', '私聊直连回复', 'a'))
        self.assertTrue(self.gate.valid(task[3]))
        listener.detach('a')
        listener.register('a', Mock())
        sender._send_via_uia = Mock()
        sender._send_with_retry(*task)
        sender._send_via_uia.assert_not_called()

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
        queue('sleep')
        db.execute("UPDATE share_outbox SET origin='reaction',body='' WHERE id='sleep'")
        with patch.object(self.gate,'quiet_now',return_value=True):
            self.assertEqual(deliver(),'blocked')
        self.assertEqual(gui.send_image.call_count,3)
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
