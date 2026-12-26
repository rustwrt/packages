#!/usr/bin/env python3
"""Freeze exact source artifact identities and verify canonical download layout.

download-artifact v8 flattens a lone match, even for a wildcard or artifact ID
list. Select by verified IDs and set the destination before download, keeping
one named directory per planned shard. Missing IDs or mixed output fail closed.
"""
from __future__ import annotations

import argparse
import re
from pathlib import Path

from common import load_json, safe_id, save_json, sha256_file
from sdk_kmod_policy import validate_result_policy
from final_catchup import list_packages
from publisher_trigger import NAME, normalize, verify_metadata


def planned_shards(plan):
    shards = {}
    for shard in plan["matrix"]["include"]:
        name = "package-" + shard["id"]
        if not NAME.fullmatch(name) or name in shards:
            raise ValueError("invalid or duplicate planned shard identity")
        shards[name] = shard
    return shards


def freeze_inventory(plan, repo, run_id, source_sha, trigger_name="", trigger_id="",
                     trigger_digest="", inventory=list_packages):
    shards = planned_shards(plan)
    artifacts = inventory(repo, run_id, source_sha)
    if set(artifacts) - set(shards):
        raise ValueError("unplanned completed source artifact")
    ids = set()
    for name, meta in artifacts.items():
        artifact_id = str(meta["id"])
        digest = normalize(repo, run_id, source_sha, artifact_id, meta["digest"], name)
        verify_metadata(meta, run_id, source_sha, artifact_id, digest, name)
        if artifact_id in ids:
            raise ValueError("duplicate completed source artifact ID")
        ids.add(artifact_id)
    if trigger_name or trigger_id or trigger_digest:
        digest = normalize(repo, run_id, source_sha, trigger_id, trigger_digest, trigger_name)
        if trigger_name not in artifacts:
            raise ValueError("verified triggering artifact absent from frozen inventory")
        verify_metadata(artifacts[trigger_name], run_id, source_sha, trigger_id, digest, trigger_name)
    return {name: artifacts[name] for name in sorted(artifacts)}


def destination_suffix(artifacts):
    return "/" + next(iter(artifacts)) if len(artifacts) == 1 else ""


def regular_file(path):
    return path.is_file() and not path.is_symlink()


def real_dir(path):
    return path.is_dir() and not path.is_symlink()


def verify_entry(directory, entry, expected, reused):
    result_path = directory / "result.json"
    if not real_dir(directory) or not regular_file(result_path):
        raise ValueError("missing exact downloaded SDK result: " + directory.name)
    result = load_json(result_path)
    meta = result["entry"]
    # Completed-build cache identity is SDK/config/fingerprints, not the
    # planner's display/part ID. A valid cached result can carry an earlier
    # entry ID after a budget split changes; the canonical directory and
    # shard summary still bind it to the current exact planned entry.
    if result.get("schema") != 1 or any(
        meta.get(field) != entry.get(field) for field in (
            "sdk_sha256", "sdk_url", "sdk_id", "format", "track", "architecture",
            "firmware", "sdk_mode", "abi_family", "manager"
        )
    ):
        raise ValueError("downloaded SDK result differs from planned entry")
    if not validate_result_policy(entry, result):
        raise ValueError("downloaded SDK result has invalid Kmod policy evidence")
    planned = {p["state_key"]: p for p in entry["packages"]}
    if len(planned) != len(entry["packages"]):
        raise ValueError("duplicate planned package target")
    seen = set()
    assets = directory / "packages"
    names = set()
    for kind in ("built", "unsupported"):
        records = result[kind]
        if not isinstance(records, list):
            raise ValueError("invalid downloaded SDK result records")
        for record in records:
            key = record["state_key"]
            target = planned.get(key)
            if (not target or key in seen or key in reused
                    or any(record[field] != target[field] for field in (
                        "name", "fingerprint", "published_architecture"
                    ))
                    or expected[key]["fingerprint"] != target["fingerprint"]):
                raise ValueError("downloaded package target differs from source plan")
            seen.add(key)
            if kind == "unsupported":
                continue
            name = record["asset"]
            if (not isinstance(name, str) or Path(name).name != name or "\\" in name
                    or not name.endswith("." + entry["format"]) or name in names
                    or not real_dir(assets)):
                raise ValueError("invalid downloaded package path")
            names.add(name)
            file = assets / name
            if (not regular_file(file) or type(record["size"]) is not int
                    or file.stat().st_size != record["size"]
                    or not re.fullmatch(r"[a-f0-9]{64}", record["sha256"])
                    or sha256_file(file) != record["sha256"]):
                raise ValueError("downloaded package failed exact size/digest check")
    if seen != set(planned):
        raise ValueError("downloaded result omitted a planned target")
    # A ZIP omits empty package directories. Accept absent directory only
    # for unsupported-only entries; do not accept arbitrary nested outputs.
    if assets.exists() or assets.is_symlink():
        if not real_dir(assets) or {p.name for p in assets.iterdir()} != names:
            raise ValueError("unexpected downloaded package file")
    if {p.name for p in directory.iterdir()} - {"result.json", "packages"}:
        raise ValueError("unexpected downloaded SDK result path")
    return {"id": entry["id"], "built": len(result["built"]),
            "unsupported": len(result["unsupported"])}


