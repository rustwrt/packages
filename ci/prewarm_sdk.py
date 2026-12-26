#!/usr/bin/env python3
"""Optional early save of immutable official pristine SDKs for shared cold jobs.

No feeds, Kconfig, staging build results, or package outputs are added. The
regular build still verifies the restored snapshot or rebuilds cold.
"""
from __future__ import annotations

import argparse
import json
import re
import tempfile
import time
from pathlib import Path
from urllib.parse import quote

from build_sdk import download, extract_sdk
from sdk_cache import cached_sdk_download
from prepared_sdk_cache import cache_root, restore_extracted_sdk, store_extracted_sdk
from prune_cache import disk_bytes
from candidate_count import get_api, MAX_METADATA_BYTES

MAX_CACHE_BYTES = 4096 * 1024 * 1024
from build_budget import PRISTINE_WAIT_MIN_SECONDS, PRISTINE_WAIT_MAX_SECONDS
POLL_SECONDS = 10
LEADER_CHECK_SECONDS = 30
REPO = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
CACHE_KEY = re.compile(r"rustwrt-pristine-v2-[A-Za-z]+-[a-f0-9]{64}-[a-f0-9]{64}-[0-9]+")


def prepare(shard):
    identities = {(entry["sdk_sha256"], entry["sdk_url"]) for entry in shard["entries"]}
    if len(identities) != 1:
        raise ValueError("mixed SDK identity for prewarm")
    sha, url = next(iter(identities))
    if sha != shard["sdk_sha256"] or not re.fullmatch(r"[a-f0-9]{64}", sha):
        raise ValueError("invalid planned SDK identity")
    root = cache_root()
    if root is None:
        return False
    with tempfile.TemporaryDirectory(prefix="rustwrt-pristine-prewarm-") as temp:
        path = Path(temp)
        sdk = restore_extracted_sdk(sha, path / "extract")
        if sdk is None:
            archive = path / "sdk.tar"
            cached_sdk_download(url, archive, sha, download)
            sdk = extract_sdk(archive, path / "extract")
            store_extracted_sdk(sha, sdk)
        # Same local snapshot and format as the ordinary build; cap the whole
        # early-save path rather than uploading an over-budget archive.
        snapshot = root / sha
        return ((snapshot / "manifest.json").is_file() and (snapshot / "sdk").is_dir()
                and disk_bytes(root) <= MAX_CACHE_BYTES)


def available_cache(repo, ref, key, run, deadline, fetch):
    suffix = "-" + run
    if not key.endswith(suffix):
        raise ValueError("cache key does not match source run")
    endpoint = (f"repos/{repo}/actions/caches?per_page=100&key={quote(key, safe='')}"
                f"&ref={quote(ref, safe='')}")
    result = json.loads(fetch(endpoint, deadline, limit=MAX_METADATA_BYTES))
    rows = result["actions_caches"]
    if not isinstance(rows, list) or len(rows) > 100:
        raise ValueError("invalid cache inventory")
    # Initial restore may already have hit a verified compatible old key.
    # Waiting is only for this peer group's exact current-run cache key.
    # Inventory alone is no trust; the restore/build still rehashes contents.
    return any(item.get("ref") == ref and item.get("key") == key for item in rows)


def leader_running(repo, run, leader_name, deadline, fetch):
    matching = []
    for page in range(1, 4):
        data = json.loads(fetch(f"repos/{repo}/actions/runs/{run}/jobs?filter=latest&per_page=100&page={page}",
                                deadline, limit=MAX_METADATA_BYTES))
        jobs = data["jobs"]
        if not isinstance(jobs, list) or len(jobs) > 100:
            raise ValueError("invalid source job inventory")
        matching.extend(job for job in jobs if job.get("name") == leader_name)
        if len(jobs) < 100:
            return len(matching) == 1 and matching[0].get("status") == "in_progress"
    return False


def wait_for_cache(repo, ref, key, run, leader_name, wait_seconds=PRISTINE_WAIT_MAX_SECONDS,
                   fetch=get_api, pause=time.sleep, monotonic=time.monotonic):
    if (not REPO.fullmatch(repo) or not run.isdecimal() or not CACHE_KEY.fullmatch(key)
            or not key.endswith("-" + run) or not ref.startswith("refs/") or not leader_name
            or not isinstance(wait_seconds, int)
            or not PRISTINE_WAIT_MIN_SECONDS <= wait_seconds <= PRISTINE_WAIT_MAX_SECONDS):
        return False
    deadline = monotonic() + wait_seconds
    next_leader_check = 0
    try:
        # The time deadline is authoritative; iteration cap is independent
        # defence against clocks/mocks which fail to advance.
        for _ in range(wait_seconds // POLL_SECONDS + 1):
            if monotonic() >= deadline:
                break
            if available_cache(repo, ref, key, run, deadline, fetch):
                return True
            if monotonic() >= next_leader_check:
                # Recheck leader periodically rather than twice per poll.
                # Do not wait on a queued, cancelled or completed leader.
                if not leader_running(repo, run, leader_name, deadline, fetch):
                    # Check once more in case the leader saved and completed
                    # between the previous cache poll and the job status call.
                    return available_cache(repo, ref, key, run, deadline, fetch)
                next_leader_check = monotonic() + LEADER_CHECK_SECONDS
            remain = deadline - monotonic()
            if remain <= 0:
                break
            pause(min(POLL_SECONDS, remain))
    except Exception:
        # Cache optimization must never hide or block the ordinary build.
        return False
    return False


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="action", required=True)
    warm = sub.add_parser("prepare")
    warm.add_argument("--shard", type=Path, required=True)
    warm.add_argument("--github-output", type=Path, required=True)
    wait = sub.add_parser("wait")
    for name in ("repo", "ref", "key", "run", "leader-name"):
        wait.add_argument("--" + name, required=True)
    wait.add_argument("--wait-seconds", type=int, required=True)
    args = parser.parse_args()
    if args.action == "prepare":
        ready = prepare(json.loads(args.shard.read_text(encoding="utf-8")))
        with args.github_output.open("a", encoding="utf-8") as out:
            out.write(f"ready={str(ready).lower()}\n")
        if ready:
            print("Verified pristine SDK ready for early save")
        else:
            print("Pristine SDK not eligible for early save; ordinary build remains available")
    else:
        available = wait_for_cache(args.repo, args.ref, args.key, args.run, args.leader_name, args.wait_seconds)
        print("Shared pristine cache now visible" if available else "Shared cache not visible; restoring once then cold fallback")


if __name__ == "__main__":
    main()
