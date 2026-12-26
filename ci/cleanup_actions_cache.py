#!/usr/bin/env python3
"""Conservative repository Actions cache maintenance. Never removes default-ref caches.

The GitHub cache API has no atomic compare-and-delete or build lease. Check all
nonterminal workflow runs immediately before each exact-ID DELETE; this is a
best-effort race barrier, not a lock against a newly dispatched workflow.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import time
from urllib.parse import quote

from candidate_count import read_bounded, MAX_METADATA_BYTES

REPOSITORY = "rustwrt/packages"
GIB = 1024 ** 3
DEFAULT_CAPACITY_BYTES = 10 * GIB
HIGH_PERCENT = 90
LOW_PERCENT = 85
MAX_PAGES = 20
PAGE_SIZE = 100
DEADLINE_SECONDS = 600
ACTIVE_STATES = ("queued", "in_progress", "requested", "waiting", "pending")
# Exact formats written by current and legacy RustWRT build workflows.
SHA = r"[a-f0-9]{64}"
NIGHTLY = r"nightly-[0-9]{4}-[0-9]{2}-[0-9]{2}"
ENTRY = r"(?:apk|ipk)-[0-9]+-[0-9]+\.[0-9]+\.[0-9]+-[A-Za-z0-9_.-]+-[a-f0-9]{10}(?:-part-[a-f0-9]{12})?"
SHARD = rf"sdk-{ENTRY}(?:-{ENTRY})*"
CACHE_KEY = re.compile(
    rf"rustwrt-(?:(?:input-v3|pristine-v2)-Linux-{SHA}-{SHA}"
    rf"|v2-Linux-{SHARD}-{SHA}"
    rf"|cargo-v2-Linux-{SHA}-{NIGHTLY}-{SHA}"
    rf"|cargo-v1-Linux-{SHARD}-{NIGHTLY}-{SHA}"
    rf"|build-v[12]-Linux-{SHARD})-([1-9][0-9]*)"
)
STALE = dt.timedelta(days=7)


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError("invalid cache timestamp")
    parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("cache timestamp has no timezone")
    return parsed


def cache_record(row):
    fields = ("id", "key", "ref", "version", "size_in_bytes", "created_at", "last_accessed_at")
    result = {k: row[k] for k in fields}
    if type(result["id"]) is not int or result["id"] <= 0:
        raise ValueError("invalid cache ID")
    if type(result["size_in_bytes"]) is not int or result["size_in_bytes"] < 0:
        raise ValueError("invalid cache size")
    for field in ("key", "ref", "version"):
        if not isinstance(result[field], str) or not result[field]:
            raise ValueError("invalid cache identity")
    for field in ("created_at", "last_accessed_at"):
        timestamp(result[field])
    return result


def get_api(path, deadline, *, limit):
    return read_bounded(["gh", "api", "--method", "GET", path],
                        min(deadline, time.monotonic() + 30), limit)


class Github:
    def __init__(self, repo, deadline, fetch=get_api, delete=None):
        if repo != REPOSITORY:
            raise ValueError("unexpected repository")
        self.repo, self.deadline, self.fetch = repo, deadline, fetch
        self.delete_api = delete or self._delete

    def api(self, path):
        return json.loads(self.fetch(f"repos/{self.repo}/{path}", self.deadline,
                                     limit=MAX_METADATA_BYTES))

    def inventory(self, verify_usage=False):
        """Full paginated inventory, no partial plan after error/ambiguity."""
        result = {}
        expected = None
        for page in range(1, MAX_PAGES + 1):
            response = self.api(f"actions/caches?per_page={PAGE_SIZE}&page={page}&sort=created_at&direction=asc")
            count, rows = response["total_count"], response["actions_caches"]
            if type(count) is not int or count < 0 or count > MAX_PAGES * PAGE_SIZE:
                raise ValueError("cache inventory count exceeds bound")
            if expected is None:
                expected = count
            if expected != count or not isinstance(rows, list) or len(rows) > PAGE_SIZE:
                raise ValueError("cache inventory changed or invalid")
            for row in rows:
                record = cache_record(row)
                if record["id"] in result:
                    raise ValueError("duplicate cache inventory ID")
                result[record["id"]] = record
            if len(rows) < PAGE_SIZE or len(result) == expected:
                if len(result) != expected:
                    raise ValueError("incomplete cache inventory")
                if verify_usage:
                    usage = self.api("actions/cache/usage")
                    used = usage["active_caches_size_in_bytes"]
                    actual_count = usage["active_caches_count"]
                    if (type(used) is not int or type(actual_count) is not int or
                            used != sum(row["size_in_bytes"] for row in result.values()) or actual_count != expected):
                        raise ValueError("cache usage/inventory mismatch")
                return result
        raise ValueError("cache inventory exceeded page bound")

    def branches(self):
        refs = set()
        for page in range(1, MAX_PAGES + 1):
            rows = self.api(f"branches?per_page={PAGE_SIZE}&page={page}")
            if not isinstance(rows, list) or len(rows) > PAGE_SIZE:
                raise ValueError("invalid branch inventory")
            for row in rows:
                name = row["name"]
                if not isinstance(name, str) or not name or name in refs:
                    raise ValueError("invalid or duplicate branch")
                refs.add(name)
            if len(rows) < PAGE_SIZE:
                return refs
        raise ValueError("branch inventory exceeded page bound")

    def absent_ref(self, branch):
        # Matching-refs gives 200/[] for absence; do not equate arbitrary
        # 404/auth/network errors with deleted branches. Even a prefix match
        # is conservatively protected rather than assuming exact absence.
        rows = self.api("git/matching-refs/heads/" + quote(branch, safe=""))
        if not isinstance(rows, list) or len(rows) > 100:
            raise ValueError("invalid matching-ref inventory")
        return not rows

    def default_branch(self):
        # Root repository endpoint (no slash after repo name).
        data = json.loads(self.fetch(f"repos/{self.repo}", self.deadline, limit=MAX_METADATA_BYTES))
        name = data["default_branch"]
        if data["full_name"] != self.repo or not isinstance(name, str) or not name:
            raise ValueError("invalid repository/default branch")
        return name

    def active(self, own_run):
        """Check any other workflow, including non-build ones, conservatively."""
        for status in ACTIVE_STATES:
            response = self.api(f"actions/runs?status={status}&per_page=100")
            count, rows = response["total_count"], response["workflow_runs"]
            if type(count) is not int or count < 0 or not isinstance(rows, list) or len(rows) > 100:
                raise ValueError("invalid workflow inventory")
            if count > len(rows):
                return True  # incomplete active listing cannot prove safe absence
            if count != len(rows):
                raise ValueError("invalid workflow count")
            for row in rows:
                other = row["id"]
                if type(other) is not int or other <= 0:
                    raise ValueError("invalid workflow ID")
                if row["status"] != status:
                    raise ValueError("workflow inventory changed")
                if other != own_run:
                    return True
        return False

    def cleanup_owner(self, run, branch):
        data = self.api(f"actions/runs/{run}")
        return (data["id"] == run and data["head_branch"] == branch
                and data["status"] == "in_progress"
                and data["event"] in ("schedule", "workflow_dispatch")
                and data["path"] == ".github/workflows/cleanup-actions-cache.yml"
                and (data.get("head_repository") or {}).get("full_name") == self.repo)

    def completed_owner(self, run, branch):
        data = self.api(f"actions/runs/{run}")
        # Exact branch and completed source identity; unknown/expired run
        # metadata is not deletion authorization.
        return (data["id"] == run and data["head_branch"] == branch
                and data["status"] == "completed"
                and data["path"] == ".github/workflows/build-packages.yml"
                and (data.get("head_repository") or {}).get("full_name") == self.repo)

    def _delete(self, cache_id):
        # No key/ref wildcard. Never retry a failed/uncertain mutation.
        response = read_bounded(["gh", "api", "--include", "--method", "DELETE",
                                 f"repos/{self.repo}/actions/caches/{cache_id}"],
                                min(self.deadline, time.monotonic() + 30), MAX_METADATA_BYTES)
        if not response.splitlines() or not re.fullmatch(rb"HTTP/[^ ]+ 204(?: .*)?", response.splitlines()[0]):
            raise ValueError("cache DELETE did not confirm HTTP 204")

    def delete(self, cache_id):
        if type(cache_id) is not int or cache_id <= 0:
            raise ValueError("invalid deletion ID")
        self.delete_api(cache_id)


def make_plan(inventory, branches, default, now, capacity=DEFAULT_CAPACITY_BYTES, owner=None):
    if default not in branches:
        raise ValueError("default branch missing from inventory")
    used = sum(row["size_in_bytes"] for row in inventory.values())
    high = capacity * HIGH_PERCENT // 100
    low = capacity * LOW_PERCENT // 100
    if used < high:
        return used, []
    candidates = []
    for row in inventory.values():
        ref = row["ref"]
        if not ref.startswith("refs/heads/") or ref in {f"refs/heads/{default}", "refs/heads/main"}:
            continue  # never default branch, tag, PR merge ref or unknown scope
        if not CACHE_KEY.fullmatch(row["key"]):
            continue
        # Only expired, demonstrably deleted branches; existing branches protected.
        # Access or creation after cutoff prevents deleting newly used caches.
        branch = ref.removeprefix("refs/heads/")
        age = now - max(timestamp(row["last_accessed_at"]), timestamp(row["created_at"]))
        if age < dt.timedelta(0):
            continue
        if branch in branches or age <= STALE:
            continue
        reason, priority = "deleted-branch", 0
        if owner is not None and not owner(int(CACHE_KEY.fullmatch(row["key"])[1]), branch):
            continue
        candidates.append((priority, timestamp(row["last_accessed_at"]),
                           timestamp(row["created_at"]), -row["size_in_bytes"],
                           row["id"], reason, row))
    selected = []
    for *_, reason, row in sorted(candidates):
        if used - sum(item["size_in_bytes"] for item in selected) <= low:
            break
        if row["size_in_bytes"]:
            selected.append({**row, "reason": reason})
    return used, selected


def cleanup(github, own_run, ref, apply=False, now=None, capacity=DEFAULT_CAPACITY_BYTES,
            emit=print):
    if type(own_run) is not int or own_run <= 0 or capacity <= 0:
        raise ValueError("invalid cleanup run/capacity")
    now = now or dt.datetime.now(dt.timezone.utc)
    default = github.default_branch()
    if ref != f"refs/heads/{default}":
        raise ValueError("cleanup must run from default branch")
    if apply and not github.cleanup_owner(own_run, default):
        raise ValueError("cleanup workflow identity not verified")
    # Another workflow may be writing cache entries now, and the aggregate
    # usage metric has a documented refresh delay. Avoid even attempting an
    # inventory reconciliation in this expected active-build case.
    if github.active(own_run):
        report = {"mode": "apply" if apply else "dry-run",
                  "active_other_workflows": True, "status": "skipped_active",
                  "planned_bytes": 0, "candidates": []}
        emit(json.dumps(report, sort_keys=True))
        return report
    branches = github.branches()
    inventory = github.inventory(verify_usage=True)
    owner_results = {}
    def verified_owner(run, branch):
        if (run, branch) not in owner_results:
            owner_results[run, branch] = github.absent_ref(branch) and github.completed_owner(run, branch)
        return owner_results[run, branch]
    used, selected = make_plan(inventory, branches, default, now, capacity, verified_owner)
    active = github.active(own_run)
    planned_bytes = sum(row["size_in_bytes"] for row in selected)
    report = {"usage_bytes": used, "capacity_bytes": capacity,
              "capacity_basis": "fixed standard free-policy cap (not a verified billing setting)",
              "high_water_bytes": capacity * HIGH_PERCENT // 100,
              "low_water_bytes": capacity * LOW_PERCENT // 100,
              "target_met_by_plan": used - planned_bytes <= capacity * LOW_PERCENT // 100,
              "active_other_workflows": active,
              "planned_bytes": planned_bytes, "candidates": selected,
              "mode": "apply" if apply else "dry-run"}
    emit(json.dumps(report, sort_keys=True))
    if not apply or active or not selected:
        return report
    for candidate in selected:
        # Revalidate complete inventory and branch membership. Stop on any
        # drift rather than recomputing broader destructive scope.
        if github.default_branch() != default or github.branches() != branches:
            raise ValueError("repository branch inventory changed; stopped")
        current = github.inventory()
        if current != inventory:
            raise ValueError("cache inventory changed; stopped")
        row = current.get(candidate["id"])
        if row != {k: v for k, v in candidate.items() if k != "reason"}:
            raise ValueError("cache identity drift; stopped")
        branch = row["ref"].removeprefix("refs/heads/")
        if not github.absent_ref(branch) or not github.completed_owner(
                int(CACHE_KEY.fullmatch(row["key"])[1]), branch):
            raise ValueError("cache owner run changed; stopped")
        # Last possible check immediately before exact ID mutation.
        if github.active(own_run):
            emit("Other workflow became active; stopped without further deletion")
            break
        try:
            github.delete(candidate["id"])
        except Exception:
            # Mutation may have reached GitHub. Never retry; try to observe
            # the outcome for reporting, then stop.
            try:
                present = candidate["id"] in github.inventory()
                emit(f"Uncertain DELETE; exact cache ID {candidate['id']} "
                     f"{'still present' if present else 'absent'}; stopped")
            finally:
                raise
        del inventory[candidate["id"]]
        # No further deletion until API reports exact absence, complete
        # remaining inventory. The separate usage API refreshes about every
        # five minutes; do not use lagged totals for further deletions.
        # Listing lag/error stops safely.
        if github.inventory() != inventory:
            raise ValueError("deletion not yet confirmed or inventory changed; stopped")
        emit(f"Verified deleted exact cache ID {candidate['id']} ({candidate['size_in_bytes']} bytes)")
    remaining = sum(row["size_in_bytes"] for row in inventory.values())
    emit(json.dumps({"last_verified_inventory_bytes": remaining,
                     "target_met": remaining <= capacity * LOW_PERCENT // 100}))
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--run", type=int, required=True)
    parser.add_argument("--ref", required=True)
    parser.add_argument("--execute", action="store_true")
    args = parser.parse_args()
    github = Github(args.repo, time.monotonic() + DEADLINE_SECONDS)
    cleanup(github, args.run, args.ref, args.execute)


if __name__ == "__main__":
    main()
