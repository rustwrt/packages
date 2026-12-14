#!/usr/bin/env python3
"""Generate, sign and flatten OPKG/APK feeds for the rolling stable release."""

from __future__ import annotations

import argparse
import gzip
import os
import shutil
import subprocess
from collections import defaultdict
from pathlib import Path
from typing import Any

from common import load_json, safe_id, save_json, sha256_file

CONTROL_ORDER = (
    "Package", "Version", "Depends", "Provides", "Conflicts", "Replaces",
    "Source", "SourceName", "License", "Section", "Architecture",
    "Installed-Size", "Description", "Filename", "Size", "SHA256sum",
)


def control_block(fields: dict[str, str], asset: str, size: int, digest: str) -> str:
    values = dict(fields)
    values.update({"Filename": asset, "Size": str(size), "SHA256sum": digest})
    keys = [key for key in CONTROL_ORDER if key in values]
    keys.extend(sorted(key for key in values if key not in keys))
    lines = []
    for key in keys:
        pieces = str(values[key]).splitlines() or [""]
        lines.append(f"{key}: {pieces[0]}")
        lines.extend(piece if piece.startswith((" ", "\t")) else " " + piece for piece in pieces[1:])
    return "\n".join(lines) + "\n"


def sign_usign(message: Path, key: Path, public_key: Path, output: Path, usign_tool: Path) -> None:
    subprocess.run([str(usign_tool), "-S", "-m", str(message), "-s", str(key), "-x", str(output)], check=True)
    subprocess.run([str(usign_tool), "-V", "-q", "-m", str(message), "-p", str(public_key), "-x", str(output)], check=True)


def feed_key(entry: dict[str, Any]) -> tuple[str, ...]:
    return (
        str(entry["track"]), str(entry["firmware"]), str(entry["manager"]),
        str(entry["architecture"]), str(entry.get("abi_key", "generic")),
    )


