"""Install first-party adapters into already-authorized local runtimes. No downloads."""
import hashlib
import json
from pathlib import Path
import shutil
import sys


def install(studio: Path):
    studio = studio.resolve()
    mapping = json.loads((studio / ".local/installations.json").read_text(encoding="utf-8-sig"))
    wechat, qce = Path(mapping["wechatRoot"]), Path(mapping["qceRoot"])
    backup = studio / "runtime/migration-backups/2026-11-07/runtime-adapters"
    backup.mkdir(parents=True, exist_ok=True)
    changes = []

    def write(target, data, label):
        if target.exists():
            original = target.read_bytes()
            if original == data:
                return
            archive = backup / label
            if not archive.exists():
                archive.write_bytes(original)
            before = hashlib.sha256(original).hexdigest()
        else:
            before = None
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        changes.append({"file": str(target.relative_to(studio)), "before": before, "after": hashlib.sha256(data).hexdigest()})

    write(wechat / "projects/wechat-chat-export/exporter_core.py", (studio / "tools/wechat-chat-export/exporter_core.py").read_bytes(), "exporter_core.py")
    write(wechat / "ops/launch_export.py", (studio / "tools/wechat-local/launch_export.py").read_bytes(), "launch_export.py")
    rust = qce / "plugins/napcat-plugin-qce/runtime/rustBridge.mjs"
    text = rust.read_text(encoding="utf-8-sig")
    marker = "Studio: never terminate unrelated port owners"
    if marker not in text:
        begin = text.index("async function terminatePortOwners(port) {")
        end = text.index("\nfunction listen(server, port)", begin)
        text = text[:begin] + (
            "async function terminatePortOwners(port) {\n"
            f"  // {marker}\n"
            "  throw new Error(`Port ${port} is occupied; close its owner explicitly.`);\n"
            "}\n"
        ) + text[end:]
        begin = text.index("  try {\n    await listen(server, port);\n  } catch (error)")
        end = text.index("\n  const address = server.address();", begin)
        text = text[:begin] + "  // Fail on collisions without reclaiming another application's port.\n  await listen(server, port);\n" + text[end:]
        write(rust, text.encode("utf-8"), "qce-rustBridge.mjs")
    record = studio / ".local/migrations/2026-11-07/runtime-adapters.json"
    if changes:
        record.write_text(json.dumps(changes, indent=2) + "\n", encoding="utf-8")
    print(f"Runtime adapters installed; changed files: {len(changes)}")


if __name__ == "__main__":
    install(Path(sys.argv[1]))
