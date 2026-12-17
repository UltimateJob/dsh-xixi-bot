"""One bounded SSH request. No network listener, web server or password store."""
import base64
import io
import json
from pathlib import Path
import os
import shutil
import subprocess as sp
import time

request = json.loads(base64.b64decode(payload))  # supplied on stdin by cloud.js
kind = request['type']
os.umask(0o077)
home = os.path.expanduser('~')
state = os.path.join(home, '.local', 'state', 'dsh-xixi')
display = ':87'
os.environ.update(DISPLAY=display, XAUTHORITY=os.path.join(state, 'Xauthority'))


def respond(**fields):
    print(json.dumps(dict(ok=True, **fields)))
    raise SystemExit


def run(*args):
    return sp.check_output(args, timeout=5, stderr=sp.DEVNULL).decode(errors='replace').strip()


def launch(*args):
    sp.Popen(args, stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=sp.DEVNULL,
             close_fds=True, start_new_session=True)


def ready():
    try:
        run('xdotool', 'getdisplaygeometry')
        return True
    except (OSError, sp.SubprocessError):
        return False


def window():
    try:
        wid = run('xdotool', 'getactivewindow')
        return wid, run('xdotool', 'getwindowname', wid)[:180]
    except sp.SubprocessError:
        return '', ''


def app_windows(app):
    classes = dict(browser=('google-chrome', 'chromium', 'firefox'), files=('pcmanfm',), terminal=('xterm',))
    for line in run('wmctrl', '-lx').splitlines():
        parts = line.split(maxsplit=4)
        if len(parts) > 2 and any(name in parts[2].lower() for name in classes[app]):
            yield parts[0]


def open_app(app):
    if app == 'browser':
        page = Path(state, 'start.html')
        page.write_text(request['homePage'], encoding='utf-8')
        Path(state, 'ARTWORK-LICENSE.txt').write_text(request['attribution'], encoding='utf-8')
    wid = next(app_windows(app), None)
    if not wid:
        if app == 'browser':
            browser = next((shutil.which(cmd) for cmd in ('google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser') if shutil.which(cmd)), None)
            if not browser:
                raise ValueError('Browser not installed')
            launch(browser, '--user-data-dir=' + os.path.join(state, 'browser'), '--no-first-run',
                   '--no-default-browser-check', '--disable-sync', '--lang=zh-CN',
                   '--disable-session-crashed-bubble', '--start-maximized', page.as_uri())
        elif app == 'files':
            launch('dbus-run-session', '--', 'pcmanfm', '--no-desktop', home)
        elif app == 'terminal':
            launch('xterm', '-title', 'DSH Xixi Bot', '-geometry', '100x30+100+100',
                   '-fa', 'DejaVu Sans Mono', '-fs', '12', '-bg', '#101c2b', '-fg', '#e0f1ff')
        for _ in range(55):
            time.sleep(0.12)
            wid = next(app_windows(app), None)
            if wid:
                break
    if not wid:
        raise ValueError('Application did not open')
    run('wmctrl', '-ia', wid)
    if app == 'browser':
        run('wmctrl', '-ir', wid, '-b', 'add,maximized_vert,maximized_horz')
    time.sleep(0.35)


try:
    if os.geteuid() == 0:
        raise ValueError('A dedicated user is required')
    if kind == 'probe':
        import importlib.util
        deps = ['Xvfb', 'xauth', 'openbox', 'xterm', 'xdotool', 'pcmanfm', 'wmctrl', 'xsetroot']
        missing = [dep for dep in deps if not shutil.which(dep)]
        if not importlib.util.find_spec('PIL'):
            missing.append('python3-pil')
        if not any(shutil.which(b) for b in ('google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser')):
            missing.append('Chrome/Chromium')
        respond(ready=ready(), missing=missing)
    if kind == 'run':
        import tempfile
        # Do not buffer unbounded shell output in the SSH client.
        with tempfile.TemporaryFile() as log:
            result = sp.run(['timeout', '-k', '2s', '28s', 'bash', '-lc', request['command']],
                            stdin=sp.DEVNULL, stdout=log, stderr=sp.STDOUT)
            log.seek(0)
            data = log.read(16001)
            respond(exitCode=result.returncode, output=data[:16000].decode(errors='replace'), truncated=len(data) > 16000)
    if kind in ('start', 'launch') and not ready():
        import secrets
        import fcntl
        os.makedirs(state, mode=0o700, exist_ok=True)
        lock = open(os.path.join(state, 'start.lock'), 'a')
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not ready():
            if os.path.exists('/tmp/.X11-unix/X87'):
                raise ValueError('Display occupied')
            run('xauth', 'add', display, '.', secrets.token_hex(16))
            launch('Xvfb', display, '-screen', '0', '1280x800x24', '-nolisten', 'tcp',
                   '-auth', os.environ['XAUTHORITY'], '-noreset')
            for _ in range(30):
                if ready():
                    break
                time.sleep(0.1)
            if not ready():
                raise ValueError('Display not available')
            launch('openbox', '--sm-disable')
            time.sleep(0.5)
            run('xsetroot', '-solid', '#20354e')
    if kind == 'launch':
        open_app(request['app'])
        respond(dispatched=True)
    if kind == 'start' and not next(app_windows('browser'), None):
        open_app('browser')
    if kind in ('observe', 'start'):
        from PIL import ImageGrab
        before = window()
        image = ImageGrab.grab(xdisplay=display)
        if image.size != (1280, 800) or window() != before:
            raise ValueError('Desktop changed')
        buffer = io.BytesIO()
        image.convert('RGB').save(buffer, format='JPEG', quality=82)
        respond(windowId=before[0], window=before[1], image=base64.b64encode(buffer.getvalue()).decode())
    if 'windowId' in request and (not request['windowId'] or window() != (request['windowId'], request['window'])):
        respond(dispatched=False)
    if kind in ('click', 'double_click'):
        run('xdotool', 'mousemove', str(request['x']), str(request['y']), 'click',
            '--repeat', '2' if kind == 'double_click' else '1', '1')
    elif kind == 'key':
        run('xdotool', 'key', '--clearmodifiers', request['key'])
    elif kind == 'type':
        run('xdotool', 'type', '--clearmodifiers', '--delay', '3', '--', request['text'])
    elif kind == 'scroll':
        delta = request['delta']
        run('xdotool', 'click', '--repeat', str(abs(delta)), '4' if delta < 0 else '5')
    else:
        raise ValueError('Unsupported input')
    respond(dispatched=True)
except Exception:
    print(json.dumps(dict(ok=False)))
