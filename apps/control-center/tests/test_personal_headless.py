"""WeChat headless compatibility with only synthetic accounts and local fakes."""
import importlib.util
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import yaml

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'plugins/wechat-personal/src'))
from wechat_agent import config, main
from wechat_agent.infra.llm import dsh

source = ROOT / 'apps/control-center/runtime-adapters/chat_only_gateway.py'
spec = importlib.util.spec_from_file_location('headless_chat_gateway', source)
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)


class HeadlessTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='studio cli ')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.bin = self.root / 'resources/app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'
        self.cli = self.root / 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'
        self.exe = self.root / 'DeepSeek Harness.exe'
        self.patch = self.root / 'guard.yml'
        self.patch.write_text('[]', encoding='utf-8')
        self.enterContext(patch.object(dsh, 'log'))
        self.enterContext(patch.object(dsh, 'get_gate', return_value=None))
        self.enterContext(patch('wechat_agent.infra.studio_reply.get_gate', return_value=None))

    def test_readiness_and_gateway_use_same_desktop_argv(self):
        self.assertIsNone(dsh.headless_command('missing-node', str(self.bin)))
        for path in [self.exe, self.root / 'resources/app.asar', self.root / 'resources/runtime/cli/bin/dsh.cmd']:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        llm = config.LLMConfig(dsh_node='missing-node', dsh_bin=str(self.bin))
        with patch.object(main, 'load_api_key', return_value=''), patch.object(main, 'log'), \
                patch('wechat_agent.infra.webui.get_status') as status:
            self.assertTrue(main._check_channels(SimpleNamespace(llm=llm)))
            self.assertEqual(status.return_value.set.call_args.args[1]['harness']['node'], str(self.exe))
        gateway = dsh.HeadlessGateway(llm.dsh_node, llm.dsh_bin, str(self.root))
        fake = Mock(returncode=0)
        fake.communicate.return_value = ('synthetic result', '')
        with patch.object(dsh.subprocess, 'Popen', return_value=fake) as start:
            with self.assertRaisesRegex(RuntimeError, '补丁文件不存在'):
                gateway.call('test', str(self.root / 'missing.yml'))
            start.assert_not_called()
            prompt = '--profile desktop\n模拟私聊'
            self.assertEqual(gateway.call(prompt, str(self.patch)).text, 'synthetic result')
            self.assertEqual(start.call_args.args[0], [
                str(self.exe), '--expose-internals', str(self.cli), '--profile', 'headless',
                '--patch', str(self.patch), '-'])
            self.assertEqual(start.call_args.kwargs['env']['ELECTRON_RUN_AS_NODE'], '1')
            self.assertEqual(start.call_args.kwargs['stdin'], dsh.subprocess.PIPE)
            fake.communicate.assert_called_once_with(input=prompt)

    def test_legacy_command_and_large_stdin_are_compatible(self):
        script = self.root / 'fixture.py'
        script.write_text(
            'import sys\n'
            'assert sys.argv[1:]==["--profile","headless","--patch",sys.argv[4],"-"]\n'
            'assert sys.stdin.read()=="x"*18000\n'
            'print("ok")\n', encoding='utf-8')
        gateway = dsh.HeadlessGateway(sys.executable, str(script), str(self.root))
        self.assertEqual(gateway.call('x'*18000, str(self.patch)).text, 'ok')
        script.write_text('import sys;print("secret-canary",file=sys.stderr);sys.exit(4)', encoding='utf-8')
        with self.assertRaisesRegex(RuntimeError, '退出码 4') as result:
            gateway.call('synthetic prompt', str(self.patch))
        self.assertNotIn('secret-canary', str(result.exception))

    def test_old_managed_policy_is_augmented_without_editing_its_source(self):
        policy = {'disabled_tools': sorted(adapter.REQUIRED_DISABLED_TOOLS), 'include_default_roots': False}
        original = yaml.safe_dump(policy)
        source = self.root / 'group-policy.yaml'
        source.write_text(original, encoding='utf-8')
        for name in ('settings.yaml', 'personas.yaml', 'rules.yaml'):
            (self.root / name).write_text('{}', encoding='utf-8')
        class Gateway:
            def call(self, prompt, patch=None):
                return yaml.safe_load(Path(patch).read_text(encoding='utf-8'))
        module = SimpleNamespace(HeadlessGateway=Gateway)
        with patch.object(config, 'BASE_DIR', self.root), patch.object(config, 'CONFIG_DIR', self.root):
            adapter.install_chat_only_gateway(module)
            rows = module.HeadlessGateway().call('synthetic prompt')
        disabled = {row['id'] for row in rows if row.get('disabled')}
        self.assertTrue(adapter.REQUIRED_DISABLED_TOOLS.issubset(disabled))
        self.assertIn('tool-agent-team', disabled)
        self.assertEqual(source.read_text(encoding='utf-8'), original)


if __name__ == '__main__':
    unittest.main()
