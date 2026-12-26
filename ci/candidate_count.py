#!/usr/bin/env python3
"""Read-only bounded count of exact verified source-run candidate packages.

A dispatch title is only a snapshot of completed build artifacts, not a
publication authorization or a promise those candidates pass assembly/readiness.
On uncertainty output 0, preserving the generic publisher title.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import signal
import subprocess
import threading
import time
import zipfile
from pathlib import PurePosixPath
from sdk_kmod_policy import validate_result_policy

MAX_ZIP_BYTES = 16 * 1024 * 1024
MAX_PAYLOAD_BYTES = 64 * 1024 * 1024
MAX_JSON_BYTES = 2 * 1024 * 1024
MAX_METADATA_BYTES = 1024 * 1024
MAX_STDERR_BYTES = 32 * 1024
MAX_ZIP_MEMBERS = 4096
MAX_ARTIFACTS = 256
MAX_PAGES = 3
DEADLINE_SECONDS = 45
SHA256 = re.compile(r"^[a-f0-9]{64}$")


def check_deadline(deadline: float) -> None:
    if time.monotonic() >= deadline:
        raise TimeoutError("title metadata deadline exceeded")


def read_bounded(command: list[str], deadline: float, limit: int) -> bytes:
    """Drain stdout/stderr concurrently; retain no oversized or secret output."""
    check_deadline(deadline)
    if not 0 < limit <= MAX_ZIP_BYTES:
        raise ValueError("invalid title download bound")
    process = subprocess.Popen(
        command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0,
        start_new_session=os.name == "posix",
    )
    output = bytearray()
    failure = threading.Event()

    def drain(pipe, cap, buffer=None):
        consumed = 0
        try:
            while not failure.is_set():
                check_deadline(deadline)
                chunk = pipe.read(64 * 1024)
                if not chunk:
                    return
                consumed += len(chunk)
                if consumed > cap:
                    failure.set()
                    return
                if buffer is not None:
                    buffer.extend(chunk)
        except (OSError, TimeoutError, ValueError):
            failure.set()

    threads = [
        threading.Thread(target=drain, args=(process.stdout, limit, output), daemon=True),
        threading.Thread(target=drain, args=(process.stderr, MAX_STDERR_BYTES), daemon=True),
    ]
    for thread in threads:
        thread.start()
    complete = False
    try:
        while process.poll() is None or any(thread.is_alive() for thread in threads):
            check_deadline(deadline)
            if failure.is_set():
                raise ValueError("title subprocess output exceeded its bound")
            time.sleep(min(0.02, max(0, deadline - time.monotonic())))
        check_deadline(deadline)
        if failure.is_set() or process.returncode:
            raise ValueError("title metadata subprocess failed")
        complete = True
        return bytes(output)
    finally:
        if not complete:
            failure.set()
            try:
                if os.name == "posix":
                    # Isolated process group ensures descendants cannot hold
                    # the pipes open past the deadline.
                    os.killpg(process.pid, signal.SIGKILL)
                elif process.poll() is None:
                    process.kill()
            except ProcessLookupError:
                pass
            # Bound cleanup too; daemon readers cannot hold the caller open.
            try:
                process.wait(timeout=0.2)
            except subprocess.TimeoutExpired:
                pass
        for pipe, thread in zip((process.stdout, process.stderr), threads):
            if not thread.is_alive():
                pipe.close()


def get_api(path: str, deadline: float, *, limit: int) -> bytes:
    check_deadline(deadline)
    return read_bounded(["gh", "api", path], min(deadline, time.monotonic() + 12), limit)


def file_json(archive: zipfile.ZipFile, name: str, deadline: float) -> dict:
    check_deadline(deadline)
    if archive.getinfo(name).file_size > MAX_JSON_BYTES:
        raise ValueError("oversized title metadata")
    result = json.loads(archive.read(name))
    check_deadline(deadline)
    return result


def safe_zip(data: bytes, deadline: float) -> zipfile.ZipFile:
    check_deadline(deadline)
    if len(data) > MAX_ZIP_BYTES:
        raise ValueError("oversized ZIP")
    archive = zipfile.ZipFile(io.BytesIO(data))
    try:
        names = archive.namelist()
        if len(names) > MAX_ZIP_MEMBERS or len(names) != len(set(names)):
            raise ValueError("oversized or duplicate ZIP members")
        total = 0
        for member in archive.infolist():
            check_deadline(deadline)
            total += member.file_size
            if total > MAX_PAYLOAD_BYTES:
                raise ValueError("oversized uncompressed artifact")
        return archive
    except Exception:
        archive.close()
        raise


def candidate_records(plan: dict, packages: dict[str, bytes], deadline: float | None = None) -> dict[str, dict]:
    """Count only complete result.json records for exact planned SDK entries."""
    deadline = deadline if deadline is not None else time.monotonic() + DEADLINE_SECONDS
    check_deadline(deadline)
    expected = plan["expected"]
    shards = {"package-" + shard["id"]: shard for shard in plan["matrix"]["include"]}
    seen = {}
    for artifact_name, data in packages.items():
        check_deadline(deadline)
        shard = shards[artifact_name]
        planned = {entry["id"]: entry for entry in shard["entries"]}
        completed_entries = set()
        with safe_zip(data, deadline) as archive:
            for name in sorted(archive.namelist()):
                check_deadline(deadline)
                path = PurePosixPath(name)
                if path.name != "result.json" or len(path.parts) != 2:
                    continue
                result = file_json(archive, name, deadline)
                meta = result["entry"]
                entry_id = meta["id"]
                if entry_id in completed_entries or entry_id not in planned or result.get("schema") != 1:
                    raise ValueError("unexpected SDK result")
                completed_entries.add(entry_id)
                entry = planned[entry_id]
                for key in ("sdk_sha256", "sdk_id", "format", "track", "architecture", "firmware", "sdk_mode"):
                    if meta.get(key) != entry.get(key):
                        raise ValueError("SDK result metadata mismatch")
                if not validate_result_policy(entry, result):
                    raise ValueError("invalid Kmod policy evidence")
                planned_keys = {p["state_key"]: p for p in entry["packages"]}
                observed = set()
                for kind in ("built", "unsupported"):
                    for record in result.get(kind, []):
                        check_deadline(deadline)
                        key = record["state_key"]
                        target = planned_keys[key]
                        if key in observed or key in plan.get("reused", {}):
                            raise ValueError("duplicate or reused candidate")
                        observed.add(key)
                        for field in ("name", "fingerprint", "published_architecture"):
                            if record[field] != target[field]:
                                raise ValueError("build record differs from plan")
                        if target["fingerprint"] != expected[key]["fingerprint"]:
                            raise ValueError("expected fingerprint mismatch")
                        if kind == "unsupported":
                            continue
                        asset = record["asset"]
                        if (PurePosixPath(asset).name != asset or "\\" in asset or
                                not asset.endswith("." + entry["format"])):
                            raise ValueError("invalid package asset")
                        payload = str(path.parent / "packages" / asset)
                        if (type(record["size"]) is not int or record["size"] <= 0 or
                                archive.getinfo(payload).file_size != record["size"] or
                                not SHA256.fullmatch(record["sha256"])):
                            raise ValueError("invalid package size or digest")
                        digest = hashlib.sha256()
                        with archive.open(payload) as stream:
                            while chunk := stream.read(128 * 1024):
                                check_deadline(deadline)
                                digest.update(chunk)
                        if digest.hexdigest() != record["sha256"]:
                            raise ValueError("package payload digest mismatch")
                        evidence = {"sha256": record["sha256"], "size": record["size"],
                                    "fingerprint": record["fingerprint"], "name": record["name"],
                                    "format": entry["format"], "published_architecture": record["published_architecture"]}
                        prior = seen.setdefault(key, evidence)
                        if prior != evidence:
                            raise ValueError("conflicting build candidate")
                if observed != set(planned_keys):
                    raise ValueError("incomplete SDK result")
            if completed_entries != set(planned):
                raise ValueError("artifact missing completed SDK result")
    check_deadline(deadline)
    return seen


def candidate_keys(plan: dict, packages: dict[str, bytes], deadline: float | None = None) -> set[str]:
    return set(candidate_records(plan, packages, deadline))


def candidate_evidence(repo: str, run_id: str, fetch=get_api, *, shard_id: str = "") :
    """Bounded exact plan, completed source-artifact identities, and verified binary records."""
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo) or not run_id.isdecimal():
        raise ValueError("invalid repository/run ID")
    deadline = time.monotonic() + DEADLINE_SECONDS
    plan_name = "build-plan-" + run_id
    relevant = {}
    for page in range(1, MAX_PAGES + 1):
        check_deadline(deadline)
        data = fetch(f"repos/{repo}/actions/runs/{run_id}/artifacts?per_page=100&page={page}",
                     deadline, limit=MAX_METADATA_BYTES)
        if len(data) > MAX_METADATA_BYTES:
            return None
        artifacts = json.loads(data)["artifacts"]
        if len(artifacts) > 100:
            return None
        for artifact in artifacts:
            check_deadline(deadline)
            name = artifact["name"]
            if artifact["expired"] or not (name == plan_name or name.startswith("package-")):
                continue
            if name in relevant:
                raise ValueError("duplicate build artifact name")
            relevant[name] = artifact
        if len(relevant) > MAX_ARTIFACTS:
            return None
        if len(artifacts) < 100:
            break
    else:
        return None  # cannot establish the full artifact listing within page cap
    if plan_name not in relevant or len(relevant) <= 1:
        return None
    # Per-shard title downloads only its archive plus the verified plan.
    chosen_names = {plan_name, "package-" + shard_id} if shard_id else set(relevant)
    if not chosen_names.issubset(relevant):
        return None
    sizes = [relevant[name]["size_in_bytes"] for name in chosen_names]
    if any(type(size) is not int or size <= 0 for size in sizes) or sum(sizes) > MAX_ZIP_BYTES:
        return None

    def download(meta):
        check_deadline(deadline)
        digest = meta.get("digest", "")
        if not digest.startswith("sha256:") or not SHA256.fullmatch(digest[7:]):
            raise ValueError("artifact ZIP digest absent")
        data = fetch(f"repos/{repo}/actions/artifacts/{meta['id']}/zip", deadline,
                     limit=meta["size_in_bytes"])
        if len(data) != meta["size_in_bytes"] or hashlib.sha256(data).hexdigest() != digest[7:]:
            raise ValueError("artifact ZIP verification failed")
        check_deadline(deadline)
        return data

    with safe_zip(download(relevant.pop(plan_name)), deadline) as archive:
        plan = file_json(archive, "plan.json", deadline)
    planned_names = {"package-" + shard["id"] for shard in plan["matrix"]["include"]}
    if not set(relevant).issubset(planned_names):
        raise ValueError("unplanned package artifact")
    ids = sorted(shard["id"] for shard in plan["matrix"]["include"])
    if len(ids) != len(set(ids)) or len(ids) > MAX_ARTIFACTS:
        raise ValueError("invalid planned shard IDs")
    if shard_id:
        if shard_id not in ids or plan.get("release_packages") or plan.get("changed", {}).get("release_packages"):
            raise ValueError("individual shard title unavailable for atomic release scope")
        relevant = {"package-" + shard_id: relevant["package-" + shard_id]}
    total_payload = 0
    packages = {}
    for name, meta in sorted(relevant.items()):
        data = download(meta)
        with safe_zip(data, deadline) as archive:
            for member in archive.infolist():
                check_deadline(deadline)
                total_payload += member.file_size
                if total_payload > MAX_PAYLOAD_BYTES:
                    return None
        packages[name] = data
    records = candidate_records(plan, packages, deadline)
    return plan, records, ids, relevant


def candidate_snapshot(repo: str, run_id: str, fetch=get_api, *, shard_id: str = "") -> tuple[int, int, int]:
    """Verified count plus deterministic source-shard position; display only."""
    evidence = candidate_evidence(repo, run_id, fetch, shard_id=shard_id)
    if evidence is None:
        return (0, 0, 0)
    _, records, ids, _ = evidence
    count = len(records)
    if shard_id and count:
        return (count, ids.index(shard_id) + 1, len(ids))
    return (count, 0, 0)


def count_candidates(repo: str, run_id: str, fetch=get_api) -> int:
    return candidate_snapshot(repo, run_id, fetch)[0]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--shard-id", default="")
    parser.add_argument("--dispatch-metadata", action="store_true")
    args = parser.parse_args()
    try:
        count, index, total = candidate_snapshot(args.repo, args.run_id, shard_id=args.shard_id)
    except Exception:
        # Display-only metadata must never prevent an authorized publication.
        count, index, total = 0, 0, 0
    print(f"{count} {index} {total}" if args.dispatch_metadata else count)


if __name__ == "__main__":
    main()
