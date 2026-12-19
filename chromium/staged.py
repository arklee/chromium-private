"""One Windows Actions slice, with Siso state and NTFS timestamps in a 7z archive."""
import argparse
import ctypes
import os
from pathlib import Path
import signal
import subprocess
import sys

from local import settings
from overlay import ROOT, REVISION, apply

OUT = Path('out/CIWin')
STATE = OUT / '.siso_fs_state'


def summary(line):
    print(line, flush=True)
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf8') as stream:
        print(line, file=stream)


def compile_slice(minutes):
    # This child owns a private console so Ctrl+C cannot reach the Actions runner.
    signal.signal(signal.SIGINT, lambda *_: None)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    if not kernel.GetConsoleCP():
        raise RuntimeError('Missing private console')
    command = ['autoninja.bat', '-j', '4', '-C', OUT, 'mini_installer']
    with subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=sys.stdout,
                          stderr=sys.stderr) as proc:
        try:
            return proc.wait(timeout=minutes * 60)
        except subprocess.TimeoutExpired:
            print('Slice deadline reached, requesting Siso shutdown', flush=True)
            if not kernel.GenerateConsoleCtrlEvent(0, 0):
                raise ctypes.WinError(ctypes.get_last_error())
            code = proc.wait(timeout=180)
            return 75 if code else 0


def object_times():
    return {p: p.stat().st_mtime_ns for p in (OUT / 'obj').rglob('*.obj')}


def pin_times():
    # Only for a clean, immutable checkout of the same revision and patch.
    # Keep freshly fetched inputs older than the restored build outputs.
    for root, dirs, files in os.walk('.'):
        dirs[:] = [d for d in dirs if d not in ('.git', '.cipd') and not (root == '.' and d == 'out') and not os.path.islink(os.path.join(root, d))]
        for name in files:
            path = os.path.join(root, name)
            if not os.path.islink(path) and os.access(path, os.W_OK):
                os.utime(path, (1704067200, 1704067200))


def stage(number, minutes):
    src = Path(os.environ['BUILDROOT']) / 'src'
    archive = Path(os.environ['GITHUB_WORKSPACE']) / 'checkpoint.7z'
    os.chdir(src)
    if subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip() != REVISION:
        raise RuntimeError('Unexpected checkout')
    subprocess.run(['gclient.bat', 'runhooks'], check=True)
    apply(src, check=True)
    apply(src)
    summary(f'### Windows stage {number} · {minutes} minute compile budget')
    pin_times()
    if number > 1:
        subprocess.run(['7z', 'x', '-y', '-bso0', archive], check=True)
        archive.unlink()
        if not STATE.stat().st_size or (OUT / 'args.gn').read_text() != settings(True):
            raise RuntimeError('Invalid build state')
    else:
        OUT.mkdir(parents=True, exist_ok=True)
        (OUT / 'args.gn').write_text(settings(True), encoding='ascii')
    # These inputs changed since the original checkpoint. Force reprocessing.
    for suffix in ('ts', 'html.ts'):
        (src / f'chrome/browser/resources/settings/system_page/system_page.{suffix}').touch(exist_ok=True)
    before = object_times()
    summary(f'Restored {len(before)} object files')
    subprocess.run(['gn.bat', 'gen', OUT], check=True)
    child = [sys.executable, '-u', str(ROOT / 'staged.py'), '--compile', str(minutes)]
    with subprocess.Popen(child, creationflags=subprocess.CREATE_NEW_CONSOLE,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          stdin=subprocess.DEVNULL) as proc:
        for line in proc.stdout:
            sys.stdout.buffer.write(line)
        code = proc.wait()
    if code not in (0, 75):
        raise RuntimeError(f'Build exited with {code}')
    after = object_times()
    kept = sum(after.get(p) == stamp for p, stamp in before.items())
    summary(f'{len(after)} object files after compilation, {kept} retained unchanged')
    if code == 0:
        if not (OUT / 'mini_installer.exe').is_file():
            raise RuntimeError('Missing installer')
        subprocess.run(['node', ROOT.parent / 'tests/proxy.mjs', (OUT / 'chrome.exe').resolve(),
                        '--patched'], check=True)
        result = 'done'
    else:
        if not STATE.stat().st_size or len(after) <= len(before) or (before and not kept):
            raise RuntimeError('No usable incremental progress')
        subprocess.run(['7z', 'a', '-t7z', '-mx=1', '-bso0', archive, 'out'], check=True)
        summary(f'Checkpoint size {archive.stat().st_size / 1e9:.2f} GB')
        result = 'resume'
    with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf8') as stream:
        print('result=' + result, file=stream)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--compile', type=int)
    parser.add_argument('--stage', type=int)
    parser.add_argument('--minutes', type=int)
    args = parser.parse_args()
    if args.compile:
        sys.exit(compile_slice(args.compile))
    stage(args.stage, args.minutes)
