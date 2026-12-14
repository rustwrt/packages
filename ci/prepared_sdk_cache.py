#!/usr/bin/env python3
"""Cache clean, extracted OpenWrt SDKs by the verified SDK archive SHA256.

The snapshot is stored *before* feeds, Kconfig or compilation changes. Copies
are never hardlinked: building the APK entry cannot mutate the IPK entry SDK.
The tree digest detects corruption of GitHub-restored cache contents.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
from pathlib import Path

from common import save_json

SHA256 = re.compile(r"^[a-f0-9]{64}$")
SAFE_FOLDER = re.compile(r"^[a-zA-Z0-9_.+-]+$")


def sdk_tree_sha256(folder: Path) -> str:
    digest = hashlib.sha256()
    for parent, dirs, files in os.walk(folder, followlinks=False):
        # A copied cache can have a different filesystem enumeration order.
        # Sort traversal as well as entries so its hash is reproducible.
        dirs.sort()
        files.sort()
        base = Path(parent)
        for name in sorted(dirs + files):
            item = base / name
            relative = item.relative_to(folder).as_posix().encode()
            if item.is_symlink():
                digest.update(b"L" + relative + b"\0" + os.readlink(item).encode() + b"\0")
            elif item.is_dir():
                digest.update(b"D" + relative + b"\0")
            elif item.is_file():
                digest.update(b"F" + relative + b"\0")
                with item.open("rb") as handle:
                    for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                        digest.update(chunk)
                digest.update(b"\0")
            else:
                raise RuntimeError(f"unsupported SDK tree item: {relative!r}")
    return digest.hexdigest()


def cache_root() -> Path | None:
    name = os.environ.get("RUSTWRT_EXTRACTED_SDK_CACHE_DIR")
    return Path(name) if name else None


def restore_extracted_sdk(expected_sha256: str, destination: Path) -> Path | None:
    root = cache_root()
    if root is None:
        return None
    if not SHA256.fullmatch(expected_sha256):
        raise ValueError("invalid SDK cache SHA256")
    snapshot = root / expected_sha256
    metadata = snapshot / "manifest.json"
    content = snapshot / "sdk"
    if not metadata.is_file() or not content.is_dir():
        return None
    try:
        manifest = json.loads(metadata.read_text(encoding="utf-8"))
        folder = manifest["folder"]
        if (
            manifest.get("schema") != 1
            or manifest.get("sdk_sha256") != expected_sha256
            or not isinstance(folder, str)
            or not SAFE_FOLDER.fullmatch(folder)
            or folder in {".", ".."}
        ):
            raise ValueError("SDK snapshot identity mismatch")
        if sdk_tree_sha256(content) != manifest["tree_sha256"]:
            raise ValueError("SDK snapshot tree checksum mismatch")
        destination.mkdir(parents=True, exist_ok=True)
        target = destination / folder
        if target.exists():
            raise FileExistsError(target)
        shutil.copytree(content, target, symlinks=True)
        print(f"Reused clean SDK 25.x snapshot {expected_sha256[:16]}", flush=True)
        return target
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
        print(f"::warning::discarding unverified extracted SDK: {error}", flush=True)
        shutil.rmtree(snapshot, ignore_errors=True)
        return None


def store_extracted_sdk(expected_sha256: str, extracted_sdk: Path) -> None:
    root = cache_root()
    if root is None:
        return
    if not SHA256.fullmatch(expected_sha256):
        raise ValueError("invalid SDK archive SHA256")
    folder = extracted_sdk.name
    if not SAFE_FOLDER.fullmatch(folder) or folder in {".", ".."}:
        raise ValueError("unsafe SDK root folder")
    snapshot = root / expected_sha256
    if (snapshot / "manifest.json").is_file():
        return
    root.mkdir(parents=True, exist_ok=True)
    temporary = Path(tempfile.mkdtemp(prefix="sdk-snapshot-", dir=root))
    try:
        shutil.copytree(extracted_sdk, temporary / "sdk", symlinks=True)
        digest = sdk_tree_sha256(temporary / "sdk")
        save_json(temporary / "manifest.json", {
            "schema": 1,
            "sdk_sha256": expected_sha256,
            "folder": folder,
            "tree_sha256": digest,
        })
        if snapshot.exists():
            shutil.rmtree(snapshot)
        os.replace(temporary, snapshot)
        print(f"Cached clean SDK 25.x snapshot {expected_sha256[:16]}", flush=True)
    finally:
        if temporary.exists():
            shutil.rmtree(temporary, ignore_errors=True)
