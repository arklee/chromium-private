"""Fetch a dedicated pinned checkout, without generating or compiling targets."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

from overlay import REVISION, ROOT, report_space


def prepare(dest):
    if sys.platform not in ("win32", "darwin"):
        sys.exit("Prepare on the target Windows or macOS machine")
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        sys.exit("Choose a new or empty directory outside this repository")
    if dest.is_relative_to(ROOT.parent) or any(c.isspace() for c in str(dest)):
        sys.exit("Use a separate short path without spaces")
    tool = shutil.which("gclient.bat" if sys.platform == "win32" else "gclient")
    if not tool or not shutil.which("git"):
        sys.exit("Install Git and add depot_tools to PATH first")
    dest.mkdir(parents=True, exist_ok=True)
    report_space(dest, "Before checkout")
    if shutil.disk_usage(dest).free < 100_000_000_000:
        sys.exit("Less than 100 GB free for the checkout")
    env = dict(os.environ, DEPOT_TOOLS_WIN_TOOLCHAIN="0")
    # Match Chromium's LF checkout without writing global Git preferences.
    count = int(env.get("GIT_CONFIG_COUNT", 0))
    env[f"GIT_CONFIG_KEY_{count}"] = "core.autocrlf"
    env[f"GIT_CONFIG_VALUE_{count}"] = "false"
    env["GIT_CONFIG_COUNT"] = str(count + 1)

    def run(*args, cwd=dest):
        subprocess.run(args, cwd=cwd, check=True, env=env)

    run(tool, "config", "--unmanaged", "https://chromium.googlesource.com/chromium/src.git")
    run(tool, "sync", "--nohooks", "--no-history", "--revision", "src@" + REVISION)
    src = dest / "src"
    report_space(src, "After sync")
    run("git", "config", "--local", "core.autocrlf", "false", cwd=src)
    run(sys.executable, "-B", str(ROOT / "overlay.py"), "--check", cwd=src)
    print("CHROMIUM_SRC =", src)
    print("Stopped before hooks, GN generation and compilation.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    prepare(parser.parse_args().directory.resolve())
