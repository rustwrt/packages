#!/usr/bin/env python3
"""Select verified, dependency-complete build records for package-only publishing."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from verify_packages import verify_record
from release_dependencies import dependencies_satisfied


def dependency_closure(entries: dict[str, Any], expected: dict[str, Any]) -> dict[str, Any]:
    """Least fixed point of verified providers: broken/cyclic chains do not unlock new dependents."""
    ready = {}
    for _ in range(len(entries) + 1):
        progress = False
        for key in sorted(entries):
            if key in ready or key not in expected:
                continue
            item = entries[key]
            if dependencies_satisfied(expected[key], item, ready, expected):
                ready[key] = item
                progress = True
        if not progress:
            break
    return ready


def ready_records(plan: dict[str, Any], assembly: dict[str, Any],
                  assets: Path, prior_state: dict[str, Any], *,
                  admit=None) -> list[dict[str, Any]]:
    """Admit exact planned builds only when their RustWRT dependencies are ready."""
    expected = plan["expected"]
    records: dict[str, dict[str, Any]] = {}
    # Deterministic order so universal duplicates resolve identically
    # regardless of shard completion order.
    ordered = sorted(assembly["records"],
                       key=lambda item: (str(item["state_key"]), str(item.get("sha256", ""))))
    for item in ordered:
        key = str(item["state_key"])
        if key not in expected:
            raise ValueError(f"unplanned SDK result: {key}")
        if item["fingerprint"] != expected[key]["fingerprint"]:
            # Universal packages are rebuilt in more than one shard; the
            # duplicate carries that shard's entry fingerprint. Skip it and
            # wait for the exact planned build instead of failing publish.
            if expected[key].get("architecture") == "all":
                continue
            raise ValueError(f"fingerprint mismatch: {key}")
        verified = verify_record(item, assets)
        if verified.get("name") != expected[key]["package"] or (
                expected[key].get("format") and verified.get("format") != expected[key]["format"]):
            raise ValueError(f"package name or format differs from expected: {key}")
        if admit is not None and not admit(key, verified):
            continue
        if key in records and records[key]["sha256"] != verified["sha256"]:
            if expected[key].get("architecture") == "all":
                continue  # keep smallest-sha record (sorted order)
            raise ValueError(f"conflicting artifacts for state: {key}")
        records.setdefault(key, verified)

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

    # Site composition supplies only digest-verified, identity-matching stable
    # entries; new candidates are independently verified above. A blocked
    # immutable candidate never enters the dependency closure.
    available = {key: prior_state["entries"][key] for key in published}
    for key, record in records.items():
        available.setdefault(key, {**expected[key], "control": record["control"], "status": "built"})
    ready = dependency_closure(available, expected)

    selected = [records[key] for key in sorted(records) if key in ready and key not in published]
    for record in selected:
        print("READY", record["state_key"], record["asset"])
    print("Eligible", len(selected), "pending", len(records) - len(selected))
    return selected
