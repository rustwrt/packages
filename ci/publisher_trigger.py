#!/usr/bin/env python3
"""Bounded, artifact-correlated incremental publisher trigger.

A successful upload is not enough: its exact ID/name/digest must be visible
in the source-run inventory before dispatch. The publisher repeats this check.
Dispatch retries may create a duplicate run after an ambiguous HTTP failure;
the serialized immutable publisher is idempotent, not exactly-once.
"""
from __future__ import annotations

import argparse
import json
import re
import time
from pathlib import Path
from urllib.parse import quote

from candidate_count import get_api, read_bounded, MAX_METADATA_BYTES

REPO = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
NAME = re.compile(r"package-[A-Za-z0-9_.-]+")
SHA = re.compile(r"[a-f0-9]{40}")
DIGEST = re.compile(r"(?:sha256:)?([a-f0-9]{64})")
ATTEMPTS = 4
DEADLINE_SECONDS = 60


def normalize(repo, run_id, source_sha, artifact_id, digest, name=""):
    if not REPO.fullmatch(repo) or not run_id.isdecimal() or not artifact_id.isdecimal():
        raise ValueError("invalid repository/run/artifact identity")
    if not SHA.fullmatch(source_sha) or not (match := DIGEST.fullmatch(digest)):
        raise ValueError("invalid source or artifact digest")
    if name and not NAME.fullmatch(name):
        raise ValueError("invalid artifact name")
    return "sha256:" + match.group(1)


def verify_metadata(meta, run_id, source_sha, artifact_id, digest, name=""):
    if (str(meta.get("id")) != artifact_id or meta.get("digest") != digest
            or meta.get("expired") is not False
            or str(meta.get("workflow_run", {}).get("id")) != run_id
            or meta.get("workflow_run", {}).get("head_sha") != source_sha):
        raise ValueError("artifact metadata does not match trusted upload")
    actual = meta.get("name", "")
    if not NAME.fullmatch(actual) or (name and actual != name):
        raise ValueError("unexpected package artifact name")
    return actual


def wait_visible(repo, run_id, source_sha, artifact_id, digest, name="",
                 fetch=get_api, sleep=time.sleep):
    digest = normalize(repo, run_id, source_sha, artifact_id, digest, name)
    deadline = time.monotonic() + DEADLINE_SECONDS
    for attempt in range(ATTEMPTS):
        if time.monotonic() >= deadline:
            break
        try:
            metadata = json.loads(fetch(f"repos/{repo}/actions/artifacts/{artifact_id}",
                                        deadline, limit=MAX_METADATA_BYTES))
            actual = verify_metadata(metadata, run_id, source_sha, artifact_id, digest, name)
            endpoint = (f"repos/{repo}/actions/runs/{run_id}/artifacts"
                        f"?per_page=100&name={quote(actual, safe='')}")
            inventory = json.loads(fetch(endpoint, deadline, limit=MAX_METADATA_BYTES))
            rows = inventory["artifacts"]
            if (not isinstance(rows, list) or inventory["total_count"] != 1
                    or len(rows) != 1):
                raise ValueError("exact upload not yet uniquely visible")
            verify_metadata(rows[0], run_id, source_sha, artifact_id, digest, actual)
            return actual
        except (OSError, TimeoutError, ValueError, TypeError, KeyError):
            if attempt + 1 < ATTEMPTS:
                sleep(min(2 ** attempt, max(0, deadline - time.monotonic())))
    raise RuntimeError("exact completed package artifact was not visible within retry budget")


def verify_plan_shard(plan, name):
    planned = ["package-" + shard["id"] for shard in plan["matrix"]["include"]]
    if len(planned) != len(set(planned)) or name not in planned:
        raise ValueError("trigger artifact is not an exact planned source shard")


def dispatch(repo, ref, run_id, source_sha, artifact_id, digest, count, index, total,
             scope, invoke=read_bounded, sleep=time.sleep, *, catch_up=False, rotate_stable=False):
    digest = normalize(repo, run_id, source_sha, artifact_id, digest)
    if not ref or any(ord(c) < 32 for c in ref):
        raise ValueError("invalid publisher ref")
    if any(not x.isdecimal() for x in (count, index, total)):
        raise ValueError("invalid title count or ordinal")
    command = ["gh", "workflow", "run", "incremental-publish.yml", "--repo", repo,
               "--ref=" + ref,
               "-f", "source_run_id=" + run_id, "-f", "source_sha=" + source_sha,
               "-f", "candidate_count=" + count, "-f", "shard_index=" + index,
               "-f", "shard_total=" + total, "-f", "release_packages=" + scope,
               "-f", "trigger_artifact_id=" + artifact_id, "-f", "trigger_artifact_digest=" + digest]
    if catch_up:
        command.extend(["-f", "catch_up=true"])
    if rotate_stable:
        if not catch_up or ref != "main":
            raise ValueError("stable rotation requires final main publisher")
        command.extend(["-f", "rotate_stable=true"])
    deadline = time.monotonic() + DEADLINE_SECONDS
    for attempt in range(3):
        if time.monotonic() >= deadline:
            break
        try:
            # Exit zero is GitHub's dispatch acknowledgement; newer gh also
            # returns the run URL. Do not emit arbitrary subprocess output.
            output = invoke(command, min(deadline, time.monotonic() + 15), 64 * 1024)
            for line in output.decode("utf-8", errors="replace").splitlines():
                if re.fullmatch(r"https://github\.com/" + re.escape(repo) + r"/actions/runs/[0-9]+", line):
                    print(line, flush=True)
            return
        except (OSError, TimeoutError, ValueError):
            if attempt < 2:
                print("::warning::Publisher dispatch not acknowledged; retrying same artifact correlation")
                sleep(min(2 ** attempt, max(0, deadline - time.monotonic())))
    raise RuntimeError(f"publisher dispatch not acknowledged for artifact {artifact_id}; retry the publisher or shard")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("verify", "dispatch"))
    for arg in ("repo", "run-id", "source-sha", "artifact-id", "digest"):
        parser.add_argument("--" + arg, required=True)
    parser.add_argument("--name", default="")
    parser.add_argument("--plan", type=Path)
    parser.add_argument("--ref", default="")
    parser.add_argument("--candidate-count", default="0")
    parser.add_argument("--shard-index", default="0")
    parser.add_argument("--shard-total", default="0")
    parser.add_argument("--release-packages", default="")
    args = parser.parse_args()
    actual = wait_visible(args.repo, args.run_id, args.source_sha, args.artifact_id, args.digest, args.name)
    if args.plan is not None:
        verify_plan_shard(json.loads(args.plan.read_text(encoding="utf-8")), actual)
    if args.mode == "verify":
        print(actual)
    else:
        dispatch(args.repo, args.ref, args.run_id, args.source_sha, args.artifact_id, args.digest,
                 args.candidate_count, args.shard_index, args.shard_total, args.release_packages)
        print(f"Publisher dispatch acknowledged for {actual}")


if __name__ == "__main__":
    main()
