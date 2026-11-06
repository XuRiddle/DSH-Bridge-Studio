"""Inspect candidate/staged source without printing credentials or contact identifiers."""
from pathlib import Path
import argparse
import hashlib
import json
import re
import subprocess


parser = argparse.ArgumentParser()
parser.add_argument('root', type=Path)
parser.add_argument('--staged', action='store_true')
args = parser.parse_args()
root = args.root.resolve()
mapping_file = root / '.local/installations.json'
mapping = json.loads(mapping_file.read_text(encoding='utf-8-sig')) if mapping_file.exists() else {}
fixture_file = root / 'scripts/sensitive-fixtures.json'
fixture_allowlist = json.loads(fixture_file.read_text(encoding='utf-8')) if fixture_file.exists() else {}
secrets = set()
accounts = set()
comparisons = []


def gather(value, trail=()):
    if isinstance(value, dict):
        for key, item in value.items():
            if re.search(r'token|password|passwd|secret|cookie|api.?key|authorization', key, re.I) and isinstance(item, str) and len(item) >= 8 and not key.lower().endswith('file'):
                secrets.add(item)
            if key in ('ownerQQ', 'expectedSelfQQ') and item:
                accounts.add(str(item))
            if key in ('private', 'groups', 'ignorePrivateSenders') and isinstance(item, list):
                accounts.update(str(part) for part in item if re.fullmatch(r'\d{5,20}', str(part)))
            gather(item, trail + (key,))
    elif isinstance(value, list):
        for item in value: gather(item, trail)


for label, relative in [('qq-main', 'dsh-qq-bridge/config.json'), ('qq-small', 'dsh-qq-bridge/instances/small/config.json')]:
    try:
        gather(json.loads((Path(mapping['qqRoot']) / relative).read_text(encoding='utf-8-sig')))
        comparisons.append({'source': label, 'readable': True})
    except (OSError, KeyError, ValueError): comparisons.append({'source': label, 'readable': False})

if args.staged:
    index = subprocess.check_output(['git', '-C', str(root), 'ls-files', '--stage', '-z']).decode('utf-8').split('\0')
    records = []
    for item in index:
        if not item: continue
        metadata, name = item.split('\t', 1)
        mode, object_id, stage = metadata.split()
        if stage != '0': raise SystemExit('Unmerged index entries cannot be published.')
        if mode == '160000': continue  # A submodule contributes its commit reference, not its working directory.
        records.append((root / name, object_id))
    result = subprocess.run(['git', '-C', str(root), 'cat-file', '--batch'], input=('\n'.join(object_id for _, object_id in records) + '\n').encode('ascii'), capture_output=True, check=True)
    cursor = 0
    files = []
    for file, object_id in records:
        end = result.stdout.index(b'\n', cursor)
        actual_id, kind, length = result.stdout[cursor:end].decode('ascii').split()
        if actual_id != object_id or kind != 'blob': raise SystemExit('Unexpected Git index object.')
        cursor = end + 1
        payload = result.stdout[cursor:cursor + int(length)]
        cursor += int(length) + 1
        files.append((file, payload))
else:
    names = subprocess.check_output(['git', '-C', str(root), 'ls-files', '--cached', '--others', '--exclude-standard', '-z']).decode('utf-8').split('\0')
    candidates = [root / name for name in names if name and (root / name).is_file() and not (root / name).is_symlink() and not (root / name).is_relative_to(root / 'tools/wechat-skill-distill')]
    files = [(file, file.read_bytes()) for file in candidates]
issues = []
text_files = 0
size = 0
for file, payload in files:
    relative = file.relative_to(root).as_posix()
    size += len(payload)
    if file.relative_to(root).parts[0] in {'runtime', 'backups', 'data', '.playwright-cli'} or any(part in {'.local', 'node_modules', 'state', 'state-main', 'exports'} for part in file.relative_to(root).parts) or file.suffix.lower() in {'.7z','.zip','.rar','.exe','.dll','.node','.db','.sqlite','.wav','.mp3','.m4a','.onnx'}:
        issues.append({'file': relative, 'kind': 'forbidden-runtime-or-data-file'})
    try: text = payload.decode('utf-8-sig').replace('\r\n', '\n')
    except (UnicodeError, OSError): continue
    text_files += 1
    for secret in secrets:
        if secret in text: issues.append({'file': relative, 'kind': 'exact-live-credential', 'line': text[:text.index(secret)].count('\n') + 1})
    for account in accounts:
        match = re.search(r'(?<!\d)' + re.escape(account) + r'(?!\d)', text)
        if match: issues.append({'file': relative, 'kind': 'exact-live-contact-id', 'line': text[:match.start()].count('\n') + 1})
    for pattern in [r'github_pat_[A-Za-z0-9_]{40,}', r'ghp_[A-Za-z0-9]{30,}', r'-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----']:
        match = re.search(pattern, text)
        allowed = fixture_allowlist.get(relative, {}).get('sha256') == hashlib.sha256(text.replace('\r\n', '\n').encode('utf-8')).hexdigest()
        if match and not allowed: issues.append({'file': relative, 'kind': 'credential-shaped-literal', 'line': text[:match.start()].count('\n') + 1})
report = {'scope': 'git-index-blobs' if args.staged else 'candidate-source', 'files': len(files), 'text_files': text_files, 'bytes': size,
          'live_config_comparison': comparisons, 'issues': issues, 'passed': not issues}
print(json.dumps(report, ensure_ascii=False))
raise SystemExit(1 if issues else 0)
