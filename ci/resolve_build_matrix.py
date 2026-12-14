#!/usr/bin/env python3
"""Resolve incremental package builds from source and SDK fingerprints."""

from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path

from common import canonical_json, load_json, safe_id, save_json, sha256_bytes, tree_hash

FINGERPRINT_SCHEMA = 4


# Changes to tests, cache eviction and release formatting do not change
# compiled package bytes. These sources can affect ABI/package production and
# therefore MUST invalidate any previously verified build.
BUILD_PIPELINE_INPUTS = (
    "ci/build_sdk.py",
    "ci/build_shard.py",
    "ci/build_cache.py",
    "ci/sdk_cache.py",
    "ci/prepared_sdk_cache.py",
    "ci/resolve_build_matrix.py",
    "ci/discover_architectures.py",
    "ci/discover_packages.py",
    "ci/package_formats.py",
    "ci/common.py",
    "ci/targets.json",
    "ci/verify_packages.py",
)


def build_pipeline_fingerprint(root: Path) -> str:
    digest = hashlib.sha256()
    for name in BUILD_PIPELINE_INPUTS:
        path = root / name
        if not path.is_file():
            raise FileNotFoundError(path)
        digest.update(name.encode() + b"\0")
        digest.update(path.read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()


def dependency_paths(package: dict[str, object], by_name: dict[str, dict[str, object]]) -> list[str]:
    paths: set[str] = set()
    pending = [str(package["name"])]
    while pending:
        name = pending.pop()
        candidate = by_name[name]
        path = str(candidate["path"])
        if path in paths:
            continue
        paths.add(path)
        pending.extend(str(value) for value in candidate.get("local_dependencies", []))
    return sorted(paths)


def state_key(track: dict[str, object], architecture: str, sdk_id: str, package: str) -> str:
    return "|".join((str(track["id"]), str(track["release"]), str(track["manager"]), architecture, sdk_id, package))


def package_fingerprint(root: Path, package: dict[str, object], by_name: dict[str, dict[str, object]],
                        track: dict[str, object], sdk: dict[str, object], architecture: str,
                        pipeline_digest: str | None = None) -> str:
    extra = {
        "schema": FINGERPRINT_SCHEMA,
        "package": package["name"],
        "version": package["version"],
        "release": package["release"],
        "track": track["id"],
        "firmware": track["release"],
        "abi_family": track.get("abi_family", track["series"]),
        "manager": track["manager"],
        "format": track["format"],
        "sdk_mode": track.get("sdk_mode", "standard"),
        "architecture": architecture,
        "sdk_sha256": sdk["sdk_sha256"],
    }
    source = tree_hash(root, dependency_paths(package, by_name), extra)
    pipeline = pipeline_digest or build_pipeline_fingerprint(root)
    return sha256_bytes(canonical_json({"source": source, "pipeline": pipeline, "extra": extra}))


def shard_entries(entries: list[dict[str, object]], requested: int) -> list[dict[str, object]]:
    """Place APK and IPK entries for the *same* verified SDK on one runner.

    An SDK is downloaded once per shard; packages from separate tracks still
    use separate extracted SDK directories and independent build metadata.
    """
    if not entries:
        return []
    groups: dict[str, list[dict[str, object]]] = {}
    for entry in entries:
        identity = (str(entry["sdk_sha256"]), str(entry["sdk_url"]))
        groups.setdefault("|".join(identity), []).append(entry)
    count = min(max(1, requested), len(groups))
    buckets = [{"entries": [], "weight": 0} for _ in range(count)]
    ordered_groups = sorted(
        groups.values(),
        key=lambda group: (
            -sum(max(1, len(item["packages"])) for item in group),
            str(group[0]["sdk_sha256"]),
        ),
    )
    for group in ordered_groups:
        index = min(range(count), key=lambda value: (buckets[value]["weight"], value))
        buckets[index]["entries"].extend(group)
        buckets[index]["weight"] += sum(max(1, len(item["packages"])) for item in group)
    matrix = []
    for index, bucket in enumerate(buckets, start=1):
        packed = sorted(bucket["entries"], key=lambda item: (
            str(item["sdk_sha256"]), str(item["track"]), str(item["id"])
        ))
        matrix.append({
            "id": f"shard-{index:02d}-of-{count:02d}",
            "entry_count": len(packed),
            "tracks": "+".join(sorted({str(item["track"]) for item in packed})),
            "entries": packed,
        })
    return matrix


def resolve(root: Path, package_data: dict[str, object], architecture_data: dict[str, object],
            previous: dict[str, object] | None, changed: dict[str, object], full: bool) -> dict[str, object]:
    packages = package_data["packages"]
    by_name = {str(package["name"]): package for package in packages}
    previous_entries = (previous or {}).get("entries", {})
    affected = set(changed.get("packages", []))
    groups: dict[str, dict[str, object]] = {}
    expected: dict[str, dict[str, object]] = {}
    reused: dict[str, dict[str, object]] = {}
    pipeline_digest = build_pipeline_fingerprint(root)

    for track in architecture_data["tracks"]:
        sdks = track["sdks"]
        representative = sorted(sdks, key=lambda item: str(item["architecture"]))[0]
        for package in packages:
            targets = [("all", representative)] if package["kind"] == "universal" else [
                (str(sdk["architecture"]), sdk) for sdk in sdks
            ]
            for architecture, sdk in targets:
                state_sdk_id = "universal" if package["kind"] == "universal" else str(sdk.get("sdk_id", architecture))
                key = state_key(track, architecture, state_sdk_id, str(package["name"]))
                fingerprint = package_fingerprint(
                    root, package, by_name, track, sdk, architecture, pipeline_digest
                )
                expected[key] = {
                    "fingerprint": fingerprint,
                    "package": package["name"],
                    "kind": package["kind"],
                    "track": track["id"],
                    "firmware": track["release"],
                    "abi_family": track.get("abi_family", track["series"]),
                    "manager": track["manager"],
                    "format": track["format"],
                    "architecture": architecture,
                    "sdk_sha256": sdk["sdk_sha256"],
                }
                old = previous_entries.get(key)
                valid_old = old and old.get("fingerprint") == fingerprint and (
                    old.get("assets") or old.get("status") == "unsupported"
                )
                if valid_old and not full:
                    reused[key] = old
                    continue
                if not full and package["name"] not in affected and old is not None:
                    # SDK/config changes are represented by the fingerprint, so an unequal
                    # old entry must be rebuilt even when the source diff is empty.
                    pass
                group_architecture = str(sdk["architecture"])
                group_key = "|".join((str(track["id"]), group_architecture, str(sdk["sdk_sha256"])))
                group = groups.setdefault(group_key, {
                    "id": safe_id(f"{track['id']}-{track['release']}-{group_architecture}-{str(sdk['sdk_sha256'])[:10]}"),
                    "track": track["id"],
                    "vendor": track.get("vendor", "unknown"),
                    "series": track["series"],
                    "firmware": track["release"],
                    "abi_family": track.get("abi_family", track["series"]),
                    "manager": track["manager"],
                    "format": track["format"],
                    "sdk_mode": track.get("sdk_mode", "standard"),
                    "compatible_firmwares": track.get("compatible_firmwares", []),
                    "architecture": group_architecture,
                    "target": sdk.get("target", "custom"),
                    "subtarget": sdk.get("subtarget", "custom"),
                    "sdk_id": sdk.get("sdk_id", safe_id(group_architecture)),
                    "sdk_url": sdk["sdk_url"],
                    "sdk_sha256": sdk["sdk_sha256"],
                    "packages": [],
                })
                group["packages"].append({
                    "name": package["name"],
                    "state_key": key,
                    "fingerprint": fingerprint,
                    "published_architecture": architecture,
                })

    build_entries = sorted(groups.values(), key=lambda item: str(item["id"]))
    for entry in build_entries:
        entry["packages"] = sorted(entry["packages"], key=lambda item: str(item["name"]))
    matrix = shard_entries(build_entries, int(architecture_data.get("build_shards", 12)))
    if len(matrix) > 256:
        raise RuntimeError(f"build matrix has {len(matrix)} jobs; GitHub Actions limit is 256")
    return {
        "schema": 1,
        "fingerprint_schema": FINGERPRINT_SCHEMA,
        "changed": changed,
        "full_rebuild": full,
        "expected": expected,
        "reused": reused,
        "build_entry_count": len(build_entries),
        "matrix": {"include": matrix},
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--packages", type=Path, required=True)
    parser.add_argument("--architectures", type=Path, required=True)
    parser.add_argument("--changes", type=Path, required=True)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--github-output", type=Path)
    args = parser.parse_args()
    previous = load_json(args.previous) if args.previous else None
    result = resolve(
        args.root.resolve(),
        load_json(args.packages),
        load_json(args.architectures),
        previous,
        load_json(args.changes),
        args.full,
    )
    save_json(args.output, result)
    include = result["matrix"]["include"]
    print(
        f"Build shards: {len(include)}; SDK entries: {result['build_entry_count']}; "
        f"reused package targets: {len(result['reused'])}"
    )
    if args.github_output:
        with args.github_output.open("a", encoding="utf-8") as handle:
            handle.write("matrix=" + canonical_json(result["matrix"]).decode() + "\n")
            handle.write("has_builds=" + ("true" if include else "false") + "\n")


if __name__ == "__main__":
    main()
