#!/usr/bin/env python3
"""Select verified, dependency-complete build records for package-only publishing."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from verify_packages import dependency_names, verify_record


def ready_records(plan: dict[str, Any], assembly: dict[str, Any],
                  assets: Path, prior_state: dict[str, Any]) -> list[dict[str, Any]]:
    """Admit exact planned builds only when their RustWRT dependencies are ready."""
    expected = plan["expected"]
    records: dict[str, dict[str, Any]] = {}
    planned_keys = {
        str(item["state_key"]) for item in assembly["records"]
        if str(item["state_key"]) in expected
        and item["fingerprint"] == expected[str(item["state_key"])]["fingerprint"]
    }
    for item in assembly["records"]:
        key = str(item["state_key"])
        if key not in expected or item["fingerprint"] != expected[key]["fingerprint"]:
            # Universal packages are rebuilt in more than one shard; the
            # duplicate carries that shard's entry fingerprint. When the
            # exact planned build is also present, ignore the duplicate.
            if key in planned_keys:
                continue
            raise ValueError(f"unplanned SDK result or fingerprint mismatch: {key}")
        verified = verify_record(item, assets)
        if key in records and records[key]["sha256"] != verified["sha256"]:
            raise ValueError(f"conflicting artifacts for state: {key}")
        records[key] = verified

    published = {
        key for key, entry in prior_state.get("entries", {}).items()
        if entry.get("status") == "built"
        and key in expected
        and entry.get("fingerprint") == expected[key]["fingerprint"]
    }
    for key in list(published & records.keys()):
        if records[key]["sha256"] != prior_state["entries"][key]["sha256"]:
            # Non-deterministic rebuild of an already published package:
            # keep the live asset bytes instead of failing the publish.
            print("keeping published asset, skipping rebuild:", key)
            del records[key]

    package_names = {str(value["package"]) for value in expected.values()}
    ready = set(published)
    for _ in range(len(records) + 1):
        progress = False
        for key, record in records.items():
            if key in ready:
                continue
            owner = expected[key]
            missing = False
            dependencies = dependency_names(record.get("control", {}).get("Depends", "")) & package_names
            for dependency in dependencies:
                candidates = [
                    candidate for candidate, value in expected.items()
                    if value["package"] == dependency
                    and value["track"] == owner["track"]
                    and (
                        value["architecture"] in ("all", owner["architecture"])
                        or owner["architecture"] == "all"
                    )
                ]
                if not candidates or not all(candidate in ready for candidate in candidates):
                    missing = True
                    break
            if not missing:
                ready.add(key)
                progress = True
        if not progress:
            break

    selected = [records[key] for key in sorted(records) if key in ready and key not in published]
    for record in selected:
        print("READY", record["state_key"], record["asset"])
    print("Eligible", len(selected), "pending", len(records) - len(selected))
    return selected
