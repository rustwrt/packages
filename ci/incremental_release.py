#!/usr/bin/env python3
"""Incremental signed stable publication; never replace unverified release entries."""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path
from typing import Any

from common import load_json, save_json, sha256_file
from generate_feed import feed_key, generate, sign_usign
from verify_packages import dependency_names, verify_record

FIXED = {"package-feed.json", "package-feed.json.sig", "build-state.json",
         "SHA256SUMS", "SHA256SUMS.sig"}


def validate_previous(previous_manifest: dict[str, Any],
                      previous_state: dict[str, Any], old_assets: Path) -> None:
    """Never carry a known asset with an incorrect published digest forward."""
    for row in previous_manifest.get("packages", []):
        name = row["name"]
        source = old_assets / name
        if not source.is_file() or sha256_file(source) != row["sha256"]:
            raise ValueError(f"legacy stable asset absent or altered: {name}")
    for row in previous_manifest.get("apk_indexes", []):
        name = row["name"]
        if not (old_assets / name).is_file() or sha256_file(old_assets / name) != row["sha256"]:
            raise ValueError(f"legacy signed APK index absent or altered: {name}")
    for entry in previous_state.get("entries", {}).values():
        if entry.get("status") != "built":
            continue
        for name in entry.get("assets", []):
            path = old_assets / name
            if not path.is_file() or sha256_file(path) != entry["sha256"]:
                raise ValueError(f"prior verified asset absent or altered: {name}")


def ready_records(plan: dict[str, Any], assembly: dict[str, Any],
                  assets: Path, prior_state: dict[str, Any]) -> list[dict[str, Any]]:
    """Verify each compiled artifact and release only with complete local dependencies."""
    expected = plan["expected"]
    records: dict[str, dict[str, Any]] = {}
    for item in assembly["records"]:
        key = str(item["state_key"])
        if key not in expected or item["fingerprint"] != expected[key]["fingerprint"]:
            raise ValueError(f"unplanned SDK result or fingerprint mismatch: {key}")
        verified = verify_record(item, assets)
        if key in records and records[key]["sha256"] != verified["sha256"]:
            raise ValueError(f"conflicting artifacts for state: {key}")
        records[key] = verified
    published = {
        key for key, entry in prior_state.get("entries", {}).items()
        if entry.get("status") == "built" and key in expected
        and entry.get("fingerprint") == expected[key]["fingerprint"]
    }
    for key in published & records.keys():
        if records[key]["sha256"] != prior_state["entries"][key]["sha256"]:
            raise ValueError(f"same-fingerprint reproducible build digest mismatch: {key}")
    names = {str(value["package"]) for value in expected.values()}
    ready: set[str] = set(published)
    # Iterate to admit local dependencies that become available in this batch.
    for _ in range(len(records) + 1):
        progress = False
        for key, record in records.items():
            if key in ready:
                continue
            missing = False
            own = expected[key]
            for name in dependency_names(record.get("control", {}).get("Depends", "")) & names:
                candidates = [
                    candidate for candidate, value in expected.items()
                    if value["package"] == name and value["track"] == own["track"]
                    and (value["architecture"] in ("all", own["architecture"])
                         or own["architecture"] == "all")
                ]
                if not candidates or not all(candidate in ready for candidate in candidates):
                    missing = True
                    break
            if not missing:
                ready.add(key)
                progress = True
        if not progress:
            break
    # Do not publish an entry that has no validated new package bytes.
    result = [records[key] for key in sorted(records) if key in ready and key not in published]
    for record in result:
        print("READY", record["state_key"], record["asset"])
    print("Eligible", len(result), "pending", len(records) - len(result))
    return result


def state_entry(expected: dict[str, Any], record: dict[str, Any]) -> dict[str, Any]:
    return {
        **expected, "status": "built", "assets": [record["asset"]],
        "sha256": record["sha256"], "size": record["size"],
        "original_filename": record["original_filename"],
        "abi_key": record["abi_key"],
        "abi_assembly": record.get("abi_assembly", "split"),
        "control": record.get("control", {}),
    }


