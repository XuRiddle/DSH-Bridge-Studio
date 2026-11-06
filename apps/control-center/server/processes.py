"""Inspect/stop only known bridge processes. Command lines and credentials never leave this helper."""
import json
import os
from pathlib import Path
import sys
import psutil


def norm(value):
    return os.path.normcase(os.path.abspath(value)) if value else ''


def inspect(layout):
    items = []
    possible_names = {'node.exe', 'python.exe', 'pythonw.exe', 'deepseek harness.exe', 'qq.exe', 'weixin.exe', 'wechat.exe'}
    expected = [('snowEntry', 'snowluma'), ('bridgeEntry', 'qq-bridge'), ('wechatEntry', 'wechat-personal'), ('mainStart', 'qq-launcher'), ('exportEntry', 'wechat-export')]
    for proc in psutil.process_iter(['pid', 'name']):
        try:
            info = proc.info
            name = (info.get('name') or '').lower()
            if name not in possible_names: continue
            args = proc.cmdline()
            cwd = ''
            resolved = {norm(arg) for arg in args if isinstance(arg, str) and os.path.isabs(arg)}
            role = next((role for key, role in expected if norm(layout.get(key)) in resolved), None)
            if role is None and any(isinstance(arg, str) and not os.path.isabs(arg) and arg.replace('\\', '/').split('/')[-1] in {'index.mjs', 'bridge.js', 'run_personal_bot.py', 'launch_export.py', 'start-qq-accounts.mjs'} for arg in args):
                cwd = proc.cwd()
                resolved.update(norm(os.path.join(cwd, arg)) for arg in args if isinstance(arg, str) and arg.endswith(('.js', '.mjs', '.py')) and not os.path.isabs(arg))
                role = next((role for key, role in expected if norm(layout.get(key)) in resolved), None)
            exe = proc.exe()
            if role is None and norm(layout['dshExe']) == norm(exe) and not any('cli.js' in str(arg) for arg in args): role = 'dsh'
            elif role is None and name == 'qq.exe': role = 'qq-client'
            elif role is None and name in ('weixin.exe', 'wechat.exe'): role = 'wechat-client'
            if not role: continue
            items.append({'pid': info['pid'], 'ppid': proc.ppid(), 'created': proc.create_time(), 'exe': exe, 'cwd': cwd, 'role': role, 'ports': []})
        except (psutil.Error, OSError): continue
    if any(item['role'] in {'snowluma', 'dsh'} for item in items):
        ports_by_pid = {}
        try:
            for connection in psutil.net_connections(kind='tcp'):
                if connection.status == psutil.CONN_LISTEN and connection.laddr and connection.pid:
                    ports_by_pid.setdefault(connection.pid, set()).add(connection.laddr.port)
        except (psutil.Error, OSError): pass
        for item in items: item['ports'] = sorted(ports_by_pid.get(item['pid'], set()))
    return items


request = json.load(sys.stdin)
items = inspect(request['layout'])
if request.get('action') == 'stop':
    expected = request['process']
    allowed = {'snowluma', 'qq-bridge', 'qq-launcher', 'wechat-personal'}
    current = next((item for item in items if item['pid'] == expected.get('pid')), None)
    if current is None:
        print(json.dumps({'stopped': False, 'alreadyExited': True}))
    elif current['role'] not in allowed or current['role'] != expected.get('role') or abs(current['created'] - expected.get('created', 0)) > 0.05:
        raise RuntimeError('Process identity changed; no process was stopped.')
    else:
        process = psutil.Process(current['pid'])
        process.terminate()
        try: process.wait(timeout=8)
        except psutil.TimeoutExpired: raise RuntimeError('Process did not stop in time; no unrelated process was touched.')
        print(json.dumps({'stopped': True}))
else:
    print(json.dumps(items))
