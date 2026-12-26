#!/usr/bin/env python3
"""Validate release scope without weakening verified artifact publication.

Explicit build-only validation is never release-eligible. Explicit release
scope is separately authorized, compared to the source-plan marker and
validated against the original stable snapshot. Existing publisher
dependency, digest, immutability and rollback gates remain independent.
"""
from __future__ import annotations

import argparse
from pathlib import Path
from typing import Any

from common import load_json, sha256_file
from detect_changes import resolve_release


def verify_release_scope(plan: dict[str, Any], package_data: dict[str, Any],
                         source_event: str, authorized: str,
                         stable_manifest: dict[str, Any] | None = None,
                         assembly: dict[str, Any] | None = None) -> bool:
    changes = plan["changed"]
    if "explicit_packages" in changes:
        raise ValueError("build-only validation source is not release-eligible")
    marker = changes.get("release_packages")
    if marker is None:
        if authorized:
            raise ValueError("release scope supplied for a standard source")
        return True  # preserve normal incremental/full publication semantics
    if source_event != "workflow_dispatch" or not authorized:
        raise ValueError("explicit release requires authorized manual source scope")
    actual = resolve_release(authorized, package_data["packages"])
    if changes != actual or plan.get("full_rebuild") is not False:
        raise ValueError("authorized release scope does not match the source plan")
    selected = set(actual["packages"])
    expected = plan["expected"]
    reused = plan["reused"]
    observed = set()
    for shard in plan["matrix"]["include"]:
        for entry in shard["entries"]:
            for target in entry["packages"]:
                key = target["state_key"]
                record = expected[key]
                if (key in observed or key in reused or record["package"] not in selected
                        or target["name"] != record["package"]
                        or target["fingerprint"] != record["fingerprint"]
                        or target["published_architecture"] != record["architecture"]):
                    raise ValueError("source plan contains duplicate or out-of-scope build target")
                observed.add(key)
    required = {key for key, record in expected.items() if record["package"] in selected}
    if observed != required - set(reused):
        raise ValueError("source plan does not cover the authorized release targets")
    if stable_manifest is not None:
        previous = stable_manifest["build_state"]["entries"]
        # No unrelated target may silently become newly verified for the
        # current builder fingerprint. Preserve exact existing live records;
        # fail closed if the source/stable snapshots no longer match.
        unaffected = {key for key, item in previous.items() if item["package"] not in selected}
        expected_unaffected = {key for key, item in expected.items() if item["package"] not in selected}
        if unaffected != expected_unaffected:
            raise ValueError("unrelated stable target coverage changed; use a fresh or global release")
        for key in unaffected:
            prior = previous[key]
            if (reused.get(key) != prior or expected[key]["fingerprint"] != prior["fingerprint"]
                    or any(expected[key].get(field) != prior.get(field) for field in (
                        "package", "track", "firmware", "manager", "format", "architecture", "sdk_sha256", "abi_family"
                    ))):
                raise ValueError("unrelated stable fingerprint/provenance changed")
    print("Authorized release scope:", ", ".join(sorted(selected)), flush=True)
    if assembly is not None:
        admitted = set()
        for record in assembly["records"]:
            key = record["state_key"]
            if key not in observed or key in admitted:
                raise ValueError("assembled result contains duplicate or out-of-scope artifact")
            target = expected[key]
            if (record["name"] != target["package"] or record["fingerprint"] != target["fingerprint"]
                    or record["published_architecture"] != target["architecture"]
                    or record["format"] != target["format"]):
                raise ValueError("assembled artifact differs from authorized release target")
            admitted.add(key)
        if admitted != observed:
            print(f"Scoped release pending {len(observed - admitted)} expected outputs; not publishing partial release",
                  flush=True)
            return False
    return True


