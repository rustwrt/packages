#!/usr/bin/env python3
"""Remove only obsolete assets explicitly proven superseded by a signed publish."""
from __future__ import annotations
import argparse
import os
import re
import subprocess
from pathlib import Path
from common import load_json
from incremental_release import protected_assets

ALLOWED = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.+-]*$")
PACKAGE = re.compile(r"^[A-Za-z0-9].*\.(?:ipk|apk)$")
FEED = re.compile(r"^feed--[A-Za-z0-9_.+-]+$")


def retire(path: Path, manifest: Path, state: Path, repo: str, enabled: bool) -> list[str]:
    candidates = load_json(path).get("assets", [])
    if len(candidates) != len(set(candidates)):
        raise ValueError("duplicate obsolete release filenames")
    protected = protected_assets(load_json(manifest), load_json(state))
    if any(name in protected or not ALLOWED.fullmatch(name)
           or not (PACKAGE.fullmatch(name) or FEED.fullmatch(name))
           for name in candidates):
        raise ValueError("refusing to delete referenced, unknown or unsafe assets")
    if not enabled:
        print("DRY RUN obsolete names:", *candidates)
        return candidates
    if not os.environ.get("GH_TOKEN") or not repo:
        raise ValueError("authenticated GitHub publication required for deletion")
    # The caller must run this only after publish_release.py has checked all
    # uploaded file digests against the remote stable release.
    result = subprocess.run(["gh", "api", f"repos/{repo}/releases/tags/stable"],
                            check=True, capture_output=True, text=True)
    import json
    data = json.loads(result.stdout)
    release_id = data["id"]
    output = subprocess.run(["gh", "api", "--paginate", "--slurp",
                             f"repos/{repo}/releases/{release_id}/assets?per_page=100"],
                            check=True, capture_output=True, text=True)
    pages = json.loads(output.stdout)
    remote = {asset["name"]: asset["id"] for page in pages for asset in page}
    for name in candidates:
        if name not in remote:
            continue
        subprocess.run(["gh", "api", "--method", "DELETE",
                        f"repos/{repo}/releases/assets/{remote[name]}"], check=True)
        print("RETIRED", name)
    return candidates


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--retire", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY"))
    parser.add_argument("--enabled", action="store_true")
    args = parser.parse_args()
    retire(args.retire, args.manifest, args.state, args.repo, args.enabled)


if __name__ == "__main__":
    main()
