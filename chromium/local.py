"""Build a dedicated pinned desktop checkout with conservative defaults."""
import argparse
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys

from overlay import ROOT, report_space


def settings(win):
    cpu = 'x64' if win else 'arm64'
    return ('is_debug = false\nis_component_build = false\nsymbol_level = 0\n'
            f'target_cpu = "{cpu}"\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('src', type=Path, help='Chromium src directory made by prepare.py')
    parser.add_argument('--jobs', type=int, choices=range(1, 129), metavar='N')
    parser.add_argument('--build', action='store_true', help='run hooks, build and test')
    args = parser.parse_args()
    win = sys.platform == 'win32'
    if not ((win and platform.machine().lower() in ('amd64','x86_64')) or
            (sys.platform == 'darwin' and platform.machine() == 'arm64')):
        sys.exit('Supported targets: Windows x64, Apple Silicon macOS')
    src = args.src.resolve(strict=True)
    if not (src.parent / '.gclient').is_file() or not (src / 'chrome').is_dir():
        sys.exit('Expected a depot_tools workspace and Chromium src directory')
    tools = ['git', 'gclient', 'gn', 'autoninja', 'openssl', 'node']
    for name in tools:
        if not shutil.which(name):
            sys.exit(f'Missing tool on PATH: {name}')
    jobs = args.jobs or (3 if win else 5)
    out = 'out/CIWin' if win else 'out/CIMac'
    env = dict(os.environ, CHROMIUM_JOBS=str(jobs), DEPOT_TOOLS_WIN_TOOLCHAIN='0')
    overlay = (sys.executable, '-B', str(ROOT / 'overlay.py'))

    def run(*argv):
        subprocess.run(argv, check=True, cwd=src, env=env)

    report_space(src, 'Before hooks')
    run(*overlay, '--check')
    config = src / out / 'args.gn'
    if config.exists() and config.read_text(encoding='utf8') != settings(win):
        sys.exit(f'Existing settings differ. Review {config} before proceeding.')
    print(f'Target {out}, jobs {jobs}', flush=True)
    if not args.build:
        print('Preflight complete. No compilation requested.')
        return
    run(shutil.which('gclient'), 'runhooks')
    config.parent.mkdir(exist_ok=True, parents=True)
    if not config.exists():
        config.write_text(settings(win), encoding='ascii')
    run(*overlay, 'win' if win else 'mac', out)
    browser = src / out / ('chrome.exe' if win else 'Chromium.app/Contents/MacOS/Chromium')
    run('node', str(ROOT.parent / 'tests' / 'proxy.mjs'), str(browser), '--patched')
    print('Validated', browser)


if __name__ == '__main__':
    main()
