"""One isolated process per list/export job. Only JSON events reach stdout."""
from contextlib import redirect_stdout
import json
import os
from pathlib import Path
import sys
import time

OUTPUT = sys.stdout
STATUS_FILE = None
STATUS = {'status': 'pending', 'pid': os.getpid(), 'startedAt': time.time()}


def emit(kind, **data):
    global OUTPUT
    if kind == 'progress':
        STATUS.update(status='running', message=data.get('message', ''))
    elif kind == 'result':
        STATUS.update(status='finalizing', result=data.get('data'))
    elif kind == 'cancelled':
        STATUS.update(status='cancelling', cancelled=True, message=data.get('message', ''))
    elif kind == 'error':
        STATUS.update(status='failed', message=data.get('message', ''))
    elif kind == 'settled':
        STATUS['status'] = 'cancelled' if STATUS.get('cancelled') else 'completed' if 'result' in STATUS else 'failed'
    if STATUS_FILE:
        STATUS_FILE.parent.mkdir(parents=True, exist_ok=True)
        temporary = STATUS_FILE.with_suffix('.tmp')
        temporary.write_text(json.dumps({**STATUS, 'updatedAt': int(time.time()*1000)}, ensure_ascii=False, default=str), encoding='utf-8')
        temporary.replace(STATUS_FILE)
    if OUTPUT:
        try:
            OUTPUT.write(json.dumps({'type': kind, **data}, ensure_ascii=False, default=str) + '\n')
            OUTPUT.flush()
        except BrokenPipeError:
            OUTPUT = None
            sys.stdout = open(os.devnull, 'w')


def main():
    global STATUS_FILE
    request = json.load(sys.stdin)
    studio = Path(request['studioRoot']).resolve()
    mapping = json.loads((studio / '.local/installations.json').read_text(encoding='utf-8-sig'))
    wechat = Path(mapping['wechatRoot'])
    if request.get('statusFile'):
        candidate = Path(request['statusFile']).resolve()
        if not candidate.is_relative_to(studio / '.local/export-jobs'):
            raise ValueError('任务状态目录越界。')
        STATUS_FILE = candidate
    import psutil
    STATUS['created'] = psutil.Process(os.getpid()).create_time()
    emit('progress', message='正在准备本机任务…')
    os.environ['WECHAT_EXPORT_APPDATA_DIR'] = mapping['wechatMediaRoot']
    sys.path.insert(0, str(wechat / 'projects/wechat-chat-export'))
    with redirect_stdout(sys.stderr):
        import exporter_core as core
        from wechat_data_dirs import discover_wechat_data_dirs
        from wechatauto.db import list_accounts
    action = request['action']
    if action == 'accounts':
        with redirect_stdout(sys.stderr):
            directories = discover_wechat_data_dirs()
            rows = []
            for candidate in directories:
                for account in list_accounts(candidate['path']):
                    rows.append({**account, 'dbDir': candidate['path']})
        emit('result', data={'accounts': rows, 'directories': directories,
             'voiceDecoder': core.rust_silk_status()[0], 'localAsr': core.local_asr_status()[0]})
        return
    account, db_dir = request.get('account'), request.get('dbDir')
    with redirect_stdout(sys.stderr):
        known = list_accounts(db_dir)
    if not account or not any(row['account'] == account for row in known):
        raise ValueError('所选微信账号已不可用，请重新读取账号列表。')
    cancel_file = Path(request['cancelFile']) if request.get('cancelFile') else None
    def cancelled():
        return cancel_file is not None and cancel_file.exists()
    def check():
        if cancelled():
            raise core.ExportCancelled()
    def progress(message):
        emit('progress', message=str(message)[:300])
    core.clear_current_sensitive_cache()
    workdir = core._create_sensitive_workdir()
    try:
        with redirect_stdout(sys.stderr), core._upstream_sensitive_sandbox(workdir):
            check()
            progress('正在连接所选账号的本地微信数据库…')
            db = core.WeChatDB(db_dir=core.resolve_db_dir(db_dir) if db_dir else None, account=account, workdir=str(workdir))
            if str(db.account) != str(account):
                raise ValueError('实际连接账号与所选账号不一致，已停止读取。')
            check()
            chats, unresolved = core._batch_chat_candidates(db)
            if action == 'contacts':
                emit('result', data={'contacts': chats, 'unresolved': unresolved, 'account': account})
                return
            if action != 'export':
                raise ValueError('未知的微信导出操作。')
            selected = next((row for row in chats if row['username'] == request.get('contactId')), None)
            if not selected:
                raise ValueError('所选会话已不可用，请重新读取会话列表。')
            options = {key: bool(request.get(key)) for key in ('export_images', 'export_files', 'export_voices', 'export_videos', 'transcribe_voices')}
            if options['transcribe_voices'] and not core.local_asr_status()[0]:
                raise ValueError('本地语音识别模型尚未就绪。')
            output = Path(request['outputDir']).resolve()
            allowed = (wechat / 'data/exports').resolve()
            if not output.is_relative_to(allowed):
                raise ValueError('导出目录越界。')
            output.mkdir(parents=True, exist_ok=True)
            result = core._export_chat_impl(out_root=output, db=db, contact=selected, workdir=str(workdir), progress=progress, should_cancel=cancelled, **options)
            check()
        emit('result', data=result)
    except core.ExportCancelled:
        emit('cancelled', message='导出已取消，原始聊天保留，已生成的部分文件留在本次输出目录。')
    finally:
        cleanup_ok, cleanup_error = core._cleanup_sensitive_workdir(workdir, progress=lambda _: None)
        cleanup = {'sensitive_cache_cleanup': cleanup_ok, 'sensitive_cache_cleanup_error': str(cleanup_error or '')[:300]}
        STATUS.update(cleanup)
        if isinstance(STATUS.get('result'), dict):
            STATUS['result'].update(cleanup)
            emit('result', data=STATUS['result'])
        emit('cleanup', **cleanup)
        emit('settled')


if __name__ == '__main__':
    try:
        main()
    except ValueError as error:
        emit('error', message=str(error)[:300])
        sys.exit(1)
    except BaseException as error:
        emit('error', message=f'微信本机操作未完成（{type(error).__name__}），请检查客户端登录状态和本机工具日志。')
        sys.exit(1)
