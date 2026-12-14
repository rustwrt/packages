#!/usr/bin/env python3
"""Publish stable assets in dependency-first order and verify GitHub digests."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import tempfile
from pathlib import Path

from common import load_json, sha256_file

FIXED_LAST = ("build-state.json", "SHA256SUMS", "SHA256SUMS.sig", "package-feed.json.sig", "package-feed.json")


def gh(command: list[str], check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["gh", *command], check=check, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)


def release(repo: str) -> dict[str, object] | None:
    result = gh(["api", f"repos/{repo}/releases/tags/stable"], check=False)
    if result.returncode:
        return None
    return json.loads(result.stdout)


def ensure_release(repo: str) -> dict[str, object]:
    current = release(repo)
    if current:
        return current
    gh([
        "release", "create", "stable", "--repo", repo, "--title", "RustWRT stable",
        "--notes", "Rolling verified RustWRT package collection. Package versions remain independent.",
        "--latest",
    ])
    current = release(repo)
    if not current:
        raise RuntimeError("stable release was not created")
    return current


def existing_assets(repo: str) -> dict[str, dict[str, object]]:
    current = release(repo)
    if not current:
        return {}
    result = gh(["api", "--paginate", "--slurp", f"repos/{repo}/releases/{current['id']}/assets?per_page=100"])
    pages = json.loads(result.stdout)
    assets = [asset for page in pages for asset in page]
    return {asset["name"]: asset for asset in assets}


def upload(repo: str, path: Path, existing: dict[str, dict[str, object]], fixed: bool = False) -> None:
    current = existing.get(path.name)
    digest = "sha256:" + sha256_file(path)
    if current and current.get("digest") == digest and current.get("size") == path.stat().st_size:
        print("Unchanged:", path.name)
        return
    if current and not fixed:
        raise RuntimeError(f"immutable release asset collision: {path.name}")
    command = ["release", "upload", "stable", str(path), "--repo", repo]
    if current:
        command.append("--clobber")
    gh(command)
    existing[path.name] = {"name": path.name, "digest": digest, "size": path.stat().st_size}


def verify_remote(repo: str, assets_directory: Path) -> None:
    remote = existing_assets(repo)
    for path in sorted(assets_directory.iterdir()):
        asset = remote.get(path.name)
        expected = "sha256:" + sha256_file(path)
        if not asset or asset.get("size") != path.stat().st_size:
            raise RuntimeError(f"remote asset is missing or has the wrong size: {path.name}")
        if asset.get("digest") and asset["digest"] != expected:
            raise RuntimeError(f"remote asset digest mismatch: {path.name}")
        if not asset.get("digest"):
            with tempfile.TemporaryDirectory(prefix="rustwrt-release-check-") as temporary:
                gh(["release", "download", "stable", "--repo", repo, "--pattern", path.name, "--dir", temporary])
                if sha256_file(Path(temporary) / path.name) != expected.split(":", 1)[1]:
                    raise RuntimeError(f"download verification failed: {path.name}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY"))
    parser.add_argument("--assets", type=Path, required=True)
    args = parser.parse_args()
    if not args.repo or not os.environ.get("GH_TOKEN"):
        raise SystemExit("GITHUB_REPOSITORY and GH_TOKEN are required")
    ensure_release(args.repo)
    existing = existing_assets(args.repo)
    fixed = set(FIXED_LAST)
    for path in sorted(item for item in args.assets.iterdir() if item.is_file() and item.name not in fixed):
        upload(args.repo, path, existing)
    for filename in FIXED_LAST:
        path = args.assets / filename
        if not path.is_file():
            raise RuntimeError(f"missing final metadata asset: {filename}")
        upload(args.repo, path, existing, fixed=True)
    verify_remote(args.repo, args.assets)
    gh(["release", "edit", "stable", "--repo", args.repo, "--latest"])
    print("Stable release verified")


if __name__ == "__main__":
    main()
