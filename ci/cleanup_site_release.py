#!/usr/bin/env python3
"""Audit or remove release assets not referenced by package-feed.json."""
from __future__ import annotations

import argparse
import json
import os
import subprocess
from pathlib import Path

from common import load_json


def gh(*args: str) -> str:
    process = subprocess.run(["gh", *args], text=True, capture_output=True)
    if process.returncode:
        raise RuntimeError(process.stderr or process.stdout)
    return process.stdout


def audit(manifest_path: Path, repo: str, execute: bool) -> tuple[int, int]:
    manifest = load_json(manifest_path)
    if manifest.get("schema") != 2 or not isinstance(manifest.get("build_state"), dict):
        raise ValueError("refusing cleanup without schema 2 manifest and embedded build_state")
    rows = manifest.get("packages", [])
    expected = {"package-feed.json"} | {str(row["name"]) for row in rows}
    if len(expected) != len(rows) + 1:
        raise ValueError("duplicate package filename in manifest")

    release = json.loads(gh("api", f"repos/{repo}/releases/tags/stable"))
    pages = json.loads(gh(
        "api", "--paginate", "--slurp",
        f"repos/{repo}/releases/{release['id']}/assets?per_page=100",
    ))
    remote = {item["name"]: item for page in pages for item in page}
    missing = sorted(expected - set(remote))
    if missing:
        raise RuntimeError(f"release is missing referenced assets: {missing[:20]}")

    by_name = {str(row["name"]): row for row in rows}
    for name, row in by_name.items():
        item = remote[name]
        if int(item["size"]) != int(row["size"]):
            raise RuntimeError(f"remote size mismatch: {name}")
        if item.get("digest") and item["digest"] != "sha256:" + row["sha256"]:
            raise RuntimeError(f"remote digest mismatch: {name}")

    extras = sorted(set(remote) - expected)
    for name in extras:
        print(("DELETE" if execute else "DRY-DELETE"), name)
        if execute:
            gh("api", "--method", "DELETE",
               f"repos/{repo}/releases/assets/{remote[name]['id']}")
    print("AUDIT", len(rows), "packages;", len(extras), "extras")
    return len(rows), len(extras)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", "rustwrt/packages"))
    parser.add_argument("--execute", action="store_true")
    args = parser.parse_args()
    audit(args.manifest, args.repo, args.execute)


if __name__ == "__main__":
    main()
