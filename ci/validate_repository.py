#!/usr/bin/env python3
"""Fast repository checks that do not build packages locally."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

from discover_packages import discover

ROOT = Path(__file__).resolve().parents[1]
PINNED_ACTION = re.compile(r"^\s*-?\s*uses:\s*([^\s]+)", re.M)
SHA_PIN = re.compile(r"^[^@]+@[a-f0-9]{40}$")


def main() -> None:
    packages = discover(ROOT)
    names = [str(package["name"]) for package in packages]
    if len(names) != len(set(names)):
        raise SystemExit("duplicate package names discovered")
    if "sponsorblocktv" not in names or "warp" not in names:
        raise SystemExit("core packages were not discovered")

    for path in sorted((ROOT / ".github" / "workflows").glob("*.yml")):
        text = path.read_text(encoding="utf-8")
        if "\t" in text:
            raise SystemExit(f"tab indentation in {path}")
        for reference in PINNED_ACTION.findall(text):
            if reference.startswith("./"):
                continue
            if not SHA_PIN.fullmatch(reference):
                raise SystemExit(f"GitHub Action is not pinned by commit: {reference}")

    for path in sorted((ROOT / "ci").glob("*.json")) + [ROOT / "repository" / "config" / "support.json"]:
        json.loads(path.read_text(encoding="utf-8"))

    scripts = [
        ROOT / "utils" / "sponsorblocktv" / "files" / "sponsorblocktv-select-native",
        ROOT / "luci" / "luci-app-sponsorblocktv" / "root" / "usr" / "sbin" / "sponsorblocktv-deps",
    ]
    for script in scripts:
        subprocess.run(["sh", "-n", str(script)], check=True)
    print(f"Validated {len(packages)} package recipes and repository CI policy")


if __name__ == "__main__":
    main()
