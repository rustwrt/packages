#!/usr/bin/env python3
"""Compose the exact package-only stable release consumed by rustwrt-site."""
from __future__ import annotations

import argparse
import copy
import re
import shutil
from pathlib import Path
from typing import Any

from common import load_json, save_json, sha256_file
from incremental_release import ready_records

PACKAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9+_.-]*$")
SAFE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.+~-]*$")


def supported(record: dict[str, Any]) -> bool:
    firmware = record.get("firmware", {})
    if isinstance(firmware, dict):
        firmware = firmware.get("version", "")
    return isinstance(firmware, str) and bool(re.match(r"^25(?:\.|$)", firmware))


def normalized_package_name(entry: dict[str, Any], digest: str = "") -> str:
    """Return the public asset name shared by IPK and APK packages."""
    package = str(entry["package"])
    version = str(entry.get("control", {}).get("Version", entry.get("version", "")))
    arch = str(entry.get("control", {}).get("Architecture", entry.get("architecture", entry.get("arch", ""))))
    fmt = str(entry["format"])
    firmware = entry.get("firmware", "")
    if isinstance(firmware, dict):
        firmware = firmware.get("version", "")
    match = re.fullmatch(r"(\d+\.\d+)(?:\.\d+)?", str(firmware))
    if (not PACKAGE_RE.fullmatch(package) or not version or not SAFE.fullmatch(version)
            or not arch or not SAFE.fullmatch(arch) or not match):
        raise ValueError(f"invalid package identity or firmware: {package} {version} {arch} {firmware}")
    if fmt not in {"ipk", "apk"}:
        raise ValueError(f"unsupported package format: {fmt}")
    return f"{package}_{version}_{arch}_openwrt-{match.group(1)}.{fmt}"


def legacy_package_name(row: dict[str, Any]) -> str:
    if row.get("package"):
        return str(row["package"])
    name = str(row["name"])
    if name.endswith(".ipk") and "_" in name:
        return name.split("_", 1)[0]
    known = (
        "luci-i18n-sponsorblocktv-vi", "luci-app-sponsorblocktv",
        "luci-i18n-warp-vi", "luci-app-warp", "rustwrt-pkgmgr-opkg",
        "rustwrt-pkgmgr-apk", "rustwrt-pkgmgr", "sponsorblocktv", "warp",
    )
    for package in known:
        if name.startswith(package + "-") or name.startswith(package + "_"):
            return package
    raise ValueError(f"unrecognized legacy package name: {name}")


def version_rank(value: str) -> tuple[int, ...]:
    return tuple(int(x) for x in re.findall(r"\d+", value or ""))


def row_scope(row: dict[str, Any]) -> tuple[str, str, str, str]:
    firmware = row.get("firmware", {})
    firmware = firmware.get("version", "") if isinstance(firmware, dict) else firmware
    return (
        legacy_package_name(row),
        str(row.get("format") or str(row["name"]).rsplit(".", 1)[-1]),
        str(row.get("arch", "")),
        str(firmware),
    )


def remove_old_or_replaced(existing: list[dict[str, Any]],
                           fresh: list[dict[str, Any]]) -> list[dict[str, Any]]:
    newest: dict[tuple[str, str, str, str], str] = {}
    for row in fresh:
        scope = row_scope(row)
        version = str(row.get("version", ""))
        if scope not in newest or version_rank(version) > version_rank(newest[scope]):
            newest[scope] = version
    kept = []
    for row in existing:
        if not supported(row):
            continue
        current = newest.get(row_scope(row))
        if current and version_rank(str(row.get("version", ""))) <= version_rank(current):
            continue
        kept.append(row)
    return kept


def manifest_entry(state: dict[str, Any], name: str) -> dict[str, Any]:
    control = state.get("control", {})
    result = {
        "name": name,
        "package": state["package"],
        "version": str(control.get("Version", state.get("version", ""))),
        "arch": str(control.get("Architecture", state.get("architecture", ""))),
        "format": state["format"],
        "manager": state["manager"],
        "track": state["track"],
        "sha256": state["sha256"],
        "size": state["size"],
        "firmware": {"version": state["firmware"], "allow_snapshots": False},
    }
    if state["format"] == "ipk":
        result["control"] = "".join(f"{key}: {value}\n" for key, value in control.items())
    return result


