#!/usr/bin/env python3
"""Resolve incremental package builds from source and SDK fingerprints."""

from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path

from common import canonical_json, load_json, safe_id, save_json, sha256_bytes, tree_hash

FINGERPRINT_SCHEMA = 4


# Changes to tests, planning, cache eviction and release formatting do not
# change compiled package bytes. The inputs below can affect ABI/package
# production and therefore MUST invalidate any previously verified build.
BUILD_PIPELINE_INPUTS = (
    "ci/build_sdk.py",
    "ci/build_shard.py",
    "ci/build_cache.py",
    "ci/sdk_cache.py",
    "ci/prepared_sdk_cache.py",
    "ci/discover_architectures.py",
    "ci/discover_packages.py",
    "ci/package_formats.py",
    "ci/common.py",
    "ci/targets.json",
    "ci/verify_packages.py",
    "ci/rust-targets/armeb-unknown-linux-musleabi.json",
    "ci/rust-targets/mips64el-openwrt-linux-musl.json",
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


def shard_entries(entries: list[dict[str, object]], requested: int | None = None) -> list[dict[str, object]]:
    """Run independent SDK/format entries in parallel by default.

    A pristine SDK archive is shared by digest across formats, but each
    build gets its own runner and staging directory. Only pack matching
    SDK entries together when the Actions 256-job limit requires it.
    Keep legacy paired cache IDs so existing verified caches remain usable.
    """
    from collections import defaultdict
    grouped: dict[tuple[str, str], list[dict[str, object]]] = defaultdict(list)
    for entry in entries:
        grouped[(str(entry["sdk_sha256"]), str(entry["sdk_url"]))].append(entry)
    matrix = []
    pack = len(entries) > 256
    for key in sorted(grouped):
        sdk_entries = sorted(grouped[key], key=lambda item: str(item["id"]))
        # Preserve former pair identities for migration of warm caches.
        for offset in range(0, len(sdk_entries), 2):
            pair = sdk_entries[offset:offset+2]
            legacy_id = "sdk-" + safe_id("-".join(str(item["id"]) for item in pair))
            jobs = [pair] if pack else [[item] for item in pair]
            for job in jobs:
                identity = "-".join(str(item["id"]) for item in job)
                matrix.append({
                    "id": "sdk-" + safe_id(identity),
                    "entry_count": len(job),
                    "tracks": "+".join(sorted({str(item["track"]) for item in job})),
                    "sdk_sha256": key[0],
                    "legacy_cache_id": legacy_id,
                    "entries": job,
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

    tracks = [track for track in architecture_data["tracks"] if track["sdks"]]
    # Multiple SDK groups can share a firmware/manager (e.g. official and
    # custom MIPS). Keep the existing canonical last representative only.
    universal_owners = {}
    universal_abis: dict[str, set[tuple[str, str]]] = {}
    for index, track in enumerate(tracks):
        family = state_key(track, "all", "universal", "")
        universal_owners[family] = index
        abi = str(track.get("abi_family", track["series"]))
        universal_abis.setdefault(family, set()).update(
            (str(item["sdk_sha256"]), abi) for item in track["sdks"]
        )
    for index, track in enumerate(tracks):
        sdks = track["sdks"]
        representative = sorted(sdks, key=lambda item: str(item["architecture"]))[0]
        for package in packages:
            if (package["kind"] == "universal" and
                    universal_owners[state_key(track, "all", "universal", "")] != index):
                continue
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
                reusable_old = old and (old.get("assets") or old.get("status") == "unsupported")
                valid_old = reusable_old and old.get("fingerprint") == fingerprint
                if valid_old and not full:
                    reused[key] = old
                    continue
                if not full and package["name"] not in affected:
                    # Only the explicit affected-package closure may enter the build matrix.
                    # Preserve a prior verified entry even when an older fingerprint schema
                    # differs; a build-input/config change is classified globally upstream.
                    if not reusable_old or not old.get("fingerprint"):
                        continue
                    metadata = expected[key]
                    same_identity = all(
                        old.get(field) == value for field, value in metadata.items()
                        if field not in ("fingerprint", "sdk_sha256", "abi_family")
                    )
                    old_abi = (old.get("sdk_sha256"), old.get("abi_family"))
                    same_sdk = old_abi == (metadata["sdk_sha256"], metadata["abi_family"])
                    known_universal_sdk = (
                        architecture == "all" and old_abi in
                        universal_abis[state_key(track, "all", "universal", "")]
                    )
                    if same_identity and (same_sdk or known_universal_sdk):
                        reused[key] = old
                        # The published bytes keep their existing identity.
                        # Dependency readiness must not expect an unbuilt digest.
                        metadata["fingerprint"] = old["fingerprint"]
                        metadata["sdk_sha256"] = old["sdk_sha256"]
                        metadata["abi_family"] = old["abi_family"]
                    continue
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
    matrix = shard_entries(build_entries)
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
