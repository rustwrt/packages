#!/usr/bin/env python3
"""Resolve incremental package builds from source and SDK fingerprints."""

from __future__ import annotations

import argparse
import concurrent.futures
import re
import hashlib
import os
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from build_budget import (
    JOB_BUDGET_MINUTES, PRISTINE_WAIT_MIN_SECONDS, PRISTINE_WAIT_MAX_SECONDS,
    PRISTINE_RETRY_RESERVE_MINUTES, paired_estimate, split_entries,
)
from common import canonical_json, load_json, safe_id, save_json, sha256_bytes, tree_hash
from sdk_kmod_policy import annotate_policy

FINGERPRINT_SCHEMA = 4


# Changes to tests, planning, cache eviction and release formatting do not
# change compiled package bytes. The inputs below can affect ABI/package
# production and therefore MUST invalidate any previously verified build.
BUILD_PIPELINE_INPUTS = (
    "ci/build_sdk.py",
    "ci/sdk_kmod_guard.py",
    "ci/sdk_kmod_transaction.py",
    "ci/sdk_kmod_policy.py",
    "ci/build_shard.py",
    "ci/build_cache.py",
    "ci/sdk_cache.py",
    "ci/prepared_sdk_cache.py",
    "ci/discover_architectures.py",
    "ci/discover_packages.py",
    "ci/package_formats.py",
    "ci/common.py",
    "ci/targets.json",
    "ci/verify_packages.py",
    "ci/rust-targets/armeb-unknown-linux-musleabi.json",
    "ci/rust-targets/mips64el-openwrt-linux-musl.json",
)


