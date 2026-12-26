#!/usr/bin/env python3
"""Verified source-plan ownership for overlapping automatic CI builds.

Active work or dispatch acknowledgement is not published state: this stage
does not defer identical active targets. Only an older automatic run with
*all* scheduled targets replaced can
be cancelled; mixed, explicit and old-schema plans are never cancelled.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import time
from pathlib import Path
from candidate_count import get_api, read_bounded, safe_zip, file_json, MAX_METADATA_BYTES, MAX_ZIP_BYTES

REPO = "rustwrt/packages"
WORKFLOW = ".github/workflows/build-packages.yml"
SHA = re.compile(r"[0-9a-f]{64}")
COMMIT = re.compile(r"[0-9a-f]{40}")
ACTIVE = ("queued","in_progress","requested","waiting","pending")
SCHEMA = 1


def targets(plan):
    """Return exact scheduled identities after checking plan consistency."""
    expected, reused = plan["expected"], plan["reused"]
    deferred = plan.get("deferred", {})
    seen = {}
    shard_ids = set()
    for shard in plan["matrix"]["include"]:
        if shard["id"] in shard_ids:
            raise ValueError("duplicate shard")
        shard_ids.add(shard["id"])
        for entry in shard["entries"]:
            for package in entry["packages"]:
                key = package["state_key"]
                record = expected[key]
                if (key in seen or key in reused or key in deferred or
                        not SHA.fullmatch(record["fingerprint"]) or
                        package["name"] != record["package"] or
                        package["fingerprint"] != record["fingerprint"] or
                        package["published_architecture"] != record["architecture"] or
                        any(entry[field] != record[field] for field in
                            ("track","firmware","manager","format","sdk_sha256","abi_family"))):
                    raise ValueError("inconsistent scheduled target")
                seen[key] = record
    for key, owner in deferred.items():
        if key in reused or owner["fingerprint"] != expected[key]["fingerprint"]:
            raise ValueError("invalid deferred target identity")
    return seen


def fully_superseded(old, successor):
    previous = targets(old)
    replacement = targets(successor)
    # Unknown/deferred/mixed work is never physically cancelled.
    return bool(previous) and not old.get("deferred") and all(
        key in replacement and record["fingerprint"] != replacement[key]["fingerprint"]
        and all(record.get(field) == replacement[key].get(field) for field in
                ("package","kind","track","firmware","manager","format","architecture",
                 "sdk_sha256","abi_family"))
        for key,record in previous.items()
    )


class Github:
    def __init__(self, repo, fetch=get_api):
        if repo != REPO:
            raise ValueError("unexpected repository")
        self.repo, self.fetch = repo, fetch
        self.deadline = time.monotonic() + 180

    def api(self, path, limit=MAX_METADATA_BYTES):
        return self.fetch(f"repos/{self.repo}/{path}", self.deadline, limit=limit)

    def json(self, path):
        return json.loads(self.api(path))

    def run(self, run_id):
        if type(run_id) is not int or run_id <= 0:
            raise ValueError("invalid run ID")
        run = self.json(f"actions/runs/{run_id}")
        if (run["id"] != run_id or run.get("path") != WORKFLOW
                or run.get("head_branch") != "main"
                or (run.get("head_repository") or {}).get("full_name") != self.repo
                or not COMMIT.fullmatch(run["head_sha"])
                or run.get("event") not in ("push","workflow_dispatch")
                or type(run.get("run_attempt")) is not int or run["run_attempt"]<=0):
            raise ValueError("untrusted source workflow")
        return run

    def artifacts(self, run_id):
        found = {}
        count = None
        for page in range(1,5):
            response = self.json(f"actions/runs/{run_id}/artifacts?per_page=100&page={page}")
            rows = response["artifacts"]
            if count is None: count = response["total_count"]
            if (type(count) is not int or count < 0 or count > 400
                    or response["total_count"] != count or len(rows)>100):
                raise ValueError("incomplete artifact inventory")
            for row in rows:
                if row["name"] in found:
                    raise ValueError("duplicate artifact name")
                found[row["name"]] = row
            if len(rows)<100 or len(found)==count:
                if len(found)!=count: raise ValueError("artifact inventory count mismatch")
                return found
        raise ValueError("artifact inventory bound")

    def verified_json_artifact(self, meta, name):
        digest = meta["digest"]
        size = meta["size_in_bytes"]
        if (type(meta["id"]) is not int or meta["id"] <= 0
                or meta["expired"] is not False
                or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest)
                or type(size) is not int or not 0<size<=MAX_ZIP_BYTES):
            raise ValueError("invalid artifact identity")
        raw = self.api(f"actions/artifacts/{meta['id']}/zip", size)
        if len(raw)!=size or hashlib.sha256(raw).hexdigest()!=digest[7:]:
            raise ValueError("archive digest mismatch")
        with safe_zip(raw,self.deadline) as archive:
            return file_json(archive,name,self.deadline)

    def intent(self, run_id):
        run = self.run(run_id)
        if run["event"]!="push":
            return None
        meta=self.artifacts(run_id).get(f"build-intent-{run_id}")
        if not meta or meta["expired"]:return None
        intent=self.verified_json_artifact(meta,"intent.json")
        if (intent.get("schema")!=SCHEMA or intent.get("run_id")!=run_id
                or intent.get("source_sha")!=run["head_sha"]
                or intent.get("attempt")!=run["run_attempt"]
                or not COMMIT.fullmatch(intent.get("before_sha",""))
                or intent["before_sha"]=="0"*40):
            raise ValueError("unverified original push intent")
        return {**intent,"status":run["status"],"conclusion":run.get("conclusion")}

    def plan(self, run_id):
        run = self.run(run_id)
        artifacts = self.artifacts(run_id)
        meta = artifacts.get(f"build-plan-{run_id}")
        if not meta or meta["expired"]:
            return None
        plan=self.verified_json_artifact(meta,"plan.json")
        ownership=plan.get("ownership")
        if not ownership: return None  # legacy automatic runs never adopted/cancelled
        if (ownership.get("schema")!=SCHEMA or ownership.get("run_id")!=run_id
                or ownership.get("source_sha")!=run["head_sha"] or ownership.get("event")!=run["event"]
                or ownership.get("attempt")!=run["run_attempt"]
                or "explicit_packages" in plan["changed"] or "release_packages" in plan["changed"]
                or plan["full_rebuild"] is not False
                or (run["event"]=="workflow_dispatch" and not ownership.get("recovery_from"))):
            raise ValueError("plan ownership provenance mismatch")
        targets(plan)
        return {"run_id":run_id,"source_sha":run["head_sha"],"status":run["status"],
                "event":run["event"],"artifact_id":meta["id"],"artifact_digest":meta["digest"],
                "plan":plan,"artifacts":artifacts,"conclusion":run.get("conclusion")}

    def active_plans(self, own_id, head, root):
        ids = set()
        for status in ACTIVE:
            expected=None
            seen=set()
            for page in range(1,4):
                data=self.json(f"actions/workflows/build-packages.yml/runs?branch=main&status={status}&per_page=100&page={page}")
                rows=data["workflow_runs"];count=data["total_count"]
                if expected is None:expected=count
                if (type(count) is not int or count<0 or count>300 or count!=expected
                        or not isinstance(rows,list) or len(rows)>100):
                    raise ValueError("unbounded or changed active build inventory")
                for row in rows:
                    run_id=row["id"]
                    if type(run_id) is not int or run_id<=0 or run_id in seen or row["status"]!=status:
                        raise ValueError("invalid active build inventory")
                    seen.add(run_id)
                if len(rows)<100 or len(seen)==expected:
                    if len(seen)!=expected:raise ValueError("incomplete active build inventory")
                    ids.update(seen)
                    break
            else: raise ValueError("active build inventory exceeded bound")
        owners=[]
        for run_id in sorted(ids-{own_id}):
            try:
                record=self.plan(run_id)
                if (record and record["status"] in ACTIVE
                        and ancestor(root,record["source_sha"],head)):
                    owners.append(record)
            except Exception:
                # Uncertain owner is not a claim. Ordinary build remains safe.
                print(f"::notice::Active run {run_id} ownership not verified")
        return owners

    def write(self, command):
        return read_bounded(command, min(self.deadline, time.monotonic()+30), MAX_METADATA_BYTES)

    def cancel(self, run_id):
        self.write(["gh","api","--method","POST",f"repos/{self.repo}/actions/runs/{run_id}/cancel"])

    def recovery_exists(self, origin):
        title = f"Recover build {origin}"
        for page in range(1,11):
            data = self.json("actions/workflows/build-packages.yml/runs?branch=main"
                             f"&event=workflow_dispatch&per_page=100&page={page}")
            rows = data["workflow_runs"]
            if not isinstance(rows,list) or len(rows)>100:
                raise ValueError("invalid recovery inventory")
            for row in rows:
                if row.get("display_title")==title:
                    recovery=self.run(row["id"])
                    if recovery["event"]!="workflow_dispatch":
                        raise ValueError("unexpected recovery source event")
                    plan=self.plan(row["id"])
                    if plan and plan["plan"]["ownership"].get("recovery_from")==origin:
                        if recovery["status"]=="completed" and recovery.get("conclusion")!="success":
                            raise ValueError("Existing bounded recovery attempt failed")
                        return True
                    if recovery["status"] in ACTIVE and not plan:
                        # A pending exact title is a conservative wait, not
                        # proof of completed recovery. Its terminal event
                        # must verify intent or report an unresolved attempt.
                        return True
                    raise ValueError("Existing recovery attempt lacks verified origin plan")
            if len(rows)<100: return False
        raise ValueError("recovery inventory exceeded bound")

    def dispatch_recovery(self, origin):
        self.write(["gh","workflow","run","build-packages.yml","--repo",self.repo,
                    "--ref","main","-f",f"recover_from={origin}","-f","publish_stable=true",
                    "-f","cleanup=false"])

    def head(self):
        value=self.json("git/ref/heads/main")["object"]["sha"]
        if not COMMIT.fullmatch(value): raise ValueError("invalid current main")
        return value


def ancestor(root, old, new):
    if not COMMIT.fullmatch(old) or not COMMIT.fullmatch(new): return False
    return subprocess.run(["git","merge-base","--is-ancestor",old,new],cwd=root,
                          stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0


def desired_recovery(owner):
    """Recover only exact targets of the terminal run; never widen package scope.

    Complete uploaded shard archives are still candidates for the existing
    publisher. A failed/cancelled source may have no publication dispatch;
    a later recovery controller must handle those artifacts separately.
    """
    if owner["status"]!="completed" or owner["plan"]["ownership"].get("recovery_from"):
        return {}
    scheduled=targets(owner["plan"])
    if owner.get("conclusion")=="success":
        return {}
    return {key:record["fingerprint"] for key,record in scheduled.items()}


def supersede(github, run_id, head, root, artifact_id=None, artifact_digest=None,
              pause=time.sleep):
    if artifact_id is not None:
        artifact_digest="sha256:"+artifact_digest.removeprefix("sha256:")
        if artifact_id<=0 or not re.fullmatch(r"sha256:[0-9a-f]{64}",artifact_digest):
            raise ValueError("invalid successor upload identity")
    current=None
    for _ in range(5):
        try:
            current=github.plan(run_id)
        except Exception:
            if artifact_id is None:raise
        if current:break
        if artifact_id is None:break
        pause(3)
    if current and artifact_id is not None and (current["artifact_id"]!=artifact_id
            or current["artifact_digest"]!=artifact_digest):
        raise ValueError("successor plan upload identity mismatch")
    if (not current or current["event"]!="push" or current["source_sha"]!=head
            or github.head()!=head):
        return []
    cancelled=[]
    for old in github.active_plans(run_id,head,root):
        if (old["event"]!="push" or old["source_sha"]==head
                or not fully_superseded(old["plan"],current["plan"])):
            continue
        # Re-read exact immutable plan and source state immediately before
        # cancellation. Unknown/mixed/identical work must keep running.
        fresh=github.plan(old["run_id"])
        if (not fresh or fresh["status"] not in ACTIVE
                or fresh["artifact_id"]!=old["artifact_id"]
                or fresh["artifact_digest"]!=old["artifact_digest"]
                or fresh["source_sha"]!=old["source_sha"]
                or not fully_superseded(fresh["plan"],current["plan"])
                or github.head()!=head):
            continue
        github.cancel(old["run_id"])
        cancelled.append(old["run_id"])
        print(f"Requested cancellation of fully superseded run {old['run_id']}")
    return cancelled


def reconcile(github, origin_id, root=None):
    # Only exact terminal marked automatic plans may trigger recovery.
    # Build-only/scoped/manual and pre-schema sources remain untouched.
    owner=github.plan(origin_id)
    if not owner:
        # If planning itself failed, a verified immutable original push
        # intent still gives the exact Git diff. Unknown/legacy/manual runs
        # cannot be guessed. No recovery loops on a failed dispatch.
        run=github.run(origin_id)
        if run["event"]!="push":
            if re.fullmatch(r"Recover build [1-9][0-9]*",run.get("display_title","")):
                raise ValueError("Bounded recovery failed before plan upload; manual exact rerun required")
            print("No verified automatic ownership plan; manual/legacy source untouched")
            return False
        intent=github.intent(origin_id)
        if not intent or intent["status"]!="completed" or intent["conclusion"]=="success":
            raise ValueError("No verified original push plan/intent; exact rerun required")
        if github.recovery_exists(origin_id):return False
        github.dispatch_recovery(origin_id)
        print(f"Requested recovery of exact original push diff {origin_id}")
        return True
    if owner["status"]!="completed":
        raise ValueError("recovery origin is not terminal")
    if owner["plan"]["ownership"].get("recovery_from"):
        if owner.get("conclusion")!="success":
            raise ValueError("Bounded automatic recovery failed; source remains unresolved")
        return False
    missing=desired_recovery(owner)
    if (missing and owner.get("conclusion")=="cancelled" and root is not None
            and owner["event"]=="push"):
        try:
            head=github.head()
            for successor in github.active_plans(origin_id,head,root):
                if (successor["event"]=="push" and successor["source_sha"]==head
                        and ancestor(root,owner["source_sha"],head)
                        and fully_superseded(owner["plan"],successor["plan"])):
                    print("Cancelled historical source fully replaced by independently scheduled current plan")
                    return False
        except Exception:
            print("::notice::Supersession proof unavailable; ordinary current-scope recovery")
    if not missing:
        return False
    if github.recovery_exists(origin_id):
        print("Existing exact recovery dispatch found")
        return False
    # Recovery replans exact original state keys against current main, not
    # historical fingerprints. Already-published current entries are reused;
    # retired keys are explicit, and no unrelated scope is expanded. A failed
    # recovery is visible and is not retried endlessly.
    github.dispatch_recovery(origin_id)
    print(f"Requested exact recovery of source {origin_id}")
    return True


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest="action",required=True)
    cancel=sub.add_parser("supersede")
    cancel.add_argument("--repo",required=True)
    cancel.add_argument("--run",type=int,required=True)
    cancel.add_argument("--head",required=True)
    cancel.add_argument("--root",type=Path,required=True)
    cancel.add_argument("--artifact-id",type=int,required=True)
    cancel.add_argument("--artifact-digest",required=True)
    recover=sub.add_parser("reconcile")
    recover.add_argument("--repo",required=True)
    recover.add_argument("--run",type=int,required=True)
    args=parser.parse_args()
    github=Github(args.repo)
    if args.action=="supersede":
        try:
            supersede(github,args.run,args.head,args.root,args.artifact_id,args.artifact_digest)
        except Exception:
            # Cancellation is optional optimization; never hide/abort the
            # new build due to uncertain old-run state.
            print("::notice::Old ownership/cancel uncertain; successor continues")
    else:
        reconcile(github,args.run,Path.cwd())


if __name__=="__main__":
    main()
