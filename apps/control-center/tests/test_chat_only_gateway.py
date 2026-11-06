import importlib.util
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
import yaml

source = Path(__file__).resolve().parents[1] / 'runtime-adapters' / 'chat_only_gateway.py'
spec = importlib.util.spec_from_file_location('chat_gateway', source)
gateway = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateway)


class GatewayTest(unittest.TestCase):
    def test_private_and_group_calls_cannot_drop_or_replace_the_patch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            policy = {'disabled_tools': sorted(gateway.REQUIRED_DISABLED_TOOLS), 'include_default_roots': False}
            policy_file = root / 'group-policy.yaml'
            policy_file.write_text(yaml.safe_dump(policy), encoding='utf-8')
            generated = root / 'restricted.yaml'; generated.write_text('[]', encoding='utf-8')
            calls = []
            class Original:
                def call(self, prompt, patch=None): calls.append((prompt, patch)); return 'mock reply'
            config = types.SimpleNamespace(CONFIG_DIR=root, load_settings=lambda _: object(), render_group_patch=lambda _: generated)
            package = types.ModuleType('wechat_agent'); package.config = config
            module = types.SimpleNamespace(HeadlessGateway=Original)
            with patch.dict(sys.modules, {'wechat_agent': package}):
                gateway.install_chat_only_gateway(module)
                instance = module.HeadlessGateway()
                self.assertEqual(instance.call('private'), 'mock reply')
                instance.call('group', patch='untrusted-other.yaml')
                self.assertEqual([item[1] for item in calls], [str(generated), str(generated)])
                policy['disabled_tools'].remove('tool-bash')
                policy_file.write_text(yaml.safe_dump(policy), encoding='utf-8')
                with self.assertRaises(RuntimeError): instance.call('must not reach model')
                self.assertEqual(len(calls), 2)
    def test_default_skill_roots_are_rejected(self):
        with self.assertRaises(RuntimeError): gateway.validate_chat_policy({'disabled_tools': list(gateway.REQUIRED_DISABLED_TOOLS), 'include_default_roots': True})


if __name__ == '__main__': unittest.main()