def produce(previous_manifest: dict[str, Any], old_assets: Path,
            assembled: dict[str, Any], new_assets: Path, plan: dict[str, Any],
            output: Path, build_id: str) -> tuple[dict[str, Any], bool]:
    output.mkdir(parents=True, exist_ok=True)
    old_rows = list(previous_manifest.get("packages", []))
    previous_state = previous_manifest.get("build_state", {"entries": {}})
    intact_rows = []
    for row in old_rows:
        source = old_assets / row["name"]
        if (not source.is_file() or source.stat().st_size != row["size"]
                or sha256_file(source) != row["sha256"]):
            # A retired asset can leave a stale manifest row behind;
            # dropping it heals the manifest instead of blocking publish.
            print(f"dropping stale manifest row: {row['name']}", flush=True)
            continue
        intact_rows.append(row)
    old_rows = intact_rows

    selected = ready_records(plan, assembled, new_assets, previous_state)
    effective_build_id = build_id if selected else str(
        previous_manifest.get("build_id", previous_state.get("build_id", build_id))
    )
    state = copy.deepcopy(previous_state)
    state.update({
        "schema": 1,
        "build_id": effective_build_id,
        "feeds": [],
        "entries": dict(previous_state.get("entries", {})),
    })

    migrated: dict[str, tuple[dict[str, Any], Path, str]] = {}
    for key, item in state["entries"].items():
        if item.get("status") != "built" or not supported(item):
            continue
        source = old_assets / item["assets"][0]
        if not source.is_file() or sha256_file(source) != str(item["sha256"]):
            print(f"dropping stale build-state entry: {item['assets'][0]}", flush=True)
            continue
        migrated[key] = (item, source, normalized_package_name(item))

    live_names = {row["name"]: row["sha256"] for row in old_rows}
    applied = 0
    for record in selected:
        key = str(record["state_key"])
        probe = {**plan["expected"][key], "control": record["control"], "assets": [record["asset"]]}
        live_name = normalized_package_name(probe)
        if live_name in live_names and live_names[live_name] != record["sha256"]:
            # Same filename/version already published with different bytes
            # (non-deterministic universal rebuild). Release assets are
            # immutable: keep the live bytes; a real change must bump
            # the package version/release.
            print(f"keeping live asset, skipping rebuild: {live_name}", flush=True)
            continue
        item = {
            **plan["expected"][key],
            "status": "built",
            "assets": [record["asset"]],
            "sha256": record["sha256"],
            "size": record["size"],
            "control": record["control"],
            "original_filename": record["original_filename"],
            "abi_key": record["abi_key"],
            "abi_assembly": record.get("abi_assembly", "split"),
        }
        if supported(item):
            applied += 1
            state["entries"][key] = item
            migrated[key] = (item, new_assets / record["asset"], normalized_package_name(item))

    names_to_hash: dict[str, str] = {}
    for item, _source, name in migrated.values():
        prior = names_to_hash.setdefault(name, str(item["sha256"]))
        if prior != str(item["sha256"]):
            raise ValueError(f"package filename collision with different bytes: {name}")

    fresh: dict[str, dict[str, Any]] = {}
    migration_changed = False
    for item, source, name in migrated.values():
        if (not source.is_file() or source.stat().st_size != item["size"]
                or sha256_file(source) != item["sha256"]):
            raise ValueError(f"source disappeared or hash mismatch: {source}")
        destination = output / name
        if destination.exists() and sha256_file(destination) != item["sha256"]:
            raise ValueError(f"package filename collision: {name}")
        if not destination.exists():
            shutil.copy2(source, destination)
        if item.get("assets") != [name]:
            migration_changed = True
        item["assets"] = [name]
        row = manifest_entry(item, name)
        if name in fresh and fresh[name]["sha256"] != row["sha256"]:
            raise ValueError(f"merged state asset collision: {name}")
        fresh[name] = row

    retained = remove_old_or_replaced(old_rows, list(fresh.values()))
    state["entries"] = {
        key: item for key, item in state["entries"].items()
        if item.get("status") != "built" or supported(item)
    }
    for row in retained:
        shutil.copy2(old_assets / row["name"], output / row["name"])

    manifest = {
        "schema": 2,
        "channel": "stable",
        "build_id": build_id if applied else str(previous_manifest.get("build_id", effective_build_id)),
        "packages": sorted(retained + list(fresh.values()), key=lambda row: row["name"]),
        "apk_indexes": [],
        "feeds": [],
        "signing_keys": {},
        "build_state": state,
    }
    package_names = [row["name"] for row in manifest["packages"]]
    if len(package_names) != len(set(package_names)):
        raise ValueError("duplicate manifest filenames")
    save_json(output / "package-feed.json", manifest)
    changed = bool(applied) or migration_changed or previous_manifest.get("schema") != 2 or "build_state" not in previous_manifest
    print(
        "SITE RELEASE", len(manifest["packages"]), "packages;",
        len(selected), "new;", len(migrated), "state entries;",
        len(retained), "retained auxiliary packages",
    )
    return manifest, changed


def main() -> None:
    parser = argparse.ArgumentParser()
    for name in ("plan", "assembly", "built-assets", "stable-assets", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--build-id", required=True)
    parser.add_argument("--github-output", type=Path)
    args = parser.parse_args()
    manifest, changed = produce(
        load_json(args.stable_assets / "package-feed.json", {"packages": []}),
        args.stable_assets,
        load_json(args.assembly),
        args.built_assets,
        load_json(args.plan),
        args.output,
        args.build_id,
    )
    if args.github_output:
        with args.github_output.open("a", encoding="utf-8") as stream:
            stream.write(f"has_update={'true' if changed else 'false'}\n")
            stream.write(f"package_count={len(manifest['packages'])}\n")


if __name__ == "__main__":
    main()
