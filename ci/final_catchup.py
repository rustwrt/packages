#!/usr/bin/env python3
"""Final source-run catch-up: exact stable coverage or a serialized retry.

No package is published here. Proof is optional and bounded; uncertainty
never suppresses an authorized catch-up. Inventory failures remain explicit.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import time

from candidate_count import candidate_evidence, get_api, read_bounded, MAX_METADATA_BYTES, MAX_JSON_BYTES
from publisher_trigger import verify_metadata, wait_visible, dispatch, REPO, SHA, NAME, DIGEST

MAX_PAGES = 3
DEADLINE = 40
# The final job has a five-minute timeout. Keep at least 120s for the
# existing visibility/dispatch budgets and 30s for runner overhead.
PROOF_BUDGET = 150
COVERAGE_WAIT = 90
COVERAGE_INTERVAL = 10


def bounded_deadline(deadline):
    own = time.monotonic() + DEADLINE
    return own if deadline is None else min(own, deadline)


def exact_inventory(items):
    return {name: (item["id"], item["digest"]) for name, item in items.items()}


def scoped_complete(plan, records):
    return not (plan.get("changed", {}).get("release_packages") or plan.get("release_packages")) or (
        set(records) == set(plan["expected"]) - set(plan.get("reused", {})))


def list_packages(repo, run_id, source_sha, fetch=get_api, *, deadline=None):
    if not REPO.fullmatch(repo) or not run_id.isdecimal() or not SHA.fullmatch(source_sha):
        raise ValueError("invalid source identity")
    deadline = bounded_deadline(deadline)
    artifacts = {}
    ids = set()
    for page in range(1, MAX_PAGES + 1):
        body = json.loads(fetch(f"repos/{repo}/actions/runs/{run_id}/artifacts?per_page=100&page={page}",
                                deadline, limit=MAX_METADATA_BYTES))
        items = body["artifacts"]
        if not isinstance(items, list) or len(items) > 100:
            raise ValueError("malformed source artifact inventory")
        for item in items:
            name, expired = item["name"], item["expired"]
            if not isinstance(name, str) or type(expired) is not bool:
                raise ValueError("malformed source artifact metadata")
            if not name.startswith("package-") or expired:
                continue
            if not NAME.fullmatch(name) or name in artifacts:
                raise ValueError("unexpected or duplicate source artifact name")
            aid = str(item["id"]); digest = item.get("digest", "")
            if not aid.isdecimal() or aid in ids or not DIGEST.fullmatch(digest):
                raise ValueError("invalid source artifact identity")
            verify_metadata(item, run_id, source_sha, aid, digest, name)
            ids.add(aid); artifacts[name] = item
        if len(items) < 100:
            return artifacts
    raise ValueError("source artifact inventory exceeded bounded pagination")


def stable_snapshot(repo, fetch=get_api, binary=read_bounded, *, deadline=None):
    deadline = bounded_deadline(deadline)
    release = json.loads(fetch(f"repos/{repo}/releases/tags/stable", deadline, limit=MAX_METADATA_BYTES))
    rid = str(release["id"])
    if not rid.isdecimal() or release.get("tag_name") != "stable":
        raise ValueError("unexpected stable release")
    assets = {}
    for page in range(1, MAX_PAGES + 1):
        rows = json.loads(fetch(f"repos/{repo}/releases/{rid}/assets?per_page=100&page={page}",
                                deadline, limit=MAX_METADATA_BYTES))
        if not isinstance(rows, list) or len(rows) > 100:
            raise ValueError("malformed stable asset inventory")
        for item in rows:
            name = item["name"]
            if name in assets:
                raise ValueError("duplicate stable asset")
            assets[name] = item
        if len(rows) < 100:
            break
    else:
        raise ValueError("stable assets exceeded bounded pagination")
    meta = assets["package-feed.json"]
    aid = str(meta["id"]); size = meta["size"]; digest = meta.get("digest", "")
    if (not aid.isdecimal() or type(size) is not int or not 0 < size <= MAX_JSON_BYTES
            or not digest.startswith("sha256:") or not DIGEST.fullmatch(digest)):
        raise ValueError("stable manifest metadata missing exact digest")
    raw = binary(["gh", "api", "-H", "Accept: application/octet-stream",
                  f"repos/{repo}/releases/assets/{aid}"], deadline, size)
    if len(raw) != size or "sha256:" + hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("stable manifest bytes do not match release digest")
    return json.loads(raw), assets


def coverage(plan, records, manifest, assets):
    # Scoped releases are atomic: only fully scheduled, built records can
    # prove a scoped release already landed. A standard run may have failed
    # shards; compare every verified completed binary, not planned guesses.
    if not scoped_complete(plan, records):
        return False
    rows = {item["name"]: item for item in manifest["packages"]}
    if len(rows) != len(manifest["packages"]):
        return False
    entries = manifest["build_state"]["entries"]
    for key, rec in records.items():
        state = entries.get(key, {})
        if (state.get("status") != "built"
                or state.get("fingerprint") != rec["fingerprint"]
                or state.get("size") != rec["size"] or state.get("sha256") != rec["sha256"]
                or state.get("package") != rec["name"] or state.get("format") != rec["format"]
                or state.get("architecture") != rec["published_architecture"]):
            return False
        names = state.get("assets", [])
        if len(names) != 1:
            return False
        name = names[0]; row = rows.get(name, {}); asset = assets.get(name, {})
        if (row.get("package") != rec["name"] or row.get("format") != rec["format"]
                or row.get("size") != rec["size"] or row.get("sha256") != rec["sha256"]
                or asset.get("size") != rec["size"]
                or asset.get("digest") != "sha256:" + rec["sha256"]):
            return False
    return True


def final_action(repo, run_id, source_sha, ref, scope, inventory=list_packages,
                 evidence=candidate_evidence, stable=stable_snapshot,
                 visible=wait_visible, send=dispatch, *, expect_artifacts=False, rotate_stable=False, pause=time.sleep, clock=time.monotonic):
    rotate_stable = rotate_stable and expect_artifacts and ref == "main"
    proof_deadline = clock() + PROOF_BUDGET
    artifacts = inventory(repo, run_id, source_sha)
    delayed = False
    if not artifacts and expect_artifacts:
        # Successful build shards always upload result metadata, including
        # unsupported-only results. An empty listing may reflect API lag.
        # Retry once; if recovered skip the optional proof to preserve the
        # final job's time budget. A still-empty successful build is an error.
        delayed = True
        pause(2)
        artifacts = inventory(repo, run_id, source_sha)
        if not artifacts:
            raise RuntimeError("successful build has no visible completed package artifacts after retry")
    if not artifacts:
        print("::notice::No successful package artifact; skipping final publication")
        return "empty"
    count = 0
    try:
        result = None if delayed else evidence(repo, run_id)
        if result is not None:
            plan, records, shard_ids, seen = result
            # Reject changed inventories between snapshots (for example a
            # rerun); a late artifact must not be hidden by a stale proof.
            planned_names = {"package-" + sid for sid in shard_ids}
            if (exact_inventory(artifacts) == exact_inventory(seen)
                    and (not expect_artifacts or set(artifacts) == planned_names)):
                count = len(records)
                if not records:
                    latest = inventory(repo, run_id, source_sha, deadline=proof_deadline)
                    if exact_inventory(artifacts) == exact_inventory(latest):
                        print("::notice::Verified completed artifacts contain no package binaries; skipping catch-up")
                        return "empty"
                    if latest:
                        artifacts = latest
                    count = 0
                    raise ValueError("inventory changed during empty coverage proof")
                # No reliable workflow_dispatch input correlation is exposed by
                # the run listing. Do not guess from titles or branch SHA.
                # A bounded, read-only stable poll allows an already-dispatched
                # shard publisher to finish; only exact coverage can suppress
                # the fallback. Partial scoped releases cannot prove coverage.
                if scoped_complete(plan, records):
                    deadline = min(proof_deadline, clock() + COVERAGE_WAIT)
                    for _ in range(1 + COVERAGE_WAIT // COVERAGE_INTERVAL):
                        if clock() >= deadline:
                            break
                        manifest, assets = stable(repo, deadline=deadline)
                        if clock() >= deadline:
                            break
                        if coverage(plan, records, manifest, assets):
                            # Recheck after waiting: a late source artifact or
                            # rerun must not be hidden by the old candidate set.
                            latest = inventory(repo, run_id, source_sha, deadline=deadline)
                            if clock() >= deadline:
                                break
                            if exact_inventory(artifacts) != exact_inventory(latest):
                                if latest:
                                    artifacts = latest
                                count = 0
                                print("::notice::Completed artifact inventory changed; dispatching final catch-up")
                                break
                            print(f"::notice::Final catch-up unnecessary: {count} verified candidate packages already stable")
                            if not rotate_stable:
                                return "covered"
                            print("::notice::All candidates stable; dispatching final collection rotation")
                            break
                        remaining = deadline - clock()
                        if remaining <= COVERAGE_INTERVAL:
                            break
                        print("::notice::Stable coverage incomplete; waiting briefly for shard publication")
                        pause(COVERAGE_INTERVAL)
    except Exception:
        # Dispatch fallback is the authority. An optional title/coverage proof
        # can never hide an otherwise authorized publication failure.
        print("::notice::Exact stable coverage proof unavailable; dispatching final catch-up")
    meta = max(artifacts.values(), key=lambda item: int(item["id"]))
    aid, digest, name = str(meta["id"]), meta["digest"], meta["name"]
    visible(repo, run_id, source_sha, aid, digest, name)
    options = {"catch_up": True}
    if rotate_stable and expect_artifacts and ref == "main":
        options["rotate_stable"] = True
    send(repo, ref, run_id, source_sha, aid, digest, str(count), "0", "0", scope, **options)
    return "dispatched"


def main():
    parser = argparse.ArgumentParser()
    for label in ("repo", "run-id", "source-sha", "ref"):
        parser.add_argument("--" + label, required=True)
    parser.add_argument("--release-packages", default="")
    parser.add_argument("--build-result", choices=("success", "failure", "cancelled", "skipped"), required=True)
    parser.add_argument("--rotate-stable", action="store_true")
    args = parser.parse_args()
    final_action(args.repo, args.run_id, args.source_sha, args.ref, args.release_packages,
                 expect_artifacts=args.build_result == "success",
                 rotate_stable=args.rotate_stable and args.build_result == "success")


if __name__ == "__main__":
    main()
