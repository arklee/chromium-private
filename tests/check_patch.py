"""Check application and clean reversal against upstream source blobs."""
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "chromium"))
import overlay

with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    files = {}
    for name in ("chrome/BUILD.gn", "chrome/app/BUILD.gn", "chrome/app/chrome_main_delegate.cc"):
        path = root / name
        path.parent.mkdir(exist_ok=True, parents=True)
        url = f"https://raw.githubusercontent.com/chromium/chromium/{overlay.REVISION}/{name}"
        with urllib.request.urlopen(url, timeout=45) as response:
            files[path] = response.read()
        path.write_bytes(files[path])
    subprocess.run(["git", "init", "-q"], cwd=root, check=True)
    # The raw upstream blobs use LF, including on Windows.
    subprocess.run(["git", "config", "--local", "core.autocrlf", "false"], cwd=root, check=True)
    overlay.apply(root, check=True)
    overlay.apply(root)
    header = root / "chrome/app/required_https_proxy.h"
    assert header.read_text() == (overlay.ROOT / header.name).read_text()
    assert all(b"required_https_proxy.h" in p.read_bytes() for p in files)
    overlay.apply(root, reverse=True)
    assert not header.exists() and all(p.read_bytes() == data for p, data in files.items())
    print("Verified Chromium patch and clean reversal", overlay.REVISION)