def generate_opkg(directory: Path, entries: list[dict[str, Any]], source_assets: Path,
                  usign_key: Path, usign_public_key: Path, usign_tool: Path) -> dict[str, str]:
    blocks = []
    for entry in sorted(entries, key=lambda item: (str(item["package"]), str(item.get("control", {}).get("Version", "")))):
        asset = entry["assets"][0]
        package = source_assets / asset
        if not package.is_file() or sha256_file(package) != entry["sha256"]:
            raise ValueError(f"missing or changed feed asset: {asset}")
        blocks.append(control_block(entry["control"], asset, package.stat().st_size, entry["sha256"]))
    packages = directory / "Packages"
    packages.write_text("\n".join(blocks), encoding="utf-8")
    with packages.open("rb") as source, (directory / "Packages.gz").open("wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, compresslevel=9, mtime=0) as compressed:
            shutil.copyfileobj(source, compressed)
    sign_usign(packages, usign_key, usign_public_key, directory / "Packages.sig", usign_tool)
    return {"index": "Packages", "compressed_index": "Packages.gz", "signature": "Packages.sig"}


def generate_apk(directory: Path, entries: list[dict[str, Any]], source_assets: Path,
                 apk_tool: Path, apk_key: Path, apk_public_key: Path) -> dict[str, str]:
    package_files = []
    prefixes = set()
    for entry in entries:
        asset = entry["assets"][0]
        source = source_assets / asset
        if not source.is_file() or sha256_file(source) != entry["sha256"]:
            raise ValueError(f"missing or changed feed asset: {asset}")
        expected_prefix = "--".join((
            safe_id(str(entry["track"])),
            safe_id(str(entry["firmware"])),
            safe_id(str(entry["architecture"])),
        )) + "--"
        if not asset.startswith(expected_prefix):
            raise ValueError(f"APK asset does not match repository naming policy: {asset}")
        prefixes.add(expected_prefix)
        destination = directory / asset
        if destination.exists() and sha256_file(destination) != entry["sha256"]:
            raise ValueError(f"APK repository filename collision: {asset}")
        if not destination.exists():
            os.link(source, destination)
        package_files.append(destination.name)
    if len(prefixes) != 1:
        raise ValueError("one APK index cannot use multiple package filename prefixes")
    package_prefix = prefixes.pop()
    command = [
        str(apk_tool), "mkndx", "--root", str(directory), "--keys-dir", str(directory),
        "--allow-untrusted", "--sign", str(apk_key), "--output", "packages.adb",
        "--pkgname-spec", package_prefix + "${name}-${version}.apk",
        *sorted(package_files),
    ]
    subprocess.run(command, cwd=directory, check=True)
    public_key = directory / apk_public_key.name
    shutil.copy2(apk_public_key, public_key)
    verification_root = directory / "verify-root"
    verification_root.mkdir()
    package_architectures = sorted({
        str(entry.get("control", {}).get("Architecture", entry["architecture"]))
        for entry in entries
    })
    native_architectures = [value for value in package_architectures if value not in {"all", "noarch"}]
    primary_architecture = native_architectures[0] if native_architectures else "noarch"
    subprocess.run([
        str(apk_tool), "--root", str(verification_root), "--arch", primary_architecture,
        "--repositories-file", "/dev/null", "add", "--initdb", "--usermode", "--no-scripts",
    ], cwd=directory, check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    apk_common = [
        str(apk_tool), "--root", str(verification_root), "--keys-dir", str(directory),
        "--repositories-file", "/dev/null", "--repository", f"file://{directory / 'packages.adb'}",
    ]
    listed = subprocess.run(apk_common + ["list"], cwd=directory, check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if not listed.stdout.strip():
        raise RuntimeError("signed APK index loaded but exposed no packages")
    fetch_directory = directory / "fetch-check"
    fetch_directory.mkdir()
    for entry in entries:
        for old_download in fetch_directory.iterdir():
            old_download.unlink()
        subprocess.run(apk_common + [
            "fetch", "--from", "repositories", "--output", str(fetch_directory),
            str(entry["package"]),
        ], cwd=directory, check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        fetched = [path for path in fetch_directory.iterdir() if path.is_file()]
        if len(fetched) != 1 or sha256_file(fetched[0]) != entry["sha256"]:
            raise RuntimeError(f"APK repository fetch verification failed: {entry['assets'][0]}")
    dump = subprocess.run(
        [str(apk_tool), "adbdump", "--format", "json", "packages.adb"],
        cwd=directory,
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    (directory / "index.json").write_bytes(dump.stdout)
    return {"index": "packages.adb", "json_index": "index.json"}


def flatten_feed(directory: Path, flat: Path, feed_id: str, build_id: str,
                 generated: dict[str, str]) -> dict[str, str]:
    result = {}
    for role, filename in generated.items():
        source = directory / filename
        suffix = filename.replace("/", "-")
        asset = f"feed--{feed_id}--{safe_id(build_id)}--{suffix}"
        shutil.copy2(source, flat / asset)
        result[role] = asset
    return result


def generate(publication: dict[str, Any], source_assets: Path, output: Path, build_id: str,
             usign_key: Path, usign_public_key: Path, apk_key: Path,
             apk_tools: dict[str, str], usign_tool: Path) -> dict[str, Any]:
    flat = output / "assets"
    feeds_root = output / "feeds"
    flat.mkdir(parents=True, exist_ok=True)
    feeds_root.mkdir(parents=True, exist_ok=True)
    opkg_public_asset = f"key--opkg--{sha256_file(usign_public_key)[:16]}.pub"
    shutil.copy2(usign_public_key, flat / opkg_public_asset)
    apk_public_temporary = output / "apk-public.pem"
    with apk_public_temporary.open("wb") as public_output:
        subprocess.run(["openssl", "ec", "-in", str(apk_key), "-pubout"], check=True, stdout=public_output)
    apk_public_asset = f"key--apk--{sha256_file(apk_public_temporary)[:16]}.pem"
    shutil.copy2(apk_public_temporary, flat / apk_public_asset)
    entries = [entry for entry in publication["entries"].values() if entry.get("status") == "built"]
    groups: dict[tuple[str, ...], list[dict[str, Any]]] = defaultdict(list)
    for entry in entries:
        groups[feed_key(entry)].append(entry)
        for asset in entry["assets"]:
            source = source_assets / asset
            if not source.is_file():
                raise ValueError(f"referenced release asset is unavailable: {asset}")
            destination = flat / asset
            if not destination.exists():
                shutil.copy2(source, destination)

    feeds = []
    for key, feed_entries in sorted(groups.items()):
        track, firmware, manager, architecture, abi_key = key
        feed_id = safe_id("--".join(key))
        directory = feeds_root / feed_id
        directory.mkdir()
        if manager == "opkg":
            generated = generate_opkg(
                directory, feed_entries, source_assets, usign_key, usign_public_key, usign_tool
            )
            signing_key = opkg_public_asset
        elif manager == "apk":
            if track not in apk_tools:
                raise ValueError(f"no exact SDK apk tool prepared for track {track}")
            generated = generate_apk(
                directory, feed_entries, source_assets, Path(apk_tools[track]), apk_key, flat / apk_public_asset
            )
            signing_key = apk_public_asset
        else:
            raise ValueError(f"unsupported package manager: {manager}")
        indexes = flatten_feed(directory, flat, feed_id, build_id, generated)
        feeds.append({
            "id": feed_id,
            "track": track,
            "firmware": firmware,
            "manager": manager,
            "architecture": architecture,
            "abi": abi_key,
            "signing_key": signing_key,
            "indexes": indexes,
            "packages": [
                {
                    "name": entry["package"],
                    "asset": entry["assets"][0],
                    "filename": entry.get("original_filename", entry["assets"][0]),
                    "sha256": entry["sha256"],
                    "size": entry["size"],
                }
                for entry in sorted(feed_entries, key=lambda item: str(item["package"]))
            ],
        })

    state = {
        "schema": 1,
        "build_id": build_id,
        "entries": publication["entries"],
        "feeds": feeds,
        "unsupported": publication.get("unsupported", []),
        "abi_decisions": publication.get("abi_decisions", []),
    }
    save_json(output / "build-state.json", state)
    compatibility_packages = []
    seen_compatibility: set[tuple[str, str, str, str]] = set()
    for entry in sorted(entries, key=lambda item: (
        str(item["track"]), str(item["architecture"]), str(item["package"]), str(item["assets"][0])
    )):
        asset = str(entry["assets"][0])
        identity = (asset, str(entry["firmware"]), str(entry["architecture"]), str(entry["manager"]))
        if identity in seen_compatibility:
            continue
        seen_compatibility.add(identity)
        item = {
            "name": asset,
            "package": entry["package"],
            "version": entry.get("control", {}).get("Version", ""),
            "size": entry["size"],
            "sha256": entry["sha256"],
            "arch": entry.get("control", {}).get("Architecture", entry["architecture"]),
            "firmware": {"version": entry["firmware"], "allow_snapshots": False},
            "manager": entry["manager"],
            "format": entry["format"],
            "track": entry["track"],
        }
        if entry["format"] == "ipk" and entry.get("control"):
            item["control"] = "".join(
                f"{key}: {value}\n" for key, value in entry["control"].items()
            )
        compatibility_packages.append(item)

    manifest = {
        "schema": 1,
        "channel": "stable",
        "build_id": build_id,
        # Keep the package list consumed by the existing RustWRT package
        # manager while adding native feed discovery for the new pipeline.
        "packages": compatibility_packages,
        "signing_keys": {"opkg": opkg_public_asset, "apk": apk_public_asset},
        "feeds": feeds,
    }
    save_json(output / "package-feed.json", manifest)

    for filename in ("build-state.json", "package-feed.json"):
        shutil.copy2(output / filename, flat / filename)
    sign_usign(
        flat / "package-feed.json", usign_key, usign_public_key,
        flat / "package-feed.json.sig", usign_tool,
    )

    checksum_targets = sorted(path for path in flat.iterdir() if path.name not in {"SHA256SUMS", "SHA256SUMS.sig"})
    sums = "".join(f"{sha256_file(path)}  {path.name}\n" for path in checksum_targets)
    (flat / "SHA256SUMS").write_text(sums, encoding="utf-8")
    sign_usign(flat / "SHA256SUMS", usign_key, usign_public_key, flat / "SHA256SUMS.sig", usign_tool)
    return state


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--publication", type=Path, required=True)
    parser.add_argument("--source-assets", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--build-id", required=True)
    parser.add_argument("--usign-key", type=Path, required=True)
    parser.add_argument("--usign-public-key", type=Path, required=True)
    parser.add_argument("--apk-key", type=Path, required=True)
    parser.add_argument("--apk-tools", type=Path, required=True)
    parser.add_argument("--usign-tool", type=Path, required=True)
    args = parser.parse_args()
    state = generate(
        load_json(args.publication), args.source_assets, args.output, args.build_id,
        args.usign_key, args.usign_public_key, args.apk_key,
        load_json(args.apk_tools), args.usign_tool,
    )
    print("Generated feeds:", len(state["feeds"]))


if __name__ == "__main__":
    main()
