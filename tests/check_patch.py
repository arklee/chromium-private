"""Apply and reverse against the exact upstream files, without compiling."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "chromium"))
import overlay

UI = 'chrome/browser/resources/settings/system_page/system_page.'
HANDLER = 'chrome/browser/ui/webui/settings/system_handler.cc'
FILES = ['chrome/BUILD.gn', 'chrome/app/BUILD.gn', 'chrome/app/chrome_main_delegate.cc',
         UI+'ts', UI+'html.ts', UI+'css', HANDLER, HANDLER[:-2]+'h',
         'chrome/browser/ui/webui/settings/BUILD.gn']


def fetch(name):
    url = f"https://raw.githubusercontent.com/chromium/chromium/{overlay.REVISION}/{name}"
    with urllib.request.urlopen(url, timeout=60) as response:
        return name, response.read()


def check(root):
    def read(name):
        return (root / name).read_text(encoding='utf-8')
    assert read('chrome/app/required_https_proxy.h') == (
        overlay.ROOT / 'required_https_proxy.h').read_text(encoding='utf-8')
    for path in FILES[:3]:
        assert 'required_https_proxy.h' in read(path)
    handler, page, template = read(HANDLER), read(UI+'ts'), read(UI+'html.ts')
    assert '"desktopHttpsProxy"' in handler and "'desktopHttpsProxy'" in page
    keys = set(re.findall(r'desktopProxy[A-Z]\w+', template + page))
    strings = set(re.findall(r'AddString\("(desktopProxy\w+)"', handler))
    used = set(re.findall(r"\$i18n\{(desktopProxy\w+)\}|'(desktopProxy\w+)'", template + page))
    assert {a or b for a,b in used} == strings and strings <= keys
    assert 'ProxyConfigDictionary::CreateFixedServers' in handler
    assert 'ClearPref(kProxy)' in handler
    assert 'desktop_https_proxy' in handler
    assert 'required_https_proxy::IsValidEndpoint(next)' in handler
    for element in ['Endpoint','Save','Reset','Status']:
        assert f'id="desktopProxy{element}"' in template
    for action in ('Reset', 'Save'):
        handler_name = f'onDesktopProxy{action}Click_'
        assert '@click="${this.' + handler_name + '}"' in template
        assert f'protected {handler_name}()' in page
    assert 'type="password"' not in template


with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    with ThreadPoolExecutor(max_workers=4) as pool:
        files = dict(pool.map(fetch, FILES))
    for name, data in files.items():
        path = root / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_bytes(data)
    subprocess.run(["git", "init", "-q"], cwd=root, check=True)
    subprocess.run(["git", "config", "--local", "core.autocrlf", "false"], cwd=root, check=True)
    overlay.apply(root, check=True)
    overlay.apply(root)
    check(root)
    overlay.apply(root, reverse=True)
    assert not (root / "chrome/app/required_https_proxy.h").exists()
    assert all((root / name).read_bytes() == data for name, data in files.items())
    print("Verified Chromium patch, UI bindings and clean reversal", overlay.REVISION)
