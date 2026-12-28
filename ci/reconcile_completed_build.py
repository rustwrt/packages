#!/usr/bin/env python3
"""Reconcile the exact successful automatic main build before final rotation.
Manual publish and failed-source recovery retain their existing separate gates.
No package or release mutation here: the serialized publisher rechecks coverage.
"""
from __future__ import annotations

import argparse
import time

from candidate_count import get_api
from final_catchup import final_action
from publication_freshness import current_head, planned_targets
from publisher_trigger import SHA
from reconcile_publication import api, automatic_source, verified_plan


def reconcile(repo, run_id, source_sha, *, fetch=get_api,
              read_run=api, read_plan=verified_plan, verify_automatic=automatic_source,
              head=current_head, action=final_action):
    if repo != "rustwrt/packages" or not run_id.isdecimal() or not SHA.fullmatch(source_sha):
        raise ValueError("invalid completed source identity")
    deadline=time.monotonic()+40
    run=read_run(repo,f"actions/runs/{run_id}",deadline,fetch)
    if (str(run.get("id"))!=run_id or run.get("head_sha")!=source_sha
            or run.get("head_branch")!="main" or run.get("event")!="push"
            or run.get("status")!="completed" or run.get("conclusion")!="success"
            or (run.get("head_repository") or {}).get("full_name")!=repo
            or str(run.get("path","")).split("@",1)[0]!=".github/workflows/build-packages.yml"):
        raise ValueError("untrusted or non-successful automatic source")
    if head(repo,fetch)!=source_sha:
        print("Source no longer main; no collection rotation")
        return "stale"
    plan=read_plan(repo,run_id,source_sha,deadline,fetch)
    if not plan.get("ownership") or not verify_automatic(repo,run,plan,deadline,fetch):
        raise ValueError("missing exact automatic push ownership")
    matrix=plan["matrix"]["include"]
    if not isinstance(matrix,list):
        raise ValueError("invalid source matrix")
    if not matrix:
        print("Completed source planned no package builds; no collection rotation")
        return "empty"
    ids=[item["id"] for item in matrix]
    if len(set(ids))!=len(ids) or not planned_targets(plan):
        raise ValueError("invalid or empty planned package targets")
    if head(repo,fetch)!=source_sha:
        print("Main changed during reconciliation; no collection rotation")
        return "stale"
    # Final action first reconciles exact artifacts/coverage; the publisher
    # catches up eligible missing assets and rotates only after full coverage.
    return action(repo,run_id,source_sha,"main","",
                  expect_artifacts=True,rotate_stable=True)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--repo",required=True)
    parser.add_argument("--run",required=True)
    parser.add_argument("--source-sha",required=True)
    args=parser.parse_args()
    reconcile(args.repo,args.run,args.source_sha)


if __name__=="__main__":
    main()
