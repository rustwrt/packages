#!/usr/bin/env python3
"""Verified SDK archives and pinned OpenWrt feeds shared between SDK entries.

Persistent caches are optional. The caller supplies cache locations through
RUSTWRT_SDK_CACHE_DIR and RUSTWRT_FEED_CACHE_DIR. Cache keys are based on
actual SDK SHA256 values and feed configuration bytes, not mutable branch names.
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Callable

from common import sha256_file


def cached_sdk_download(url: str, destination: Path, expected: str,
                        fetch: Callable[[str, Path, str], None]) -> None:
    """Always verify downloaded OR cached bytes against the official SHA256."""
    cache_location = os.environ.get("RUSTWRT_SDK_CACHE_DIR")
    if not cache_location:
        fetch(url, destination, expected)
        return
    if not re.fullmatch(r"[a-f0-9]{64}", expected):
        raise ValueError("invalid SDK SHA256 for cache key")

    cache_root = Path(cache_location)
    archive = cache_root / (expected + ".tar")
    if archive.is_file():
        actual = sha256_file(archive)
        if actual == expected:
            destination.unlink(missing_ok=True)
            try:
                os.link(archive, destination)
            except OSError:
                shutil.copy2(archive, destination)
            print(f"Verified cached SDK SHA256 {expected[:16]}", flush=True)
            return
        print(f"::warning::discarding invalid cached SDK {expected[:16]}", flush=True)
        archive.unlink()

    fetch(url, destination, expected)
    # Never cache a file that does not match the expected official checksum.
    if sha256_file(destination) != expected:
        destination.unlink(missing_ok=True)
        raise RuntimeError("download callback returned an SDK with invalid SHA256")
    cache_root.mkdir(parents=True, exist_ok=True)
    temporary = cache_root / (expected + f".tmp-{os.getpid()}")
    try:
        shutil.copy2(destination, temporary)
        os.replace(temporary, archive)
    finally:
        temporary.unlink(missing_ok=True)


def update_feeds(sdk: Path, run: Callable[[list[str], Path], None]) -> None:
    """Reuse a feed checkout only when its complete feeds.conf is identical.

    Local src-link feeds are refreshed on a hit to track the current source.
    The snapshot is written atomically so interrupted builds cannot cache a
    partially updated git checkout.
    """
    cache_location = os.environ.get("RUSTWRT_FEED_CACHE_DIR")
    if not cache_location:
        run(["./scripts/feeds", "update", "-a"], sdk)
        return

    config_sha = hashlib.sha256((sdk / "feeds.conf.default").read_bytes()).hexdigest()
    cache_root = Path(cache_location)
    snapshot = cache_root / config_sha
    marker = snapshot / ".verified-feeds"
    if marker.is_file() and (snapshot / "feeds").is_dir() and marker.read_text(encoding="utf-8") == config_sha:
        shutil.copytree(snapshot / "feeds", sdk / "feeds", symlinks=True, dirs_exist_ok=True)
        print(f"Reusing feed checkout {config_sha[:16]}", flush=True)
        # Refresh this repository's linked feed index, which may have changed.
        run(["./scripts/feeds", "update", "rustwrt"], sdk)
        return

    run(["./scripts/feeds", "update", "-a"], sdk)
    if not (sdk / "feeds").is_dir():
        raise RuntimeError("feeds update completed without producing a feeds directory")
    cache_root.mkdir(parents=True, exist_ok=True)
    temporary = Path(tempfile.mkdtemp(prefix="feeds-tmp-", dir=cache_root))
    try:
        shutil.copytree(sdk / "feeds", temporary / "feeds", symlinks=True)
        (temporary / ".verified-feeds").write_text(config_sha, encoding="utf-8")
        if snapshot.exists():
            shutil.rmtree(snapshot)
        os.replace(temporary, snapshot)
    finally:
        if temporary.exists():
            shutil.rmtree(temporary)
    print(f"Stored verified feed snapshot {config_sha[:16]}", flush=True)