def verify_layout(root, plan, artifacts):
    shards = planned_shards(plan)
    if not artifacts or set(artifacts) - set(shards):
        raise ValueError("invalid frozen download inventory")
    if not real_dir(root) or {c.name for c in root.iterdir()} != set(artifacts):
        raise ValueError("downloaded shard folders do not match frozen artifact IDs")
    for name in sorted(artifacts):
        directory = root / name
        summary_path = directory / "shard-result.json"
        if not real_dir(directory) or not regular_file(summary_path):
            raise ValueError("missing exact downloaded shard summary: " + name)
        shard = shards[name]
        entries = shard["entries"]
        results = {f"{i:03d}-{safe_id(str(entry['id']))}": entry
                   for i, entry in enumerate(entries, start=1)}
        if not entries or len(set(e["id"] for e in entries)) != len(entries):
            raise ValueError("invalid planned SDK entry identity")
        if {c.name for c in directory.iterdir()} != set(results) | {"shard-result.json"}:
            raise ValueError("mixed, missing or unexpected downloaded shard paths")
        summary = load_json(summary_path)
        actual = [verify_entry(directory / child, entry, plan["expected"], plan["reused"])
                  for child, entry in results.items()]
        if summary != {"schema": 1, "id": shard["id"], "entries": actual}:
            raise ValueError("downloaded shard summary differs from planned shard/results")
    print(f"Verified {len(artifacts)} exact downloaded shard folder(s)", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("inventory", "verify"))
    parser.add_argument("--plan", required=True, type=Path)
    parser.add_argument("--inventory", required=True, type=Path)
    parser.add_argument("--root", type=Path)
    parser.add_argument("--repo")
    parser.add_argument("--run-id")
    parser.add_argument("--source-sha")
    parser.add_argument("--trigger-name", default="")
    parser.add_argument("--trigger-id", default="")
    parser.add_argument("--trigger-digest", default="")
    parser.add_argument("--github-output", type=Path)
    args = parser.parse_args()
    plan = load_json(args.plan)
    if args.mode == "inventory":
        if not all((args.repo, args.run_id, args.source_sha, args.github_output)):
            parser.error("inventory requires exact source identity and GitHub output")
        artifacts = freeze_inventory(plan, args.repo, args.run_id, args.source_sha,
                                     args.trigger_name, args.trigger_id, args.trigger_digest)
        save_json(args.inventory, artifacts)
        with args.github_output.open("a", encoding="utf-8") as stream:
            stream.write(f"count={len(artifacts)}\n")
            stream.write("artifact_ids=" + ",".join(str(meta["id"]) for meta in artifacts.values()) + "\n")
            stream.write(f"download_suffix={destination_suffix(artifacts)}\n")
    else:
        if args.root is None:
            parser.error("verify requires downloaded root")
        verify_layout(args.root, plan, load_json(args.inventory))


if __name__ == "__main__":
    main()
