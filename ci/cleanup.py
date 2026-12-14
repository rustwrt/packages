#!/usr/bin/env python3
"""Delete only unreferenced managed assets after a verified stable publish."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
from pathlib import Path

from common import load_json

FIXED = {"build-state.json", "package-feed.json", "package-feed.json.sig", "SHA256SUMS", "SHA256SUMS.sig"}
PACKAGE_ASSET = re.compile(r".+\.(?:ipk|apk)$")
LEGACY_FEED_ASSET = re.compile(r"^rustwrt-.+(?:\.adb|-Packages(?:\.gz|\.sig)?)$")


def gh_json(command: list[str]) -> object:
    result = subprocess.run(["gh", *command], check=True, text=True, stdout=subprocess.PIPE)
    return json.loads(result.stdout)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY"))
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--enabled", action="store_true")
    parser.add_argument("--keep-rollbacks", type=int, default=3)
    args = parser.parse_args()
    if not args.repo or not os.environ.get("GH_TOKEN"):
        raise SystemExit("GITHUB_REPOSITORY and GH_TOKEN are required")
    state = load_json(args.state)
    referenced = set(FIXED)
    for entry in state["entries"].values():
        referenced.update(entry.get("assets", []))
    for feed in state.get("feeds", []):
        referenced.update(feed.get("indexes", {}).values())
        if feed.get("signing_key"):
            referenced.add(feed["signing_key"])

    release = gh_json(["api", f"repos/{args.repo}/releases/tags/stable"])
    asset_pages = gh_json(["api", "--paginate", "--slurp", f"repos/{args.repo}/releases/{release['id']}/assets?per_page=100"])
    release_assets = [asset for page in asset_pages for asset in page]
    stale = []
    for asset in release_assets:
        name = asset["name"]
        managed = name.startswith(("feed--", "key--")) or PACKAGE_ASSET.fullmatch(name) or LEGACY_FEED_ASSET.fullmatch(name)
        if managed and name not in referenced:
            stale.append(asset)
    for asset in stale:
        print("Delete release asset" if args.enabled else "Would delete release asset", asset["name"])
        if args.enabled:
            subprocess.run(["gh", "api", "--method", "DELETE", f"repos/{args.repo}/releases/assets/{asset['id']}"], check=True)

    artifact_pages = gh_json(["api", "--paginate", "--slurp", f"repos/{args.repo}/actions/artifacts?per_page=100"])
    artifact_items = [artifact for page in artifact_pages for artifact in page.get("artifacts", [])]
    rollback = sorted(
        (item for item in artifact_items if item["name"].startswith("stable-rollback-")),
        key=lambda item: item["created_at"],
        reverse=True,
    )
    for artifact in rollback[max(0, args.keep_rollbacks):]:
        print("Delete rollback artifact" if args.enabled else "Would delete rollback artifact", artifact["name"])
        if args.enabled:
            subprocess.run(["gh", "api", "--method", "DELETE", f"repos/{args.repo}/actions/artifacts/{artifact['id']}"], check=True)
    print("Unreferenced assets:", len(stale), "rollback artifacts retained:", min(len(rollback), args.keep_rollbacks))


if __name__ == "__main__":
    main()
