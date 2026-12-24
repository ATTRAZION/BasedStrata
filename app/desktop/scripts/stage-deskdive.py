#!/usr/bin/env python3
"""Stage DeskDive, the desktop control tool server, into src-tauri/resources/deskdive.

    python app/desktop/scripts/stage-deskdive.py --src D:\\Basalt\\deskdive\\deskdive.exe
    STRATA_DESKDIVE_SRC=... python app/desktop/scripts/stage-deskdive.py
    python app/desktop/scripts/stage-deskdive.py --check

The host offers the staged copy in Settings -> Tools as the "deskdive" tool server on first start
(app/host/server/index.mjs), with the arguments `mcp` and a 120-second time limit. No model or
runtime is fetched here: the file is the DeskDive binary built for this platform.
"""

from __future__ import annotations

import argparse
import os
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "src-tauri" / "resources" / "deskdive"
NAME = "deskdive.exe" if sys.platform == "win32" else "deskdive"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", type=Path, default=os.environ.get("STRATA_DESKDIVE_SRC"), help="the deskdive binary to ship")
    ap.add_argument("--check", action="store_true", help="verify what is staged and exit")
    a = ap.parse_args()
    target = OUT / NAME
    if a.check:
        if not target.is_file():
            print(f"stage-deskdive --check: DeskDive is not staged: {target}", file=sys.stderr)
            return 1
        print(f"staged DeskDive ok: {target} ({target.stat().st_size} bytes)")
        return 0
    src = a.src.expanduser() if a.src else Path("D:/Basalt/deskdive/deskdive.exe")
    if not src.is_file():
        print(f"stage-deskdive: the DeskDive binary is not there: {src} (pass --src)", file=sys.stderr)
        return 1
    OUT.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, target)
    print(f"staged DeskDive into {target}: {target.stat().st_size} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
