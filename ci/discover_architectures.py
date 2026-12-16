#!/usr/bin/env python3
"""Discover release SDKs and package architectures from official metadata."""

from __future__ import annotations

import argparse
import concurrent.futures
import copy
import re
from pathlib import Path
from urllib.parse import urljoin

from common import fetch_json, fetch_text, href_directories, load_json, save_json, safe_id, version_key

SDK_NAME = re.compile(r"^(?:openwrt|immortalwrt)-sdk-.+\.Linux-x86_64\.tar\.(?:zst|xz)$")
SHA256 = re.compile(r"^[a-f0-9]{64}$")


def latest_release(base_url: str, series: str) -> str:
    page = fetch_text(base_url.rstrip("/") + "/")
    pattern = re.compile(r'href=["\'](' + re.escape(series) + r'\.\d+)/["\']')
    releases = sorted(set(pattern.findall(page)), key=version_key)
    if not releases:
        raise RuntimeError(f"no release found for series {series}")
    return releases[-1]


def checksum_for(text: str, filename: str) -> str:
    for line in text.splitlines():
        fields = line.strip().split()
        if len(fields) >= 2 and fields[-1].lstrip("*") == filename and SHA256.fullmatch(fields[0]):
            return fields[0]
    raise RuntimeError(f"missing SHA256 for {filename}")


def inspect_subtarget(release_url: str, target: str, subtarget: str) -> dict[str, object]:
    directory_url = f"{release_url}/targets/{target}/{subtarget}/"
    profiles = fetch_json(urljoin(directory_url, "profiles.json"), 16 * 1024 * 1024)
    architecture = profiles.get("arch_packages")
    if not architecture:
        for profile in profiles.get("profiles", {}).values():
            if profile.get("arch_packages"):
                architecture = profile["arch_packages"]
                break
    if not architecture:
        raise RuntimeError(f"profiles.json has no arch_packages: {target}/{subtarget}")

    sums = fetch_text(urljoin(directory_url, "sha256sums"), 8 * 1024 * 1024)
    candidates = sorted({
        fields[-1].lstrip("*")
        for line in sums.splitlines()
        if len(fields := line.strip().split()) >= 2 and SDK_NAME.fullmatch(fields[-1].lstrip("*"))
    })
    if len(candidates) != 1:
        raise RuntimeError(f"expected one SDK at {directory_url}, found {len(candidates)}")
    filename = candidates[0]
    digest = checksum_for(sums, filename)
    return {
        "sdk_id": safe_id(f"{target}-{subtarget}-{architecture}"),
        "target": target,
        "subtarget": subtarget,
        "architecture": architecture,
        "sdk_url": urljoin(directory_url, filename),
        "sdk_sha256": digest,
        "profiles_url": urljoin(directory_url, "profiles.json"),
    }


def discover_subtargets(release_url: str, target: str) -> tuple[str, list[str]]:
    target_page = fetch_text(f"{release_url}/targets/{target}/", 8 * 1024 * 1024)
    return target, href_directories(target_page)


