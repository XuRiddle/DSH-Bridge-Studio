import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'plugins/wechat-personal/src'))
from wechat_agent.infra import studio_reply
from wechat_agent.app.service.chat import ChatService


class PrivateProfileTest(unittest.TestCase):
    def test_wechat_only_exact_private_harness_turn(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {'DSH_STUDIO_ROOT': temp}):
            file = Path(temp) / 'packages/reply-control/python.py'
            file.parent.mkdir(parents=True)
            file.write_bytes((ROOT / 'packages/reply-control/python.py').read_bytes())
            db_path = Path(temp) / '.local/chat-insights/insights.sqlite'
            db_path.parent.mkdir(parents=True)
            db = sqlite3.connect(db_path)
            db.execute('CREATE TABLE persona_profiles(platform,account,peer,published)')
            db.execute("INSERT INTO persona_profiles VALUES('wechat','me_abcd','friend',?)",
                       [json.dumps({'prefix': 'MY_TEST_PERSONA', 'memories': ['周末约羽毛球', '一起做面包']})])
            db.execute("INSERT INTO persona_profiles VALUES('wechat','me_abcd','borrower',?)",
                       [json.dumps({'prefix': '借用语气', 'memories': ['周末约羽毛球', '我爱喝乌龙茶'],
                                    'memoryLabels': ['借用的其他私聊', '账号通用']})])
            db.commit()
            db.close()
            with patch.object(studio_reply, '_gate', None), patch.object(studio_reply, '_loaded', False):
                gate = studio_reply.get_gate()
                try:
                    self.assertEqual(gate.personal_context('me', 'friend', '羽毛球'), '')
                    self.assertEqual(gate.personal_context('me_abcd', 'other', '羽毛球'), '')
                    self.assertEqual(gate.personal_context('me_abcd', 'friend@chatroom', '羽毛球'), '')
                    scoped = gate.personal_context('me_abcd', 'borrower', '乌龙茶')
                    self.assertIn('【账号通用】我爱喝乌龙茶', scoped)
                    self.assertNotIn('羽毛球', scoped)
                    self.assertNotIn('乌龙茶', gate.personal_context('me_abcd', 'borrower', '账号通用'))
                    self.assertIn('【借用的其他私聊】周末约羽毛球', gate.personal_context('me_abcd', 'borrower', ''))
                    settings, store, router, directives = Mock(), Mock(), Mock(), Mock()
                    settings.wechat.bot_account = 'me_abcd'
                    settings.llm.max_task_chars = 15000
                    settings.llm.api_url = 'http://localhost'
                    store.load_memory.return_value = ''
                    store.load_history.return_value = [{'role': 'user', 'content': '羽毛球'}]
                    router.call.return_value.text = 'answer'
                    directives.process.return_value = ('answer', '')
                    service = ChatService(store, router, settings, None, directives)
                    service._persona_for = lambda *_: 'ORIGINAL'
                    service._rules_for = lambda *_: []
                    service._web_guide = lambda: ''
                    with patch('wechat_agent.app.service.chat.log'):
                        for mode in ['harness', 'api']:
                            service.private_turn('friend', '羽毛球', mode=mode)
                            text = router.call.call_args.args[0]
                            self.assertIn('ORIGINAL', text)
                            self.assertNotIn('一起做面包', text)
                            self.assertEqual('MY_TEST_PERSONA' in text, mode == 'harness')
                            self.assertEqual('周末约羽毛球' in text, mode == 'harness')
                finally:
                    gate.close()
