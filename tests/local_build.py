"""Dry-run the desktop build orchestration without invoking the toolchain."""
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'chromium'))
import local
import overlay

for target, cpu, jobs, folder in [('win32','AMD64',3,'CIWin'), ('darwin','arm64',5,'CIMac')]:
    with tempfile.TemporaryDirectory() as directory:
        parent = Path(directory)
        src = parent / 'src'
        (src / 'chrome').mkdir(parents=True)
        (parent / '.gclient').touch()
        config = src / 'out' / folder / 'args.gn'
        with patch.object(sys, 'platform', target), patch.object(local.platform, 'machine', return_value=cpu), \
             patch.object(local.shutil, 'which', side_effect=lambda name:name), \
             patch.object(local.subprocess, 'run') as run, patch.object(sys, 'argv', ['local.py', str(src)]):
            local.main()
            assert run.call_count == 1 and run.call_args.args[0][-1] == '--check'
            assert not config.exists()
            sys.argv.append('--build')
            local.main()
            assert 'symbol_level = 0' in config.read_text()
            assert run.call_args.kwargs['env']['CHROMIUM_JOBS'] == str(jobs)
            assert run.call_args.args[0][-1] == '--patched'
            sys.argv.extend(['--jobs', '2'])
            local.main()
            assert run.call_args.kwargs['env']['CHROMIUM_JOBS'] == '2'
            config.write_text('other settings')
            try:
                local.main()
            except SystemExit as e:
                assert 'differ' in str(e)
            else:
                raise AssertionError('Overwrote existing configuration')
        with patch.object(sys, 'argv', ['overlay.py', 'win' if target=='win32' else 'mac', 'out/'+folder]), \
             patch.object(overlay.subprocess, 'check_output', side_effect=[overlay.REVISION,'']), \
             patch.object(overlay, 'apply') as apply, patch.object(overlay.subprocess, 'run') as run, \
             patch.dict(overlay.os.environ, {'CHROMIUM_JOBS':str(jobs)}):
            run.side_effect=[None,RuntimeError('test interruption')]
            try:
                overlay.main()
            except RuntimeError:
                pass
            assert run.call_args.args[0][1:3] == ['-j',str(jobs)]
            assert apply.call_args.kwargs['reverse']
print('Simulated desktop build orchestration passed')
