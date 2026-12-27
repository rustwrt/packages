#!/usr/bin/env python3
"""Fail-closed verification for assembled build artifacts and incremental state."""

from __future__ import annotations

import argparse
import re
from pathlib import Path
from typing import Any

from common import load_json, save_json, sha256_file
from package_formats import inspect_ipk

DEPENDENCY_NAME = re.compile(r"^([A-Za-z0-9][A-Za-z0-9+_.-]*)")


def dependency_names(value: str) -> set[str]:
    names = set()
    for compound in value.split(","):
        for alternative in compound.split("|"):
            match = DEPENDENCY_NAME.match(alternative.strip())
            if match:
                names.add(match.group(1))
    return names


def verify_record(record: dict[str, Any], assets: Path) -> dict[str, Any]:
    package = assets / record["asset"]
    if not package.is_file():
        raise ValueError(f"missing package asset: {record['asset']}")
    if package.stat().st_size != record["size"] or sha256_file(package) != record["sha256"]:
        raise ValueError(f"asset digest or size mismatch: {record['asset']}")
    if package.stat().st_size <= 128:
        raise ValueError(f"package asset is implausibly small: {record['asset']}")
    control = record.get("control", {})
    payload_files = set(record.get("payload_files", []))
    if record["format"] == "ipk":
        inspected = inspect_ipk(package)
        control = inspected["fields"]
        payload_files = set(inspected["files"])
        if control.get("Package") != record["name"]:
            raise ValueError(f"IPK package mismatch for {record['asset']}")
        architecture = control.get("Architecture")
        expected_architecture = record["published_architecture"]
        if expected_architecture == "all":
            if architecture not in {"all", "noarch"}:
                raise ValueError(f"universal IPK has architecture {architecture}")
        elif architecture != expected_architecture:
            raise ValueError(f"IPK architecture {architecture} != {expected_architecture}")
    elif record["format"] == "apk":
        if not record.get("control"):
            raise ValueError(f"APK metadata was not decoded by the SDK apk tool: {record['asset']}")
        if control.get("Package") != record["name"]:
            raise ValueError(f"APK package mismatch for {record['asset']}")
        architecture = control.get("Architecture")
        expected_architecture = record["published_architecture"]
        if expected_architecture == "all":
            if architecture not in {"all", "noarch"}:
                raise ValueError(f"universal APK has architecture {architecture}")
        elif architecture != expected_architecture:
            raise ValueError(f"APK architecture {architecture} != {expected_architecture}")
    else:
        raise ValueError(f"unsupported format: {record['format']}")

    if record["name"] == "sponsorblocktv":
        required = {
            "usr/sbin/sponsorblocktv-engine",
            "usr/sbin/sponsorblocktv-cast-bridge",
            "usr/sbin/sponsorblocktvctl",
            "usr/sbin/sponsorblocktv-core",
            "usr/share/sponsorblocktv/core-architectures.json",
            "etc/init.d/sponsorblocktv",
        }
        if record["published_architecture"] == "all":
            required.update({"usr/share/sponsorblocktv/core-release.pub",
                             "usr/share/sponsorblocktv/core-manifest-coverage.uc"})
            forbidden = {p for p in payload_files if
                         re.search(r"(?:\.so(?:\.|$)|\.(?:o|a|dll|dylib|exe|pyc|pyo)$)", p)
                         or p.startswith("usr/lib/sponsorblocktv/abi/")
                         or p == "usr/sbin/sponsorblocktv-select-native"}
            if forbidden:
                raise ValueError(f"portable SponsorBlockTV contains target-native payload: {sorted(forbidden)}")
        else:
            # Retain the verification contract for historical native artifacts.
            required.add("usr/sbin/sponsorblocktv-select-native")
            if not any(NATIVE_MODULE.fullmatch(name) for name in payload_files):
                raise ValueError(f"SponsorBlockTV {record['format'].upper()} contains no ABI-scoped native module")
        if not required <= payload_files:
            raise ValueError(f"SponsorBlockTV payload is incomplete: {sorted(required - payload_files)}")
    return {**record, "control": control, "payload_files": sorted(payload_files)}


NATIVE_MODULE = re.compile(r"usr/lib/sponsorblocktv/abi/[^/]+/sponsorblocktv_uclient\.so")


def verify(plan: dict[str, Any], assembly: dict[str, Any], assets: Path) -> dict[str, Any]:
    records = [verify_record(record, assets) for record in assembly["records"]]
    unsupported = assembly["unsupported"]
    by_state: dict[str, dict[str, Any]] = {}
    new_assets: dict[str, dict[str, Any]] = {}
    for record in records:
        state = str(record["state_key"])
        if state in by_state and by_state[state]["sha256"] != record["sha256"]:
            raise ValueError(f"multiple different assets for state {state}")
        by_state[state] = record
        asset = str(record["asset"])
        metadata = {"sha256": record["sha256"], "size": record["size"]}
        if asset in new_assets and new_assets[asset] != metadata:
            raise ValueError(f"asset name collision: {asset}")
        new_assets[asset] = metadata
    unsupported_by_state = {str(record["state_key"]): record for record in unsupported}

    entries = dict(plan.get("reused", {}))
    missing = []
    for key, expected in plan["expected"].items():
        if key in by_state:
            record = by_state[key]
            if record["fingerprint"] != expected["fingerprint"]:
                raise ValueError(f"fingerprint mismatch for {key}")
            entries[key] = {
                **expected,
                "status": "built",
                "assets": [record["asset"]],
                "sha256": record["sha256"],
                "size": record["size"],
                "original_filename": record["original_filename"],
                "abi_key": record["abi_key"],
                "abi_assembly": record.get("abi_assembly", "split"),
                **({"build_optimization": record["build_optimization"]} if "build_optimization" in record else {}),
                "control": record.get("control", {}),
            }
        elif key in unsupported_by_state:
            record = unsupported_by_state[key]
            entries[key] = {
                **expected,
                "status": "unsupported",
                "assets": [],
                "reason": record["reason"],
                "evidence": record.get("evidence", ""),
            }
        elif key not in entries:
            missing.append(key)
    if missing:
        raise ValueError("missing build results: " + ", ".join(missing[:20]))

    package_names = {str(value["package"]) for value in entries.values()}
    for key, entry in entries.items():
        if entry.get("status") != "built":
            continue
        dependencies = dependency_names(entry.get("control", {}).get("Depends", ""))
        for local_name in package_names & dependencies:
            candidates = [value for value in entries.values() if value["package"] == local_name and value["track"] == entry["track"]]
            if not any(value.get("status") == "built" for value in candidates):
                raise ValueError(f"{key} depends on unavailable local package {local_name}")

    return {
        "schema": 1,
        "entries": entries,
        "new_assets": new_assets,
        "records": records,
        "unsupported": unsupported,
        "abi_decisions": assembly.get("decisions", []),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--assembly", type=Path, required=True)
    parser.add_argument("--assets", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = verify(load_json(args.plan), load_json(args.assembly), args.assets)
    save_json(args.output, result)
    print("Verified package targets:", len(result["entries"]), "new assets:", len(result["new_assets"]))


if __name__ == "__main__":
    main()
