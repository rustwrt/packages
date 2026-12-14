#!/usr/bin/env python3
"""Extract the native apk tool from the exact APK SDK used by the build plan."""

from __future__ import annotations

import argparse
import hashlib
import os
import subprocess
import urllib.request
from pathlib import Path

from common import load_json, safe_id, save_json


def download(url: str, destination: Path, expected: str) -> None:
    digest = hashlib.sha256()
    request = urllib.request.Request(url, headers={"User-Agent": "rustwrt-packages-ci/1"})
    with urllib.request.urlopen(request, timeout=60) as response, destination.open("wb") as output:
        for chunk in iter(lambda: response.read(1024 * 1024), b""):
            digest.update(chunk)
            output.write(chunk)
    if digest.hexdigest() != expected:
        destination.unlink(missing_ok=True)
        raise RuntimeError("APK SDK SHA256 mismatch")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--architectures", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--github-output", type=Path)
    args = parser.parse_args()
    data = load_json(args.architectures)
    args.output.mkdir(parents=True, exist_ok=True)
    tools = {}
    usign_tool = None
    for track in data["tracks"]:
        if track["manager"] != "apk":
            continue
        sdk = sorted(track["sdks"], key=lambda item: str(item["architecture"]))[0]
        track_directory = args.output / safe_id(str(track["id"]))
        track_directory.mkdir()
        archive = track_directory / "sdk.tar"
        download(sdk["sdk_url"], archive, sdk["sdk_sha256"])
        subprocess.run(["tar", "--no-same-owner", "-xf", str(archive), "-C", str(track_directory)], check=True)
        candidates = list(track_directory.glob("*/staging_dir/host*/bin/apk"))
        if len(candidates) != 1:
            raise RuntimeError(f"expected one SDK apk tool for {track['id']}, found {len(candidates)}")
        tools[str(track["id"])] = str(candidates[0].resolve())
        usign_candidates = list(track_directory.glob("*/staging_dir/host*/bin/usign"))
        if len(usign_candidates) != 1:
            raise RuntimeError(f"expected one SDK usign tool for {track['id']}, found {len(usign_candidates)}")
        usign_tool = usign_tool or usign_candidates[0].resolve()
    if not tools:
        raise RuntimeError("architecture plan has no APK track")
    manifest = args.output / "apk-tools.json"
    save_json(manifest, tools)
    if args.github_output:
        with args.github_output.open("a", encoding="utf-8") as handle:
            handle.write(f"apk_tools={manifest.resolve()}\n")
            handle.write(f"usign_tool={usign_tool}\n")
    print(manifest)


if __name__ == "__main__":
    main()
