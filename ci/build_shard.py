#!/usr/bin/env python3
"""Build several resolved SDK entries sequentially inside one Actions job."""

from __future__ import annotations

import argparse
import os
import tempfile
from pathlib import Path

from build_cache import restore_completed_build, store_completed_build
from build_sdk import build
from common import load_json, safe_id, save_json


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--shard", type=Path, required=True)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    shard = load_json(args.shard)
    entries = shard.get("entries", [])
    if not entries:
        raise ValueError("build shard is empty")
    args.output.mkdir(parents=True, exist_ok=True)
    summary = []
    # Share verified archives and feed snapshots between multiple SDK entries.
    # In Actions, env-provided cache paths persist across runs; standalone
    # builds use a temporary per-shard cache that is removed after the shard.
    with tempfile.TemporaryDirectory(prefix="rustwrt-shard-cache-") as cache_name:
        cache_dir = Path(cache_name)
        cache_names = ("SDK", "FEED", "SOURCE")
        for name in cache_names:
            os.environ.setdefault(
                f"RUSTWRT_{name}_CACHE_DIR", str(cache_dir / name.lower())
            )
        for index, entry in enumerate(entries, start=1):
            entry_directory = args.output / f"{index:03d}-{safe_id(str(entry['id']))}"
            print(f"::group::SDK entry {index}/{len(entries)}: {entry['id']}", flush=True)
            result = restore_completed_build(entry, entry_directory)
            if result is None:
                result = build(entry, args.root.resolve(), entry_directory)
                # Successful SDK entries survive later shard failures and
                # can be reused in a subsequent CI run if fingerprints match.
                store_completed_build(entry, result, entry_directory)
            save_json(entry_directory / "result.json", result)
            summary.append({
                "id": entry["id"],
                "built": len(result["built"]),
                "unsupported": len(result["unsupported"]),
            })
            print("::endgroup::", flush=True)
    save_json(args.output / "shard-result.json", {
        "schema": 1,
        "id": shard.get("id"),
        "entries": summary,
    })
    print(f"Completed {len(entries)} SDK entries in shard {shard.get('id')}")


if __name__ == "__main__":
    main()
