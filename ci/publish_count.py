#!/usr/bin/env python3
"""Count verified source-build outputs admitted to a prepared stable manifest.

Read-only display evidence, after site_release.py has verified and assembled
selected SDK results. Never changes the manifest or publication decision.
"""
from __future__ import annotations

import argparse
from pathlib import Path
from typing import Any

from common import load_json, sha256_file


def verified_file(directory: Path, name: str, size: int, digest: str) -> bool:
    if Path(name).name != name or name in ("", ".", ".."):
        raise ValueError("invalid manifest package filename")
    path = directory / name
    return (path.is_file() and not path.is_symlink() and
            path.stat().st_size == size and sha256_file(path) == digest)


def count_new_verified_outputs(previous: Path, staged: Path, assembly: dict[str, Any]) -> int:
    """Count unique new binary names sourced from the verified build result."""
    before = load_json(previous / "package-feed.json")
    after = load_json(staged / "package-feed.json")
    old_rows = {row["name"]: row for row in before.get("packages", [])}
    new_rows = {row["name"]: row for row in after.get("packages", [])}
    old_state = before.get("build_state", {}).get("entries", {})
    new_state = after.get("build_state", {}).get("entries", {})
    added = set()
    for record in assembly.get("records", []):
        key = str(record["state_key"])
        item = new_state.get(key, {})
        if item.get("status") != "built" or any(
            item.get(field) != record.get(field) for field in ("fingerprint", "sha256", "size")
        ):
            # Pending/unsupported/immutable-collision records are not admitted.
            continue
        names = item.get("assets", [])
        if len(names) != 1:
            raise ValueError("prepared build state has no unique binary name")
        name = names[0]
        row = new_rows.get(name, {})
        size, digest = record["size"], record["sha256"]
        if row.get("size") != size or row.get("sha256") != digest or not verified_file(staged, name, size, digest):
            raise ValueError("prepared binary does not match admitted build record")
        old_row = old_rows.get(name, {})
        if (old_row.get("size") == size and old_row.get("sha256") == digest
                and verified_file(previous, name, size, digest)):
            # Same filename and bytes already in the stable release.
            continue
        old = old_state.get(key, {})
        if (old.get("status") == "built"
                and all(old.get(field) == item.get(field) for field in ("fingerprint", "size", "sha256"))
                and any(old_name in old_rows and verified_file(previous, old_name, size, digest)
                        for old_name in old.get("assets", []))):
            # Pure legacy filename migration of an already verified build.
            continue
        added.add(name)
    return len(added)


def publish_title(count: int) -> str:
    return f"Publish stable · {count} {'package' if count == 1 else 'packages'}"


def main() -> None:
    parser = argparse.ArgumentParser()
    for name in ("previous", "staged", "assembly"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--github-output", type=Path, required=True)
    args = parser.parse_args()
    count = count_new_verified_outputs(args.previous, args.staged, load_json(args.assembly))
    title = publish_title(count)
    print(title, flush=True)
    with args.github_output.open("a", encoding="utf-8") as stream:
        stream.write(f"count={count}\ntitle={title}\n")


if __name__ == "__main__":
    main()
