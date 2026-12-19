"""Apply the same mandatory tool restriction to personal and group WeChat calls."""
from pathlib import Path


REQUIRED_DISABLED_TOOLS = frozenset({
    "tool-plugin-manager", "tool-working-directory", "tool-bash", "tool-pwsh", "tool-jobs",
    "tool-fs", "tool-fs-search", "tool-skill", "tool-subagent-control", "tool-subagent-list-agents",
    "tool-subagent", "tool-subagent-fork", "tool-workflow", "tool-result-pruner", "tool-todo",
    "tool-goal", "tool-web", "mcp-resources",
})


def validate_chat_policy(policy):
    if not isinstance(policy, dict) or not REQUIRED_DISABLED_TOOLS.issubset(set(policy.get("disabled_tools", []))):
        raise RuntimeError("微信代聊策略缺少必需的工具禁用项，已拒绝启动。")
    if policy.get("include_default_roots") is not False:
        raise RuntimeError("微信代聊不得加载默认技能目录，已拒绝启动。")


def install_chat_only_gateway(main_module):
    from wechat_agent import config
    import yaml

    policy_path = config.CONFIG_DIR / "group-policy.yaml"
    validate_chat_policy(yaml.safe_load(policy_path.read_text(encoding="utf-8")))
    original_gateway = main_module.HeadlessGateway

    class ChatOnlyGateway(original_gateway):
        def call(self, prompt, patch=None):
            # Render from the current validated policy for every call. A sender
            # cannot choose a different patch by switching modes or personas.
            settings = config.load_settings(config.CONFIG_DIR)
            validate_chat_policy(yaml.safe_load(policy_path.read_text(encoding="utf-8")))
            # Older saved policies predate DSH 0.3's team tool. Add new
            # restrictions to the generated patch without rewriting the policy.
            policy = getattr(settings, "group_policy", None)
            if policy is not None:
                validate_chat_policy(vars(policy))
                policy.disabled_tools = list(dict.fromkeys([
                    *policy.disabled_tools, "tool-agent-team", "tool-str-replace-editor", "tool-ask-user",
                ]))
            restricted_patch = config.render_group_patch(settings)
            if not Path(restricted_patch).is_file():
                raise RuntimeError("微信代聊权限补丁不可用，已停止调用 DSH。")
            return super().call(prompt, patch=str(restricted_patch))

    main_module.HeadlessGateway = ChatOnlyGateway
