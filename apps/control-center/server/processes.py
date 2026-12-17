"""Inspect/stop only known bridge processes. Command lines and credentials never leave this helper."""
import json
import os
from pathlib import Path
import sys
import psutil


def norm(value):
    return os.path.normcase(os.path.abspath(value)) if value else ''


def inspect(layout, occupied):
    items = []
    possible_names = {'node.exe', 'python.exe', 'pythonw.exe', 'qce-server.exe', 'napimain.exe', 'deepseek harness.exe', 'qq.exe', 'weixin.exe', 'wechat.exe'}
    expected = [('snowEntry', 'snowluma'), ('bridgeEntry', 'qq-bridge'), ('wechatEntry', 'wechat-personal'), ('mainStart', 'qq-launcher'), ('exportEntry', 'wechat-export'), ('qceViewerEntry', 'qq-viewer'), ('controlEntry', 'studio-control'), ('processingEntry', 'record-processing')]
    for proc in psutil.process_iter(['pid', 'name']):
        try:
            info = proc.info
            name = (info.get('name') or '').lower()
            if name not in possible_names: continue
            args = proc.cmdline()
            cwd = ''
            resolved = {norm(arg) for arg in args if isinstance(arg, str) and os.path.isabs(arg)}
            role = next((role for key, role in expected if layout.get(key) and norm(layout.get(key)) in resolved), None)
            if role is None and any(isinstance(arg, str) and not os.path.isabs(arg) and arg.replace('\\', '/').split('/')[-1] in {'index.mjs', 'bridge.js', 'run_personal_bot.py', 'launch_export.py', 'start-qq-accounts.mjs'} for arg in args):
                cwd = proc.cwd()
                resolved.update(norm(os.path.join(cwd, arg)) for arg in args if isinstance(arg, str) and arg.endswith(('.js', '.mjs', '.py')) and not os.path.isabs(arg))
                role = next((role for key, role in expected if layout.get(key) and norm(layout.get(key)) in resolved), None)
            exe = proc.exe()
            if role is None and layout.get('qceExe') and norm(exe) == norm(layout['qceExe']): role = 'qce-server'
            if role is None and layout.get('qceLauncher') and norm(exe) == norm(layout['qceLauncher']): role = 'qce-launcher'
            if role is None and norm(layout['dshExe']) == norm(exe) and not any('cli.js' in str(arg) for arg in args): role = 'dsh'
            elif role is None and name == 'qq.exe': role = 'qq-client'
            elif role is None and name in ('weixin.exe', 'wechat.exe'): role = 'wechat-client'
            if not role: continue
            items.append({'pid': info['pid'], 'ppid': proc.ppid(), 'created': proc.create_time(), 'exe': exe, 'cwd': cwd, 'role': role, 'ports': []})
        except (psutil.Error, OSError): continue
    if items or occupied is not None:
        trusted_host = {}
        try:
            if layout.get('qceHostRecord'):
                trusted_host = json.loads(Path(layout['qceHostRecord']).read_text(encoding='utf-8'))
        except (OSError, ValueError): pass
        ports_by_pid = {}
        # SnowLuma may serve OneBot from the attached QQ process itself.
        onebot_hosts = {item['pid'] for item in items if item['role'] in ('snowluma', 'qq-client')}
        try:
            for connection in psutil.net_connections(kind='tcp'):
                if connection.status == psutil.CONN_LISTEN and connection.laddr and connection.pid:
                    ports_by_pid.setdefault(connection.pid, set()).add(connection.laddr.port)
                    if (occupied is not None and connection.pid not in onebot_hosts
                            and connection.laddr.ip in ('127.0.0.1', '0.0.0.0', '::')):
                        occupied.add(connection.laddr.port)
        except (psutil.Error, OSError): pass
        for item in items:
            item['ports'] = sorted(ports_by_pid.get(item['pid'], set()))
            if item['role'] == 'qq-client' and 6099 in item['ports'] and layout.get('qceRoot'):
                try:
                    proc = psutil.Process(item['pid'])
                    expected_dll = norm(str(Path(layout['qceRoot']) / 'napiloader.dll'))
                    native_child = any(child['role'] == 'qce-server' and child['ppid'] == item['pid'] and child['created'] >= item['created'] for child in items)
                    remembered = trusted_host.get('pid') == item['pid'] and abs(trusted_host.get('created', 0) - item['created']) < 0.05 and norm(trusted_host.get('exe')) == norm(item['exe']) and norm(trusted_host.get('qceRoot')) == norm(layout['qceRoot'])
                    item['qceHost'] = native_child or remembered or any(norm(str(Path(m.path).resolve())) == expected_dll for m in proc.memory_maps())
                    if item['qceHost']: item['qcePort'] = int(proc.environ().get('QCE_SERVER_PORT', '40653'))
                except (psutil.Error, OSError, ValueError): item['qceHost'] = False
    return items


request = json.load(sys.stdin)
if request.get('action') == 'worker-alive':
    worker = request.get('worker', {})
    alive = False
    try:
        proc = psutil.Process(int(worker['pid']))
        alive = abs(proc.create_time() - float(worker['created'])) < .05 and norm(request['layout'].get('exportWorkerEntry')) in {norm(arg) for arg in proc.cmdline() if os.path.isabs(arg)}
    except (psutil.Error, OSError, KeyError, TypeError, ValueError): pass
    print(json.dumps({'alive': alive}))
    sys.exit(0)
occupied = set() if request.get('includeOccupied') else None
items = inspect(request['layout'], occupied)
if request.get('action') == 'stop':
    expected = request['process']
    allowed = {'snowluma', 'qq-bridge', 'qq-launcher', 'wechat-personal', 'qq-viewer', 'qce-server', 'studio-control', 'record-processing'}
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
    # Older control processes still expect a bare list during an in-place upgrade.
    print(json.dumps(items if occupied is None else {'items': items, 'occupied': sorted(occupied)}))
