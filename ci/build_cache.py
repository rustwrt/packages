#!/usr/bin/env python3
"""Content-addressed cache of completed SDK package builds.

A cache hit is allowed only if the SDK SHA256, ABI, package format and all
package fingerprints match the exact planned entry. All package bytes are
rehashed before use; the regular verify workflow still inspects every asset.
No compiler staging files from another SDK are ever restored.
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any

from common import canonical_json, load_json, save_json, sha256_file
from sdk_kmod_policy import GUARDED, validate_result_policy

SHA256 = re.compile(r"^[0-9a-f]{64}$")
SCHEMA = 1


def identity(entry: dict[str, Any]) -> dict[str, Any]:
    return {
        "schema": SCHEMA,
        "sdk_sha256": entry["sdk_sha256"],
        "sdk_url": entry["sdk_url"],
        "sdk_id": entry["sdk_id"],
        "architecture": entry["architecture"],
        "track": entry["track"],
        "firmware": entry["firmware"],
        "abi_family": entry.get("abi_family"),
        "sdk_mode": entry.get("sdk_mode", "standard"),
        "format": entry["format"],
        **({"kmod_policy": entry["kmod_policy"]} if "kmod_policy" in entry else {}),
        "packages": sorted(
            ({
                "name": package["name"],
                "state_key": package["state_key"],
                "fingerprint": package["fingerprint"],
                "published_architecture": package["published_architecture"],
            } for package in entry["packages"]),
            key=lambda item: item["state_key"],
        ),
    }


def entry_cache_key(entry: dict[str, Any]) -> str:
    sha = str(entry["sdk_sha256"])
    if not SHA256.fullmatch(sha):
        raise ValueError("invalid SDK SHA256 in completed build identity")
    return hashlib.sha256(canonical_json(identity(entry))).hexdigest()


def _records_valid(entry: dict[str, Any], result: dict[str, Any], assets: Path) -> bool:
    try:
        if (result.get("schema") != 1 or not isinstance(result.get("built"), list)
                or not validate_result_policy(entry, result)):
            return False
        planned = {str(p["state_key"]): p for p in entry["packages"]}
        observed: set[str] = set()
        for kind in ("built", "unsupported"):
            for record in result.get(kind, []):
                state = str(record["state_key"])
                if state not in planned or state in observed:
                    return False
                observed.add(state)
                if (
                    record["fingerprint"] != planned[state]["fingerprint"]
                    or record["name"] != planned[state]["name"]
                    or record["published_architecture"] != planned[state]["published_architecture"]
                ):
                    return False
                if kind == "built":
                    name = record["asset"]
                    if (
                        not isinstance(name, str)
                        or Path(name).name != name
                        or name in {".", ".."}
                        or not name.endswith("." + entry["format"])
                        or not SHA256.fullmatch(str(record["sha256"]))
                    ):
                        return False
                    file = assets / name
                    if file.is_symlink() or not file.is_file():
                        return False
                    if file.stat().st_size != record["size"] or sha256_file(file) != record["sha256"]:
                        return False
        if observed != set(planned):
            return False
        metadata = result.get("entry", {})
        for name in ("sdk_sha256", "sdk_id", "track", "firmware", "format", "architecture"):
            if metadata.get(name) != entry.get(name):
                return False
        return True
    except (KeyError, TypeError, ValueError, OSError):
        return False


def _root() -> Path | None:
    value = os.environ.get("RUSTWRT_COMPILED_CACHE_DIR")
    return Path(value) if value else None


def restore_completed_build(entry: dict[str, Any], output: Path) -> dict[str, Any] | None:
    root = _root()
    if root is None:
        return None
    key = entry_cache_key(entry)
    cached = root / key
    manifest = load_json(cached / "identity.json")
    if manifest != identity(entry):
        return None
    result = load_json(cached / "result.json")
    if (not isinstance(result, dict) or not _records_valid(entry, result, cached / "packages")
            or entry.get("kmod_policy") == GUARDED and result["kmod_optimization"]["status"] == "fallback"):
        print(f"::warning::discarding damaged compiled cache {key[:16]}", flush=True)
        shutil.rmtree(cached, ignore_errors=True)
        return None
    output.mkdir(parents=True, exist_ok=True)
    packages = output / "packages"
    packages.mkdir(exist_ok=True)
    for record in result["built"]:
        shutil.copy2(cached / "packages" / record["asset"], packages / record["asset"])
    save_json(output / "result.json", result)
    print(f"Reused {len(result['built'])} verified-by-digest packages for {entry['id']}", flush=True)
    return result


def store_completed_build(entry: dict[str, Any], result: dict[str, Any], output: Path) -> None:
    root = _root()
    if root is None:
        return
    if not _records_valid(entry, result, output / "packages"):
        raise RuntimeError(f"refusing incomplete package cache for {entry['id']}")
    if entry.get("kmod_policy") == GUARDED and result["kmod_optimization"]["status"] == "fallback":
        print("Not caching guarded baseline fallback; retry proof on a later build", flush=True)
        return
    key = entry_cache_key(entry)
    snapshot = root / key
    if snapshot.exists():
        return
    root.mkdir(parents=True, exist_ok=True)
    temporary = Path(tempfile.mkdtemp(prefix="compiled-tmp-", dir=root))
    try:
        (temporary / "packages").mkdir()
        for record in result["built"]:
            shutil.copy2(output / "packages" / record["asset"], temporary / "packages" / record["asset"])
        save_json(temporary / "identity.json", identity(entry))
        save_json(temporary / "result.json", result)
        os.replace(temporary, snapshot)
        print(f"Stored completed build {entry['id']} in cache {key[:16]}", flush=True)
    finally:
        if temporary.exists():
            shutil.rmtree(temporary, ignore_errors=True)
