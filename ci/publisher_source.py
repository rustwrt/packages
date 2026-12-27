#!/usr/bin/env python3
"""Verify source-run identity independently of its mutable display title."""
from __future__ import annotations

import argparse
import json
import re
import time

from candidate_count import get_api, MAX_METADATA_BYTES

REPO = "rustwrt/packages"
WORKFLOW = ".github/workflows/build-packages.yml"


def verify(repo, run_id, source_sha, fetch=get_api):
    if repo != REPO or not re.fullmatch(r"[1-9][0-9]*", run_id) or not re.fullmatch(r"[0-9a-f]{40}", source_sha):
        raise ValueError("invalid source identity inputs")
    deadline = time.monotonic() + 30

    def api(path):
        return json.loads(fetch(f"repos/{repo}/{path}", deadline, limit=MAX_METADATA_BYTES))

    run = api(f"actions/runs/{run_id}")
    workflow = api("actions/workflows/build-packages.yml")
    workflow_id = workflow.get("id")
    if (type(workflow_id) is not int or workflow_id <= 0
            or workflow.get("path") != WORKFLOW
            or type(run.get("workflow_id")) is not int or run["workflow_id"] != workflow_id
            or type(run.get("id")) is not int or run["id"] != int(run_id)
            or run.get("path") not in (WORKFLOW, WORKFLOW + "@refs/heads/main", WORKFLOW + "@main")
            or (run.get("repository") or {}).get("full_name") != repo
            or (run.get("head_repository") or {}).get("full_name") != repo
            or run.get("head_branch") != "main" or run.get("head_sha") != source_sha
            or run.get("event") not in ("push", "workflow_dispatch")):
        raise ValueError("untrusted source build workflow identity")
    # A shard can publish before the entire source run completes.
    # The caller separately verifies ancestry, scope, artifacts and freshness.


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--source-sha", required=True)
    args = parser.parse_args()
    verify(args.repo, args.run_id, args.source_sha)
    print("Verified source build workflow identity", flush=True)


if __name__ == "__main__":
    main()