def build_pipeline_fingerprint(root: Path) -> str:
    digest = hashlib.sha256()
    for name in BUILD_PIPELINE_INPUTS:
        path = root / name
        if not path.is_file():
            raise FileNotFoundError(path)
        digest.update(name.encode() + b"\0")
        digest.update(path.read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()


def dependency_paths(package: dict[str, object], by_name: dict[str, dict[str, object]]) -> list[str]:
    paths: set[str] = set()
    pending = [str(package["name"])]
    while pending:
        name = pending.pop()
        candidate = by_name[name]
        path = str(candidate["path"])
        if path in paths:
            continue
        paths.add(path)
        pending.extend(str(value) for value in candidate.get("local_dependencies", []))
    return sorted(paths)


def state_key(track: dict[str, object], architecture: str, sdk_id: str, package: str) -> str:
    return "|".join((str(track["id"]), str(track["release"]), str(track["manager"]), architecture, sdk_id, package))


def package_fingerprint(root: Path, package: dict[str, object], by_name: dict[str, dict[str, object]],
                        track: dict[str, object], sdk: dict[str, object], architecture: str,
                        pipeline_digest: str | None = None) -> str:
    extra = {
        "schema": FINGERPRINT_SCHEMA,
        "package": package["name"],
        "version": package["version"],
        "release": package["release"],
        "track": track["id"],
        "firmware": track["release"],
        "abi_family": track.get("abi_family", track["series"]),
        "manager": track["manager"],
        "format": track["format"],
        "sdk_mode": track.get("sdk_mode", "standard"),
        "architecture": architecture,
        "sdk_sha256": sdk["sdk_sha256"],
    }
    source = tree_hash(root, dependency_paths(package, by_name), extra)
    pipeline = pipeline_digest or build_pipeline_fingerprint(root)
    return sha256_bytes(canonical_json({"source": source, "pipeline": pipeline, "extra": extra}))


def shard_entries(entries: list[dict[str, object]], requested: int | None = None,
                  *, estimates: dict[str, int] | None = None) -> list[dict[str, object]]:
    """Pair matching APK/IPK SDK workspaces within the hard job budget."""
    from collections import defaultdict
    if estimates is not None and any(
        not 0 < estimates[str(entry["id"])] <= JOB_BUDGET_MINUTES for entry in entries
    ):
        raise ValueError("SDK entry estimate exceeds CI job budget")
    grouped: dict[tuple[str, str], list[dict[str, object]]] = defaultdict(list)
    for entry in entries:
        grouped[(str(entry["sdk_sha256"]), str(entry["sdk_url"]))].append(entry)

    def compatible(first, second, opposite_only=True):
        # SHA+URL are checked by the grouping above. Do not combine different
        # firmware, SDK ABI/target or arbitrary backend modes even if bytes match.
        if any(first.get(key) != second.get(key)
               for key in ("series", "firmware", "architecture", "sdk_id", "abi_family")):
            return False
        a, b = first.get("format"), second.get("format")
        expected_mode = {"apk": "standard", "ipk": "kwrt-opkg"}
        if a == b:
            return (not opposite_only and a in expected_mode
                    and first.get("track") == second.get("track")
                    and first.get("sdk_mode") == second.get("sdk_mode") == expected_mode[a])
        if {a, b} != {"apk", "ipk"}:
            return False
        return all(item.get("sdk_mode") == expected_mode[item["format"]] for item in (first, second))

    def fit_pairs(items, opposite_only=True):
        pending = sorted(items, key=lambda item: (estimates[str(item["id"])], str(item["id"])))
        jobs = []
        while pending:
            last = pending.pop()
            partner = next((i for i, item in enumerate(pending)
                            if compatible(last, item, opposite_only) and
                            paired_estimate(estimates[str(last["id"])], estimates[str(item["id"])]) <= JOB_BUDGET_MINUTES), None)
            if partner is None:
                jobs.append([last])
            else:
                jobs.append(sorted([last, pending.pop(partner)], key=lambda item: str(item["id"])))
        return jobs

    prepared = []
    for key in sorted(grouped):
        sdk_entries = sorted(grouped[key], key=lambda item: str(item["id"]))
        legacy_pairs = [sdk_entries[i:i+2] for i in range(0, len(sdk_entries), 2)]
        legacy_ids = {}
        for pair in legacy_pairs:
            identity = "sdk-" + safe_id("-".join(str(item["id"]) for item in pair))
            for item in pair:
                legacy_ids[str(item["id"])] = identity
        # Old callers without estimates preserve legacy behavior, but resolve()
        # always supplies estimates; no unbudgeted pairing in production.
        if estimates is None:
            jobs = legacy_pairs if len(entries) > 256 else [[item] for item in sdk_entries]
        else:
            jobs = fit_pairs(sdk_entries)
        prepared.append((key, legacy_ids, jobs))

    # Only if needed to meet the Actions 256-job limit, pair remaining
    # compatible same-format entries; the regular opposite-format rule above
    # always applies. No package drop or over-budget fallback.
    matrix = []
    need_fallback = sum(len(jobs) for _, _, jobs in prepared) > 256
    for key, legacy_ids, jobs in prepared:
        if estimates is not None and need_fallback:
            singles = [job[0] for job in jobs if len(job) == 1]
            jobs = [job for job in jobs if len(job) != 1] + fit_pairs(singles, opposite_only=False)
        jobs.sort(key=lambda job: tuple(str(item["id"]) for item in job))
        for job in jobs:
            identity = "sdk-" + safe_id("-".join(str(item["id"]) for item in job))
            legacy_set = {legacy_ids[str(item["id"])] for item in job}
            legacy_id = next(iter(legacy_set)) if len(legacy_set) == 1 else identity
            if estimates is not None:
                cost = estimates[str(job[0]["id"])]
                if len(job) == 2:
                    cost = paired_estimate(cost, estimates[str(job[1]["id"])])
            matrix.append({
                **({"estimated_minutes": cost} if estimates is not None else {}),
                "id": identity,
                "entry_count": len(job),
                "tracks": "+".join(sorted({str(item["track"]) for item in job})),
                "sdk_sha256": key[0],
                "legacy_cache_id": legacy_id,
                "entries": job,
            })
    return matrix


def sdk_identity(sdk: dict[str, object]) -> tuple[str, str]:
    digest, url = str(sdk["sdk_sha256"]), str(sdk["sdk_url"])
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError(f"invalid SDK digest: {digest}")
    return digest, url


def sdk_archive_size(sdk: dict[str, object]) -> int:
    """Fetch exact pinned URL metadata only; never fetch a SDK body for sizing."""
    _, url = sdk_identity(sdk)
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.netloc not in {
        "downloads.openwrt.org", "downloads.immortalwrt.org"
    }:
        raise ValueError(f"SDK size requires pinned metadata for non-official URL: {url}")
    error = None
    for _ in range(2):
        try:
            request = Request(url, headers={"Accept-Encoding": "identity"}, method="HEAD")
            with urlopen(request, timeout=12) as response:
                if response.status != 200 or response.geturl() != url:
                    raise ValueError(f"SDK metadata did not return exact URL with HTTP 200: {url}")
                size = int(response.headers["Content-Length"])
                if size <= 0 or response.headers.get("Content-Encoding", "identity") != "identity":
                    raise ValueError(f"invalid SDK Content-Length: {url}")
            return size
        except (OSError, TypeError, ValueError, KeyError) as exc:
            error = exc
    raise RuntimeError(f"could not determine compressed SDK size: {url}") from error


def collect_sdk_sizes(root: Path, architecture_data: dict[str, object]) -> dict[tuple[str, str], int]:
    """Use immutable URL+digest records, then bounded HEAD for newly discovered SDKs."""
    known: dict[tuple[str, str], int] = {}
    path = root / "ci/sdk_archive_sizes.json"
    if path.is_file():
        data = load_json(path)
        if data.get("schema") != 1:
            raise ValueError("unsupported SDK size metadata schema")
        for record in data["records"]:
            key, size = sdk_identity(record), record["size_bytes"]
            if type(size) is not int or size <= 0 or (key in known and known[key] != size):
                raise ValueError(f"invalid/conflicting pinned SDK size: {key}")
            known[key] = size
    unique = {sdk_identity(sdk): sdk for track in architecture_data["tracks"] for sdk in track["sdks"]}
    missing = sorted(set(unique) - set(known))
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for key, size in zip(missing, pool.map(sdk_archive_size, (unique[key] for key in missing))):
            known[key] = size
    return {key: known[key] for key in unique}


def select_universal_sdks(tracks: list[dict[str, object]], sizes: dict[tuple[str, str], int]
                          ) -> dict[str, tuple[int, dict[str, object]]]:
    """Select the lightest eligible SDK across groups of the same output track."""
    selected = {}
    best = {}
    contracts = {}
    for index, track in enumerate(tracks):
        family = state_key(track, "all", "universal", "")
        contract = (str(track["format"]), str(track["series"]), str(track.get("sdk_mode", "standard")))
        if family in contracts and contracts[family] != contract:
            raise ValueError(f"inconsistent SDK modes/formats in universal family: {family}")
        contracts[family] = contract
        for sdk in track["sdks"]:
            identity = sdk_identity(sdk)
            size = sizes.get(identity)
            if type(size) is not int or size <= 0:
                raise ValueError(f"missing positive SDK size: {identity}")
            order = (size, str(sdk["architecture"]), str(sdk.get("sdk_id", "")),
                     identity[1], identity[0], index)
            if family not in best or order < best[family]:
                selected[family] = (index, sdk)
                best[family] = order
    return selected


def annotate_pristine_peers(matrix: list[dict[str, object]]) -> None:
    """Coordinate only shared cold SDK snapshots; identities/build configs stay unchanged."""
    from collections import defaultdict
    groups = defaultdict(list)
    for shard in matrix:
        identities = {sdk_identity(entry) for entry in shard["entries"]}
        if len(identities) != 1 or next(iter(identities))[0] != shard["sdk_sha256"]:
            raise ValueError("mixed SDK identity in planned shard")
        groups[next(iter(identities))].append(shard)
    for peers in groups.values():
        # Allow a bounded wait only if it fits alongside the normal estimate
        # and retry/step overhead. This also covers the leader's existing
        # <6 minute prewarm budget. Near-cap jobs build directly.
        def wait_budget(job):
            remaining = JOB_BUDGET_MINUTES - int(job.get("estimated_minutes", JOB_BUDGET_MINUTES))
            return min(PRISTINE_WAIT_MAX_SECONDS, max(0, remaining - PRISTINE_RETRY_RESERVE_MINUTES) * 60)
        eligible = [job for job in peers if wait_budget(job) >= PRISTINE_WAIT_MIN_SECONDS]
        leader = min(eligible, key=lambda item: str(item["id"])) if len(eligible) >= 2 else None
        for job in peers:
            job["pristine_peer_count"] = len(peers)
            job["pristine_role"] = "direct"
            job["pristine_leader_name"] = ""
            job["pristine_wait_seconds"] = 0
            if leader is not None and job in eligible:
                job["pristine_role"] = "leader" if job is leader else "follower"
                job["pristine_leader_name"] = str(leader["display_name"])
                if job is not leader:
                    job["pristine_wait_seconds"] = wait_budget(job)


def build_display_name(entries: list[dict[str, object]]) -> str:
    """Describe published package architectures, not representative SDKs."""
    targets: dict[tuple[str, str], set[str]] = {}
    for entry in entries:
        key = (str(entry["format"]).upper(), str(entry["series"]))
        targets.setdefault(key, set()).update(str(package["published_architecture"])
                                              for package in entry["packages"])
    parts = []
    for (format_name, series), architectures in sorted(targets.items()):
        arch_names = "+".join(sorted(architectures, key=lambda arch: (arch != "all", arch)))
        parts.append(f"{format_name} {series} ({arch_names})")
    return "Build " + " + ".join(parts)


def assign_display_names(matrix: list[dict[str, object]]) -> None:
    """Disambiguate duplicate output labels without changing build identities."""
    groups: dict[str, list[dict[str, object]]] = {}
    for shard in matrix:
        label = build_display_name(shard["entries"])
        groups.setdefault(label, []).append(shard)
    for label, shards in groups.items():
        ordered = sorted(shards, key=lambda shard: str(shard["id"]))
        total = len(ordered)
        for number, shard in enumerate(ordered, start=1):
            ordinal = f" [{number}/{total}]" if total > 1 else ""
            # Count planned output identities, not prerequisites compiled by
            # the SDK, and never collapse distinct APK/IPK state keys.
            count = len({str(package["state_key"])
                         for entry in shard["entries"] for package in entry["packages"]})
            noun = "package" if count == 1 else "packages"
            shard["display_name"] = f"{label} · {count} {noun}{ordinal}"


def resolve(root: Path, package_data: dict[str, object], architecture_data: dict[str, object],
            previous: dict[str, object] | None, changed: dict[str, object], full: bool,
            *, sdk_sizes: dict[tuple[str, str], int] | None = None,
            recovery_targets: dict[str, str] | None = None) -> dict[str, object]:
    packages = package_data["packages"]
    by_name = {str(package["name"]): package for package in packages}
    previous_entries = (previous or {}).get("entries", {})
    affected = set(changed.get("packages", []))
    groups: dict[str, dict[str, object]] = {}
    expected: dict[str, dict[str, object]] = {}
    reused: dict[str, dict[str, object]] = {}
    pipeline_digest = build_pipeline_fingerprint(root)

    tracks = [track for track in architecture_data["tracks"] if track["sdks"]]
    # Resolve output-family representatives by compressed SDK bytes, across
    # official/derived and custom groups; never change native SDK selection.
    # Direct callers without metadata use the same strict pinned/HEAD path as CLI.
    if sdk_sizes is None:
        sdk_sizes = collect_sdk_sizes(root, architecture_data)
    universal_choices = select_universal_sdks(tracks, sdk_sizes)
    universal_abis: dict[str, set[tuple[str, str]]] = {}
    for index, track in enumerate(tracks):
        family = state_key(track, "all", "universal", "")
        abi = str(track.get("abi_family", track["series"]))
        universal_abis.setdefault(family, set()).update(
            (str(item["sdk_sha256"]), abi) for item in track["sdks"]
        )
    for index, track in enumerate(tracks):
        sdks = track["sdks"]
        owner, representative = universal_choices[state_key(track, "all", "universal", "")]
        for package in packages:
            if (package["kind"] == "universal" and
                    owner != index):
                continue
            targets = [("all", representative)] if package["kind"] == "universal" else [
                (str(sdk["architecture"]), sdk) for sdk in sdks
            ]
            for architecture, sdk in targets:
                state_sdk_id = "universal" if package["kind"] == "universal" else str(sdk.get("sdk_id", architecture))
                key = state_key(track, architecture, state_sdk_id, str(package["name"]))
                fingerprint = package_fingerprint(
                    root, package, by_name, track, sdk, architecture, pipeline_digest
                )
                expected[key] = {
                    "fingerprint": fingerprint,
                    "package": package["name"],
                    "kind": package["kind"],
                    "track": track["id"],
                    "firmware": track["release"],
                    "abi_family": track.get("abi_family", track["series"]),
                    "manager": track["manager"],
                    "format": track["format"],
                    "architecture": architecture,
                    "sdk_sha256": sdk["sdk_sha256"],
                }
                old = previous_entries.get(key)
                reusable_old = old and (old.get("assets") or old.get("status") == "unsupported")
                valid_old = reusable_old and old.get("fingerprint") == fingerprint
                if valid_old and not full:
                    reused[key] = old
                    continue
                selected = package["name"] in affected
                if recovery_targets is not None:
                    selected = selected and key in recovery_targets
                if not full and not selected:
                    # Only the explicit affected-package closure may enter the build matrix.
                    # Preserve a prior verified entry even when an older fingerprint schema
                    # differs; a build-input/config change is classified globally upstream.
                    if not reusable_old or not old.get("fingerprint"):
                        continue
                    metadata = expected[key]
                    same_identity = all(
                        old.get(field) == value for field, value in metadata.items()
                        if field not in ("fingerprint", "sdk_sha256", "abi_family")
                    )
                    old_abi = (old.get("sdk_sha256"), old.get("abi_family"))
                    same_sdk = old_abi == (metadata["sdk_sha256"], metadata["abi_family"])
                    known_universal_sdk = (
                        architecture == "all" and old_abi in
                        universal_abis[state_key(track, "all", "universal", "")]
                    )
                    if same_identity and (same_sdk or known_universal_sdk):
                        reused[key] = old
                        # The published bytes keep their existing identity.
                        # Dependency readiness must not expect an unbuilt digest.
                        metadata["fingerprint"] = old["fingerprint"]
                        metadata["sdk_sha256"] = old["sdk_sha256"]
                        metadata["abi_family"] = old["abi_family"]
                    continue
                group_architecture = str(sdk["architecture"])
                group_key = "|".join((str(track["id"]), group_architecture, str(sdk["sdk_sha256"])))
                group = groups.setdefault(group_key, {
                    "id": safe_id(f"{track['id']}-{track['release']}-{group_architecture}-{str(sdk['sdk_sha256'])[:10]}"),
                    "track": track["id"],
                    "vendor": track.get("vendor", "unknown"),
                    "series": track["series"],
                    "firmware": track["release"],
                    "abi_family": track.get("abi_family", track["series"]),
                    "manager": track["manager"],
                    "format": track["format"],
                    "sdk_mode": track.get("sdk_mode", "standard"),
                    "compatible_firmwares": track.get("compatible_firmwares", []),
                    "architecture": group_architecture,
                    "target": sdk.get("target", "custom"),
                    "subtarget": sdk.get("subtarget", "custom"),
                    "sdk_id": sdk.get("sdk_id", safe_id(group_architecture)),
                    "sdk_url": sdk["sdk_url"],
                    "sdk_sha256": sdk["sdk_sha256"],
                    "packages": [],
                })
                group["packages"].append({
                    "name": package["name"],
                    "state_key": key,
                    "fingerprint": fingerprint,
                    "published_architecture": architecture,
                })

    build_entries = sorted(groups.values(), key=lambda item: str(item["id"]))
    for entry in build_entries:
        entry["packages"] = sorted(entry["packages"], key=lambda item: str(item["name"]))
    build_entries, estimates = split_entries(build_entries, by_name)
    matrix = shard_entries(build_entries, estimates=estimates)
    assign_display_names(matrix)
    annotate_policy(matrix, JOB_BUDGET_MINUTES)
    annotate_pristine_peers(matrix)
    if len(matrix) > 256:
        raise RuntimeError(
            f"build matrix has {len(matrix)} jobs within the {JOB_BUDGET_MINUTES}-minute "
            "budget; GitHub Actions limit is 256. Narrow the requested package/target scope."
        )
    return {
        "schema": 1,
        "fingerprint_schema": FINGERPRINT_SCHEMA,
        "changed": changed,
        "full_rebuild": full,
        "expected": expected,
        "reused": reused,
        "build_entry_count": len(build_entries),
        "matrix": {"include": matrix},
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--packages", type=Path, required=True)
    parser.add_argument("--architectures", type=Path, required=True)
    parser.add_argument("--changes", type=Path, required=True)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--github-output", type=Path)
    parser.add_argument("--ownership-run", type=int)
    parser.add_argument("--ownership-attempt", type=int)
    parser.add_argument("--ownership-head")
    parser.add_argument("--ownership-event")
    parser.add_argument("--recover-from", type=int)
    parser.add_argument("--repo")

    args = parser.parse_args()
    previous = load_json(args.previous) if args.previous else None
    architectures = load_json(args.architectures)
    sizes = collect_sdk_sizes(args.root.resolve(), architectures)
    # Preserve exact size evidence in the plan artifact without changing source.
    save_json(args.output.with_name("sdk-archive-sizes.json"), {
        "schema": 1,
        "records": [{"sdk_sha256": digest, "sdk_url": url, "size_bytes": sizes[digest, url]}
                    for digest, url in sorted(sizes)],
    })
    package_data = load_json(args.packages)
    changed = load_json(args.changes)
    automatic = (args.ownership_run and args.ownership_attempt and args.ownership_head and args.repo
                 and not args.full and "explicit_packages" not in changed
                 and "release_packages" not in changed
                 and (args.ownership_event == "push" or args.recover_from))
    recovery_targets = None
    github = None
    origin = None
    if args.recover_from:
        if not automatic or args.ownership_event != "workflow_dispatch":
            raise ValueError("recovery requires an automatic default branch dispatch")
        from build_ownership import Github, desired_recovery, ancestor, targets
        github = Github(args.repo)
        origin = github.plan(args.recover_from)
        if origin:
            if (origin["status"]!="completed" or origin.get("conclusion")=="success"
                    or origin["plan"]["ownership"].get("recovery_from")
                    or not ancestor(args.root, origin["source_sha"], args.ownership_head)):
                raise ValueError("recovery origin is not a verified failed terminal ancestor")
            recovery_targets = desired_recovery(origin)
            names = {origin["plan"]["expected"][key]["package"] for key in recovery_targets}
            from detect_changes import reverse_local_closure
            available = {p["name"] for p in package_data["packages"]}
            names = reverse_local_closure(names & available, package_data["packages"])
            changed = {"schema": 1, "files": [], "global_change": False, "packages": sorted(names)}
        else:
            # Source plan failed before upload: recover exact verified push
            # Git diff, never assume HEAD^ or widen to unrelated packages.
            intent = github.intent(args.recover_from)
            if (not intent or intent["status"] != "completed" or intent["conclusion"] == "success"
                    or not ancestor(args.root, intent["before_sha"], intent["source_sha"])
                    or not ancestor(args.root, intent["source_sha"], args.ownership_head)):
                raise ValueError("recovery has no verified original push intent")
            from detect_changes import git_files, scoped_changes, resolve as resolve_changes
            files = git_files(args.root, intent["before_sha"], intent["source_sha"])
            scoped = scoped_changes(args.root, intent["before_sha"], intent["source_sha"], files)
            changed = resolve_changes(files, package_data["packages"], scoped=scoped)
        save_json(args.changes, changed)
    result = resolve(args.root.resolve(), package_data, architectures, previous,
                     changed, args.full, sdk_sizes=sizes, recovery_targets=recovery_targets)
    if automatic:
        from build_ownership import SCHEMA, targets
        # Active build/dispatch acknowledgement is NOT publication. Do not
        # defer identical targets until a durable publisher-aware recovery
        # ledger is proven. Independent scopes already avoid unrelated work.
        result["ownership"] = {"schema": SCHEMA, "run_id": args.ownership_run,
                               "attempt": args.ownership_attempt,
                               "source_sha": args.ownership_head, "event": args.ownership_event}
        if args.recover_from:
            result["ownership"]["recovery_from"] = args.recover_from
            scheduled = set(targets(result))
            if recovery_targets is not None:
                retired = set(recovery_targets) - set(result["expected"])
                existing = set(recovery_targets) - retired - scheduled
                # For selected recovery identities, only exact current
                # fingerprints can be present in reused. A mere old
                # fingerprint difference is not proof of recovery.
                if not existing <= set(result["reused"]):
                    raise ValueError("unresolved exact recovery targets")
                result["recovery"] = {
                    "origin_run": args.recover_from, "requested": sorted(recovery_targets),
                    "retired": sorted(retired), "reused": sorted(existing), "scheduled": sorted(scheduled),
                    "changed_fingerprints": sorted(key for key in scheduled
                        if result["expected"][key]["fingerprint"] != recovery_targets[key]),
                }
                print("Recovery exact scope:", result["recovery"])
            else:
                result["recovery"] = {"origin_run":args.recover_from,"exact_push_diff":True,
                                      "scheduled":sorted(scheduled)}
                print(f"Recovery exact original push diff: {len(scheduled)} scheduled")
    save_json(args.output, result)
    include = result["matrix"]["include"]
    print(
        f"Build shards: {len(include)}; SDK entries: {result['build_entry_count']}; "
        f"reused package targets: {len(result['reused'])}"
    )
    if args.github_output:
        with args.github_output.open("a", encoding="utf-8") as handle:
            handle.write("matrix=" + canonical_json(result["matrix"]).decode() + "\n")
            handle.write("has_builds=" + ("true" if include else "false") + "\n")


if __name__ == "__main__":
    main()
