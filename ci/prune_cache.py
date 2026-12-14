#!/usr/bin/env python3
"""Bound expensive caches to prevent GitHub Actions eviction thrashing."""

from __future__ import annotations

import argparse
import os
import shutil
from pathlib import Path


def disk_bytes(path: Path) -> int:
    total = 0
    for base, dirs, files in os.walk(path, followlinks=False):
        for name in dirs + files:
            node = Path(base) / name
            total += node.lstat().st_size
    return total


def prune_cache(root: Path, budget_mb: int) -> tuple[int, int]:
    if not root.exists():
        return 0, 0
    entries = [item for item in root.iterdir() if item.is_dir()]
    entries.sort(key=lambda item: item.stat().st_mtime_ns, reverse=True)
    budget = budget_mb * 1024 * 1024
    size = 0
    kept = 0
    for path in entries:
        current = disk_bytes(path)
        if size + current > budget:
            shutil.rmtree(path)
        else:
            size += current
            kept += 1
    return kept, size


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--extracted-mb", type=int, default=256)
    parser.add_argument("--compiled-mb", type=int, default=96)
    args = parser.parse_args()
    for name, limit in (("sdk-extracted", args.extracted_mb), ("compiled", args.compiled_mb)):
        if limit < 0:
            raise ValueError("cache budget cannot be negative")
        kept, size = prune_cache(args.root / name, limit)
        print(f"{name}: kept {kept} snapshots, {size / 1024 / 1024:.1f} MiB (budget {limit} MiB)")


if __name__ == "__main__":
    main()
