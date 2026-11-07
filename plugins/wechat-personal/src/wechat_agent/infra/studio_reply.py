"""Load the Studio control only for the explicitly managed personal-bot launcher."""
import importlib.util
import os
from pathlib import Path
import sys
from functools import wraps

_gate = None
_loaded = False


def get_gate():
    global _gate, _loaded
    if _loaded:
        return _gate
    root = os.environ.get('DSH_STUDIO_ROOT')
    if not root:
        return None
    file = Path(root) / 'packages/reply-control/python.py'
    spec = importlib.util.spec_from_file_location('studio_reply_control', file)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    _gate = module.ReplyGate(root, 'wechat-personal')
    _loaded = True
    return _gate


def is_paused_error(error):
    return type(error).__name__ == 'ReplyPaused'


def studio_task(function):
    @wraps(function)
    def wrapped(*args, **kwargs):
        gate = get_gate()
        if gate is None:
            return function(*args, **kwargs)
        try:
            with gate.operation():
                return function(*args, **kwargs)
        except Exception as error:
            if is_paused_error(error):
                return None
            raise
    return wrapped


def studio_generation(function):
    @wraps(function)
    def wrapped(*args, **kwargs):
        gate = get_gate()
        if gate is None:
            return function(*args, **kwargs)
        with gate.operation():
            return function(*args, **kwargs)
    return wrapped
