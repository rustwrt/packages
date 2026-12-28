#!/usr/bin/env python3
"""Authenticate an in-run final publisher without pretending its source is terminal."""
from __future__ import annotations

import argparse
from collections import Counter
import os
import time

from candidate_count import get_api
from publisher_trigger import SHA
from reconcile_publication import api, automatic_source, verified_plan


def verify(repo, run_id, source_sha, *, env=None, fetch=get_api, read=api,
           read_plan=verified_plan, verify_automatic=automatic_source):
    env = os.environ if env is None else env
    if (repo != "rustwrt/packages" or not run_id.isdecimal()
            or not SHA.fullmatch(source_sha)
            or env.get("GITHUB_REPOSITORY") != repo
            or env.get("GITHUB_RUN_ID") != run_id
            or env.get("GITHUB_SHA") != source_sha
            or env.get("GITHUB_REF_NAME") != "main"
            or env.get("GITHUB_JOB") not in ("publish", "publish-final")
            or env.get("GITHUB_EVENT_NAME") not in ("push", "workflow_dispatch")):
        raise ValueError("direct final publication is restricted to its own main build job")
    deadline = time.monotonic() + 40
    run = read(repo, f"actions/runs/{run_id}", deadline, fetch)
    if (str(run.get("id")) != run_id or run.get("head_sha") != source_sha
            or run.get("head_branch") != "main"
            or run.get("event") != env["GITHUB_EVENT_NAME"]
            or run.get("status") != "in_progress" or run.get("conclusion") not in (None, "")
            or (run.get("head_repository") or {}).get("full_name") != repo
            or str(run.get("path", "")).split("@", 1)[0] != ".github/workflows/build-packages.yml"):
        raise ValueError("untrusted direct-final source identity")
    plan = read_plan(repo, run_id, source_sha, deadline, fetch)
    if run["event"] == "push" and (not plan.get("ownership")
            or not verify_automatic(repo, run, plan, deadline, fetch)):
        raise ValueError("missing automatic push ownership")
    matrix = plan["matrix"]["include"]
    if not isinstance(matrix, list) or not matrix:
        raise ValueError("no planned build jobs")
    names = [item["display_name"] for item in matrix]
    ids = [item["id"] for item in matrix]
    if (len(set(ids)) != len(ids) or
            any(not isinstance(n, str) or not n.startswith("Build ") for n in names)):
        raise ValueError("invalid planned build matrix")
    expected = Counter(names)
    jobs = []
    for page in range(1, 4):
        rows = read(repo, f"actions/runs/{run_id}/jobs?filter=latest&per_page=100&page={page}", deadline, fetch)["jobs"]
        if not isinstance(rows, list) or len(rows) > 100:
            raise ValueError("invalid job inventory")
        jobs.extend(rows)
        if len(rows) < 100:
            break
    else:
        raise ValueError("job inventory exceeds bound")
    build = [j for j in jobs if str(j.get("name", "")).startswith("Build ")]
    if Counter(j["name"] for j in build) != expected:
        raise ValueError("actual build jobs do not match planned shards")
    prerequisites = [j for j in jobs if j.get("name") in ("preflight", "plan")]
    if Counter(j["name"] for j in prerequisites) != Counter(("preflight", "plan")):
        raise ValueError("missing prerequisite jobs")
    if any(j.get("status") != "completed" or j.get("conclusion") != "success"
           for j in build + prerequisites):
        raise ValueError("not every prerequisite and build shard succeeded")
    return plan


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--repo", required=True)
    p.add_argument("--run", required=True)
    p.add_argument("--source-sha", required=True)
    args = p.parse_args()
    verify(args.repo, args.run, args.source_sha)
    print("Verified direct final source, exact plan and successful build matrix")


if __name__ == "__main__":
    main()