def discover_track(base_url: str, track: dict[str, object]) -> dict[str, object]:
    release_setting = str(track.get("release", "latest"))
    release = latest_release(base_url, str(track["series"])) if release_setting == "latest" else release_setting
    release_url = f"{base_url.rstrip('/')}/{release}"
    jobs: list[tuple[str, str]] = []
    errors: list[dict[str, str]] = []
    try:
        overview = fetch_json(release_url + "/.overview.json", 32 * 1024 * 1024)
        target_paths = sorted({str(profile["target"]) for profile in overview["profiles"] if "/" in str(profile.get("target", ""))})
        jobs = [tuple(path.split("/", 1)) for path in target_paths]
    except Exception as exc:
        errors.append({"target": "*", "subtarget": "*", "error": type(exc).__name__, "detail": "overview fallback: " + str(exc)[:260]})
        targets_page = fetch_text(release_url + "/targets/", 8 * 1024 * 1024)
        target_names = href_directories(targets_page)
        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
            future_map = {pool.submit(discover_subtargets, release_url, target): target for target in target_names}
            for future in concurrent.futures.as_completed(future_map):
                target = future_map[future]
                try:
                    _, subtargets = future.result()
                    jobs.extend((target, subtarget) for subtarget in subtargets)
                except Exception as target_exc:
                    errors.append({"target": target, "subtarget": "*", "error": type(target_exc).__name__, "detail": str(target_exc)[:300]})
    if not jobs:
        raise RuntimeError(f"no SDK target directories discovered for {release}")

    variants: list[dict[str, object]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        future_map = {
            pool.submit(inspect_subtarget, release_url, target, subtarget): (target, subtarget)
            for target, subtarget in jobs
        }
        for future in concurrent.futures.as_completed(future_map):
            target, subtarget = future_map[future]
            try:
                variants.append(future.result())
            except Exception as exc:  # Preserve evidence without treating a non-SDK directory as an architecture.
                errors.append({"target": target, "subtarget": subtarget, "error": type(exc).__name__, "detail": str(exc)[:300]})

    by_architecture: dict[str, list[dict[str, object]]] = {}
    for variant in variants:
        by_architecture.setdefault(str(variant["architecture"]), []).append(variant)
    sdks: list[dict[str, object]] = []
    for architecture, choices in sorted(by_architecture.items()):
        ordered = sorted(choices, key=lambda item: (str(item["target"]), str(item["subtarget"]), str(item["sdk_url"])))
        selected = dict(ordered[0])
        selected["compatible_sdk_variants"] = [
            {key: item[key] for key in ("target", "subtarget", "sdk_url", "sdk_sha256")}
            for item in ordered
        ]
        sdks.append(selected)
    if errors:
        sample = "; ".join(
            f"{item['target']}/{item['subtarget']}: {item['detail']}" for item in errors[:5]
        )
        raise RuntimeError(f"SDK discovery was incomplete for {release}: {sample}")
    if not sdks:
        raise RuntimeError(f"no usable SDKs discovered for {release}")
    return {
        **track,
        "release": release,
        "release_url": release_url,
        "sdks": sdks,
        "discovery_errors": errors,
    }


def custom_tracks(config: dict[str, object]) -> list[dict[str, object]]:
    grouped: dict[tuple[str, str, str, str], list[dict[str, object]]] = {}
    for sdk in config.get("custom_sdks", []):
        required = ("track_id", "release", "manager", "format", "architecture", "sdk_url", "sdk_sha256")
        missing = [key for key in required if not sdk.get(key)]
        if missing:
            raise ValueError(f"custom SDK is missing: {', '.join(missing)}")
        if not SHA256.fullmatch(str(sdk["sdk_sha256"])):
            raise ValueError("custom SDK SHA256 is invalid")
        key = (str(sdk["track_id"]), str(sdk["release"]), str(sdk["manager"]), str(sdk["format"]))
        normalized = dict(sdk)
        normalized.setdefault("target", "custom")
        normalized.setdefault("subtarget", "custom")
        normalized.setdefault("sdk_id", safe_id(f"{sdk['architecture']}-{str(sdk['sdk_sha256'])[:12]}"))
        grouped.setdefault(key, []).append(normalized)
    result = []
    for (track_id, release, manager, package_format), sdks in sorted(grouped.items()):
        result.append({
            "id": track_id,
            "vendor": "custom",
            "series": ".".join(release.split(".")[:2]),
            "release": release,
            "manager": manager,
            "format": package_format,
            "sdk_mode": sdks[0].get("sdk_mode", "standard") if sdks else "standard",
            "enabled": True,
            "sdks": sorted(sdks, key=lambda item: str(item["architecture"])),
            "discovery_errors": [],
        })
    return result


def discover(config: dict[str, object]) -> dict[str, object]:
    default_base_url = str(config["discovery_base_url"])
    configured = [track for track in config["tracks"] if track.get("enabled", True)]
    ids = [str(track["id"]) for track in configured]
    if len(ids) != len(set(ids)):
        raise ValueError("duplicate track id")

    tracks = [
        discover_track(str(track.get("discovery_base_url", default_base_url)), track)
        for track in configured if not track.get("derive_from")
    ]
    by_id = {str(track["id"]): track for track in tracks}
    pending = [track for track in configured if track.get("derive_from")]
    while pending:
        progressed = False
        for track in list(pending):
            source_id = str(track["derive_from"])
            if source_id not in by_id:
                continue
            source = by_id[source_id]
            derived = {
                **copy.deepcopy(source),
                **track,
                "series": track.get("series", source["series"]),
                "release": source["release"],
                "release_url": source["release_url"],
                "sdks": copy.deepcopy(source["sdks"]),
                "discovery_errors": [],
            }
            tracks.append(derived)
            by_id[str(derived["id"])] = derived
            pending.remove(track)
            progressed = True
        if not progressed:
            unresolved = ", ".join(f"{track['id']}->{track['derive_from']}" for track in pending)
            raise ValueError(f"unresolved derived SDK tracks: {unresolved}")
    tracks.extend(custom_tracks(config))
    return {
        "schema": 1,
        "build_shards": int(config.get("build_shards", 12)),
        "max_parallel_builds": int(config.get("max_parallel_builds", 6)),
        "tracks": tracks,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", type=Path, default=Path(__file__).with_name("targets.json"))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = discover(load_json(args.config))
    save_json(args.output, result)
    print("Discovered", sum(len(track["sdks"]) for track in result["tracks"]), "package architectures")


if __name__ == "__main__":
    main()
