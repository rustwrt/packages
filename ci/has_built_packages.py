#!/usr/bin/env python3
"""Exit success only when a finished SDK result contains actual verified build outputs."""
from __future__ import annotations

import argparse
from pathlib import Path

from common import load_json, sha256_file


def has_built_packages(root: Path) -> bool:
    validated = 0
    for result_path in sorted(root.rglob("result.json")):
        result = load_json(result_path)
        packages = result_path.parent / "packages"
        for item in result.get("built", []):
            name = str(item["asset"])
            path = packages / name
            if not path.is_file():
                raise ValueError(f"completed package listed without output bytes: {path}")
            if path.stat().st_size != int(item["size"]) or sha256_file(path) != item["sha256"]:
                raise ValueError(f"invalid completed package hash or size: {path}")
            if not name.endswith((".ipk", ".apk")):
                raise ValueError(f"unexpected package extension: {name}")
            print("Publishable SDK artifact:", name)
            validated += 1
    return validated > 0


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    try:
        found = has_built_packages(args.output)
    except (ValueError, KeyError) as exc:
        print(f"::error::{exc}")
        raise SystemExit(2) from exc
    if not found:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
