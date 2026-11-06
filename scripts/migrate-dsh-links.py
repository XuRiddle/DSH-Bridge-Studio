"""Relocate the owner's two existing QQ profile plugins without changing their content."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import _winapi
import yaml


def hashes(root):
    return {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest() for p in root.rglob("*") if p.is_file()}


def main(studio):
    studio = studio.resolve()
    profile = Path.home() / ".dsh/profiles/desktop"
    backup = studio / "runtime/migration-backups/2026-11-07/dsh-desktop-profile"
    backup.mkdir(parents=True, exist_ok=True)
    mapping = json.loads((studio / ".local/installations.json").read_text(encoding="utf-8-sig"))
    destinations = {}
    for name in ["qq-agent-presets", "qq-mode-console"]:
        source = Path.home() / ".dsh/plugins" / name
        destination = studio / "runtime/qq/dsh-profile-plugins" / name
        if not source.is_junction():
            if destination.exists():
                raise RuntimeError("Refusing an existing migration destination")
            expected = hashes(source)
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(source), str(destination))
            if hashes(destination) != expected:
                raise RuntimeError("Plugin content changed during migration")
            _winapi.CreateJunction(str(destination), str(source))
        else:
            resolved = source.resolve()
            expected = studio / "runtime/qq/dsh-qq-bridge/plugins" / name
            if resolved == expected:
                destination = expected
            elif resolved != destination:
                raise RuntimeError("Unexpected existing plugin junction")
            os.rmdir(source)
            _winapi.CreateJunction(str(destination), str(source))
        destinations[name] = destination
    destinations["@xmanrui/dsh-im"] = Path(mapping["wechatRoot"]) / "projects/dsh-im"
    package_file = profile / "package.json"
    package = json.loads(package_file.read_text(encoding="utf-8-sig"))
    lock_file = profile / "pnpm-lock.yaml"
    lock = yaml.safe_load(lock_file.read_text(encoding="utf-8-sig"))
    dependencies = lock["importers"]["."]["dependencies"]
    for name, destination in destinations.items():
        if not destination.is_dir():
            raise RuntimeError("Plugin target missing")
        reference = "link:" + destination.as_posix()
        package["dependencies"][name] = reference
        dependencies[name] = {"specifier": reference, "version": reference}
        link = profile / "node_modules" / name
        if not (link.is_junction() or link.is_symlink()):
            raise RuntimeError("Expected an existing package link; no directory will be removed")
        os.rmdir(link)
        _winapi.CreateJunction(str(destination), str(link))
    package_file.write_text(json.dumps(package, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lock_file.write_text(yaml.safe_dump(lock, allow_unicode=True, sort_keys=False), encoding="utf-8")
    for name, destination in destinations.items():
        if (profile / "node_modules" / name).resolve() != destination:
            raise RuntimeError("Plugin package link verification failed")
    report = {"moved_plugins": list(destinations), "content_preserved": True, "desktop_links_verified": True}
    (studio / ".local/migrations/2026-11-07/dsh-links.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
