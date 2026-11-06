"""Update only the three existing project MCP registrations in the DSH profile."""
import json
from pathlib import Path
import shutil
import sys
import yaml


def main(root):
    root = root.resolve()
    mapping = json.loads((root / ".local/installations.json").read_text(encoding="utf-8-sig"))
    file = Path.home() / ".dsh/profiles/desktop/cordis.patch.yml"
    backup = root / "runtime/migration-backups/2026-11-07/dsh-desktop-profile/cordis-before-final-paths.yml"
    if not backup.exists():
        shutil.copy2(file, backup)
    value = yaml.safe_load(file.read_text(encoding="utf-8-sig"))
    names = {"snowluma", "snowluma-host", "web-search-safe"}
    node = str(Path(mapping["wechatRoot"]) / "runtime/node/node.exe")
    prefixes = [(root.parent / "DSH-QQ", Path(mapping["qqRoot"])), (root.parent / "DSH-WeChat", Path(mapping["wechatRoot"]))]
    changed = []
    stack = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, dict):
            config = item.get("config")
            if isinstance(config, dict) and config.get("serverName") in names:
                config["command"] = node
                args = []
                for arg in config.get("args", []):
                    text = str(arg).replace("\\", "/")
                    for old, new in prefixes:
                        prefix = old.as_posix()
                        if text.lower().startswith(prefix.lower() + "/"):
                            arg = str(new / text[len(prefix) + 1:])
                            break
                    args.append(arg)
                config["args"] = args
                changed.append(config["serverName"])
            stack.extend(item.values())
        elif isinstance(item, list):
            stack.extend(item)
    if set(changed) != names:
        raise RuntimeError("Expected the three existing MCP registrations")
    file.write_text(yaml.safe_dump(value, allow_unicode=True, sort_keys=False), encoding="utf-8")
    print(json.dumps({"updated_mcp_registrations": sorted(changed), "node_in_studio": True}))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
