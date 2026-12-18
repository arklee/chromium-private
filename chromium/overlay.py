"""Apply the desktop patch to a clean Chromium checkout for one build."""
from pathlib import Path
import os
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
REVISION = (ROOT / "revision").read_text(encoding='utf-8').strip()


def patch():
    name = "chrome/app/required_https_proxy.h"
    header = (ROOT / Path(name).name).read_text(encoding='utf-8').splitlines()
    addition = [f"diff --git a/{name} b/{name}", "new file mode 100644",
                "--- /dev/null", f"+++ b/{name}", f"@@ -0,0 +1,{len(header)} @@"]
    addition.extend("+" + line for line in header)
    return ((ROOT / "startup.patch").read_text(encoding='utf-8') + "\n".join(addition) + "\n").encode()


def apply(src, reverse=False, check=False):
    args = ["git", "apply", "--whitespace=error"]
    if reverse:
        args.append("--reverse")
    if check:
        args.append("--check")
    subprocess.run(args, cwd=src, input=patch(), check=True)


def report_space(src, stage):
    free = shutil.disk_usage(src).free / 1e9
    print(f"{stage}: {free:.1f} GB free on {src}", flush=True)


def main():
    if sys.argv[1:] == ["--export"]:
        sys.stdout.buffer.write(patch())
        return
    src = Path.cwd()
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    if head != REVISION:
        sys.exit(f"Expected Chromium {REVISION}, got {head}")
    if subprocess.check_output(["git", "status", "--porcelain"]):
        sys.exit("Chromium checkout has local changes")
    if sys.argv[1:] == ["--check"]:
        apply(src, check=True)
        print("Patch ready at", head)
        return
    if len(sys.argv) != 3 or sys.argv[1] not in ("win", "mac"):
        sys.exit("Usage from Chromium src: python3 overlay.py win|mac out/Directory")
    win = sys.argv[1] == "win"
    output = sys.argv[2]
    jobs = int(os.getenv("CHROMIUM_JOBS", "3" if win else "5"))
    if not 1 <= jobs <= 128:
        sys.exit("CHROMIUM_JOBS must be between 1 and 128")
    report_space(src, "Before GN")
    apply(src, check=True)
    apply(src)
    try:
        subprocess.run(["gn.bat" if win else "gn", "gen", output], check=True)
        report_space(src, "Before compile")
        subprocess.run(["autoninja.bat" if win else "autoninja", "-j", str(jobs), "-C", output,
                        "mini_installer" if win else "chrome"], check=True)
    finally:
        apply(src, reverse=True)
        report_space(src, "After build attempt")


if __name__ == "__main__":
    main()