def verify_unrelated_snapshot(previous_manifest: Path, staged_manifest: Path,
                              selected: set[str]) -> None:
    """No scoped release may drop, rename, repair or replace unrelated assets."""
    previous = load_json(previous_manifest)
    staged = load_json(staged_manifest)

    def unrelated_rows(manifest):
        result = {}
        all_names = set()
        for row in manifest["packages"]:
            name = row["name"]
            if (not isinstance(name, str) or Path(name).name != name or "\\" in name
                    or name in ("", ".", "..") or name in all_names):
                raise ValueError("invalid/duplicate package filename in scoped snapshot")
            all_names.add(name)
            if row.get("package") not in selected:
                result[name] = row
        return result

    old_rows = unrelated_rows(previous)
    new_rows = unrelated_rows(staged)
    if old_rows != new_rows:
        raise ValueError("composed release changed unrelated package records or filenames")
    old_state = {key:item for key,item in previous["build_state"]["entries"].items()
                 if item.get("package") not in selected}
    new_state = {key:item for key,item in staged["build_state"]["entries"].items()
                 if item.get("package") not in selected}
    if old_state != new_state:
        raise ValueError("composed release changed unrelated build-state provenance")
    for name,row in old_rows.items():
        for directory in (previous_manifest.parent, staged_manifest.parent):
            file = directory / name
            if (not file.is_file() or file.is_symlink() or file.stat().st_size != row["size"]
                    or sha256_file(file) != row["sha256"]):
                raise ValueError("unrelated package missing/damaged in prior or staged snapshot: "+name)
    for item in old_state.values():
        if item.get("status") == "built" and (not item.get("assets") or
                any(name not in old_rows for name in item["assets"])):
            raise ValueError("unrelated build state points outside unchanged package records")
    print(f"Verified {len(old_rows)} unrelated package records and actual bytes unchanged", flush=True)


def verify_selected_snapshot(plan: dict[str, Any], staged_manifest: Path,
                             assembly: dict[str, Any]) -> None:
    """All authorized scheduled outputs must survive composition/readiness."""
    staged = load_json(staged_manifest)
    selected = set(plan["changed"]["packages"])
    state = staged["build_state"]["entries"]
    records = {record["state_key"]: record for record in assembly["records"]}
    for key, expected in plan["expected"].items():
        if expected["package"] not in selected:
            continue
        item = state.get(key)
        if key in plan["reused"]:
            if item != plan["reused"][key]:
                raise ValueError("composed release changed a reused selected target")
            continue
        record = records[key]
        if (not item or item.get("status") != "built" or item.get("fingerprint") != expected["fingerprint"]
                or item.get("sha256") != record["sha256"] or item.get("size") != record["size"]):
            raise ValueError("composed release omitted or changed an authorized selected output")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--packages", type=Path, required=True)
    parser.add_argument("--source-event", required=True)
    parser.add_argument("--authorized-packages", default="")
    parser.add_argument("--stable-manifest", type=Path)
    parser.add_argument("--assembly", type=Path)
    parser.add_argument("--staged-manifest", type=Path)
    parser.add_argument("--github-output", type=Path)
    args = parser.parse_args()
    stable = load_json(args.stable_manifest) if args.stable_manifest else None
    assembly = load_json(args.assembly) if args.assembly else None
    ready = verify_release_scope(load_json(args.plan), load_json(args.packages), args.source_event,
                                 args.authorized_packages, stable, assembly)
    if args.staged_manifest:
        if args.stable_manifest is None or not ready:
            raise ValueError("composed scoped verification requires a ready previous stable snapshot")
        plan = load_json(args.plan)
        if "release_packages" in plan["changed"]:
            if assembly is None:
                raise ValueError("composed scoped verification requires verified assembly")
            verify_unrelated_snapshot(args.stable_manifest, args.staged_manifest,
                                      set(plan["changed"]["packages"]))
            verify_selected_snapshot(plan, args.staged_manifest, assembly)
    if args.github_output:
        with args.github_output.open("a", encoding="utf-8") as stream:
            stream.write(f"ready={'true' if ready else 'false'}\n")


if __name__ == "__main__":
    main()