def entry_identity(entry: dict[str, Any]) -> tuple[str, str, str, str, str]:
    return (str(entry.get("package", "")), str(entry.get("track", "")),
            str(entry.get("manager", "")), str(entry.get("firmware", {}).get("version", "")),
            str(entry.get("arch", "")))


def protected_assets(manifest: dict[str, Any], state: dict[str, Any]) -> set[str]:
    names = set(FIXED)
    names.update(str(item["name"]) for item in manifest.get("packages", []))
    for index in manifest.get("apk_indexes", []):
        names.add(index["name"])
        names.update(index.get("packages", []))
    for group in manifest.get("feeds", []):
        names.update(group.get("indexes", {}).values())
        names.update(row["asset"] for row in group.get("packages", []))
        if group.get("signing_key"):
            names.add(group["signing_key"])
    names.update(manifest.get("signing_keys", {}).values())
    for item in state.get("entries", {}).values():
        names.update(item.get("assets", []))
    return names


def prepare(plan: dict[str, Any], assembly: dict[str, Any], built_assets: Path,
            stable_assets: Path, output: Path, build_id: str,
            usign_key: Path, usign_public: Path, apk_key: Path,
            apk_tools: dict[str, str], usign_tool: Path) -> bool:
    previous_manifest = load_json(stable_assets / "package-feed.json") if (stable_assets / "package-feed.json").exists() else {}
    previous_state = load_json(stable_assets / "build-state.json") if (stable_assets / "build-state.json").exists() else {"entries": {}}
    validate_previous(previous_manifest, previous_state, stable_assets)
    selected = ready_records(plan, assembly, built_assets, previous_state)
    if not selected:
        print("No new dependency-complete, verified packages; keeping stable unchanged.")
        return False
    previous_entries = previous_state.get("entries", {})
    selected_entries = {str(row["state_key"]): state_entry(plan["expected"][str(row["state_key"])], row)
                        for row in selected}
    affected = {feed_key(item) for item in selected_entries.values()}
    updated = dict(previous_entries)
    updated.update(selected_entries)
    subset = {
        key: entry for key, entry in updated.items()
        if entry.get("status") == "built" and feed_key(entry) in affected
    }
    # All packages used by an affected native feed are re-indexed together.
    source_assets = output / "sources"
    source_assets.mkdir(parents=True, exist_ok=True)
    for source in stable_assets.iterdir():
        if source.is_file():
            shutil.copy2(source, source_assets / source.name)
    for source in built_assets.iterdir():
        if not source.is_file() or source.name == "assembly.json":
            continue
        destination = source_assets / source.name
        if destination.exists() and sha256_file(destination) != sha256_file(source):
            raise ValueError(f"immutable filename collision: {source.name}")
        shutil.copy2(source, destination)
    # Do not permit a reused state to reference bytes not present in stable.
    for entry in subset.values():
        for name in entry.get("assets", []):
            if not (source_assets / name).is_file():
                raise ValueError(f"missing asset for native feed: {name}")
    generated = output / "generated"
    generate({"entries": subset, "unsupported": [], "abi_decisions": assembly.get("decisions", [])},
             source_assets, generated, build_id, usign_key, usign_public, apk_key,
             apk_tools, usign_tool)
    next_manifest = load_json(generated / "package-feed.json")
    next_state = load_json(generated / "build-state.json")
    merged_state = dict(previous_state)
    merged_state.update({"schema": 1, "build_id": build_id, "entries": updated})
    merged_state["feeds"] = list(previous_state.get("feeds", []))
    old_feed_ids = {row["id"] for row in next_state["feeds"]}
    merged_state["feeds"] = [row for row in merged_state["feeds"] if row["id"] not in old_feed_ids] + next_state["feeds"]
    merged_manifest = dict(previous_manifest)
    prior_rows = list(previous_manifest.get("packages", []))
    replacing = {entry_identity(row) for row in next_manifest["packages"]}
    # Only replace rows with explicit track/manager identity; legacy entries
    # with ambiguous targets remain published until a complete migration.
    merged_manifest["packages"] = [
        row for row in prior_rows
        if not (row.get("package") and row.get("track") and row.get("manager")
                and entry_identity(row) in replacing)
    ] + next_manifest["packages"]
    merged_manifest["schema"] = 1
    merged_manifest["channel"] = "stable"
    merged_manifest["build_id"] = build_id
    merged_manifest["signing_keys"] = {
        **previous_manifest.get("signing_keys", {}),
        **next_manifest.get("signing_keys", {}),
    }
    merged_manifest["feeds"] = [
        feed for feed in previous_manifest.get("feeds", [])
        if feed["id"] not in old_feed_ids
    ] + next_manifest["feeds"]
    # Preserve legacy apk_indexes (and their packages) until an index containing
    # replacement packages has been independently verified.
    merged_manifest["apk_indexes"] = previous_manifest.get("apk_indexes", [])
    final = generated / "assets"
    for source in stable_assets.iterdir():
        if not source.is_file() or source.name in FIXED:
            continue
        destination = final / source.name
        if destination.exists() and sha256_file(destination) != sha256_file(source):
            raise ValueError(f"release asset collision: {source.name}")
        if not destination.exists():
            shutil.copy2(source, destination)
    # Old generated feed/index assets are retired only when no metadata
    # (including legacy indices) still references their bytes.
    protected = protected_assets(merged_manifest, merged_state)
    obsolete = []
    for feed in previous_manifest.get("feeds", []):
        if feed["id"] in old_feed_ids:
            obsolete.extend(feed.get("indexes", {}).values())
    for row in prior_rows:
        if row.get("package") and row.get("track") and row.get("manager") and entry_identity(row) in replacing:
            obsolete.append(row["name"])
    obsolete = sorted(set(obsolete) - protected)
    for name in obsolete:
        (final / name).unlink(missing_ok=True)
    save_json(final / "package-feed.json", merged_manifest)
    save_json(final / "build-state.json", merged_state)
    sign_usign(final / "package-feed.json", usign_key, usign_public,
               final / "package-feed.json.sig", usign_tool)
    sums = "".join(f"{sha256_file(path)}  {path.name}\n"
                   for path in sorted(final.iterdir())
                   if path.is_file() and path.name not in {"SHA256SUMS", "SHA256SUMS.sig"})
    (final / "SHA256SUMS").write_text(sums, encoding="utf-8")
    sign_usign(final / "SHA256SUMS", usign_key, usign_public,
               final / "SHA256SUMS.sig", usign_tool)
    save_json(output / "retire-after-verified-publish.json", {"assets": obsolete})
    print("Prepared incremental signed release:", len(selected), "fresh records;",
          len(merged_manifest["packages"]), "manifest records;", len(obsolete), "safe retirements")
    return True


def main() -> None:
    parser = argparse.ArgumentParser()
    for name in ("plan", "assembly", "built-assets", "stable-assets", "output",
                 "usign-key", "usign-public", "apk-key", "apk-tools", "usign-tool"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--build-id", required=True)
    parser.add_argument("--github-output", type=Path)
    args = parser.parse_args()
    ok = prepare(load_json(args.plan), load_json(args.assembly), args.built_assets,
                 args.stable_assets, args.output, args.build_id, args.usign_key,
                 args.usign_public, args.apk_key, load_json(args.apk_tools), args.usign_tool)
    if args.github_output:
        with args.github_output.open("a", encoding="utf-8") as stream:
            stream.write(f"has_update={'true' if ok else 'false'}\n")


if __name__ == "__main__":
    main()
