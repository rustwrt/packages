#!/usr/bin/env python3
"""Replace the verified collection only in the serialized final publisher.

Draft upload precedes any public mutation. The previous release is retained
under a temporary rollback tag until the new stable release is verified.
No source build, unrelated tag, release, or package version is modified.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import time
from pathlib import Path
from urllib.parse import quote

from candidate_count import candidate_evidence
from common import sha256_file
from direct_final import verify as verify_direct_final
from final_catchup import coverage, exact_inventory, list_packages, stable_snapshot
from publish_site_release import validate_staged
from publication_freshness import current_head

REPO = "rustwrt/packages"
SHA = re.compile(r"[0-9a-f]{40}")
ID = re.compile(r"[1-9][0-9]*")


class Github:
    def __init__(self, repo, *, ref_token=None):
        if repo != REPO:
            raise ValueError("collection rotation is restricted to rustwrt/packages")
        self.repo = repo
        self.ref_token = ref_token

    def api(self, endpoint, method="GET", fields=None, missing=False):
        cmd = ["gh", "api", "--method", method, f"repos/{self.repo}/{endpoint}"]
        for key, value in (fields or {}).items():
            cmd += ["-F" if isinstance(value, bool) else "-f",
                    f"{key}={str(value).lower() if isinstance(value, bool) else value}"]
        # Only ref mutations use the dedicated credential. Normal reads,
        # release uploads and other operations retain the default GITHUB_TOKEN.
        child_env = None
        if self.ref_token and ((method == "POST" and endpoint == "git/refs")
                               or (method == "DELETE" and endpoint.startswith("git/refs/tags/"))):
            child_env = {**os.environ, "GH_TOKEN": self.ref_token}
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=60, env=child_env)
        if result.returncode:
            if missing and "HTTP 404" in result.stderr:
                return None
            raise RuntimeError(f"GitHub {method} {endpoint} failed: {result.stderr[-300:]}")
        return json.loads(result.stdout) if result.stdout.strip() else None

    def release(self, release_id):
        return self.api(f"releases/{release_id}")

    def by_tag(self, tag):
        return self.api(f"releases/tags/{tag}", missing=True)

    def ref(self, tag):
        item = self.api(f"git/ref/tags/{tag}", missing=True)
        if item is None:
            return None
        if item["ref"] != f"refs/tags/{tag}" or item["object"]["type"] != "commit":
            raise RuntimeError("ref is not the expected lightweight commit tag")
        sha = item["object"]["sha"]
        if not SHA.fullmatch(sha):
            raise RuntimeError("invalid tag commit")
        return sha

    def wait_ref(self, tag, wanted, transitional):
        # GitHub can briefly return the previous ref after a successful write.
        # Poll reads only; never repeat a POST/DELETE on an ambiguous result.
        # Unexpected commits remain a hard conflict, not a retryable lag.
        for attempt in range(10):
            current = self.ref(tag)
            if current == wanted:
                return
            if current != transitional:
                raise RuntimeError("ref changed unexpectedly during verification")
            if attempt < 9:
                time.sleep(2)
        raise RuntimeError("ref did not converge within verification deadline")

    def create_ref(self, tag, sha):
        if self.ref(tag) is not None:
            raise RuntimeError(f"tag {tag} already exists")
        self.api("git/refs", "POST", {"ref": f"refs/tags/{tag}", "sha": sha})
        self.wait_ref(tag, sha, None)

    def delete_ref(self, tag, sha):
        if self.ref(tag) != sha:
            raise RuntimeError("ref changed before deletion")
        self.api(f"git/refs/tags/{tag}", "DELETE")
        self.wait_ref(tag, None, sha)

    def patch(self, release_id, fields):
        return self.api(f"releases/{release_id}", "PATCH", fields)

    def create_draft(self, tag, sha, title, body):
        return self.api("releases", "POST", {
            "tag_name": tag, "target_commitish": sha, "name": title,
            "body": body, "draft": True, "prerelease": False
        })

    def inventory(self, release_id):
        rows = []
        for page in range(1, 6):
            part = self.api(f"releases/{release_id}/assets?per_page=100&page={page}")
            rows.extend(part)
            if len(part) < 100:
                break
        else:
            raise RuntimeError("release inventory exceeded bounded scan")
        by_name = {item["name"]: item for item in rows}
        if len(by_name) != len(rows):
            raise RuntimeError("duplicate release asset")
        return by_name

    def upload(self, release_id, file):
        url = f"https://uploads.github.com/repos/{self.repo}/releases/{release_id}/assets?name={quote(file.name, safe='')}"
        proc = subprocess.run(
            ["gh", "api", "--method", "POST", url, "-H",
             "Content-Type: application/octet-stream", "--input", str(file)],
            capture_output=True, text=True, timeout=180)
        if proc.returncode:
            raise RuntimeError(f"draft asset upload failed: {file.name}")
        item = json.loads(proc.stdout)
        if not matches(item, file):
            raise RuntimeError(f"draft upload checksum mismatch: {file.name}")

    def download(self, tag, directory):
        subprocess.run(["gh", "release", "download", tag, "-R", self.repo,
                        "--dir", str(directory)], check=True, timeout=240)

    def delete_release(self, release_id, tag):
        rel = self.release(release_id)
        if rel["tag_name"] != tag or tag == "stable":
            raise RuntimeError("refusing to delete the active or changed release")
        self.api(f"releases/{release_id}", "DELETE")


def matches(item, file):
    return (item.get("name") == file.name and item.get("state") == "uploaded"
            and item.get("size") == file.stat().st_size
            and item.get("digest") == "sha256:" + sha256_file(file))


def verify_inventory(api, release_id, directory):
    remote = api.inventory(release_id)
    files = {f.name:f for f in directory.iterdir() if f.is_file()}
    if set(remote) != set(files) or not all(matches(remote[name], f) for name, f in files.items()):
        raise RuntimeError("complete release inventory or digest mismatch")


def rotate(api, previous, old, old_sha, source_sha, run, epoch, verify_source, mark_verified=lambda:None):
    # The exact stable download was fully verified before this call.
    old_id = old["id"]
    stage = f"stable-stage-{run}-{epoch}"
    backup = f"stable-rollback-{run}-{epoch}"
    marker = f"rustwrt-final-source: {source_sha} run: {run}"
    actual = api.by_tag("stable")
    if actual is None or actual["id"] != old_id or api.ref("stable") != old_sha:
        raise RuntimeError("stable identity changed before staging")
    verify_inventory(api, old_id, previous)
    if marker in (old.get("body") or "").splitlines() and old_sha == source_sha:
        print("Collection already rotated for this source run")
        return False
    if old.get("draft") or old.get("prerelease") or old.get("immutable"):
        raise RuntimeError("current stable cannot be safely rotated")
    if api.ref(stage) is not None or api.ref(backup) is not None:
        raise RuntimeError("temporary tag collision")
    body = "\n".join(line for line in (old.get("body") or "").splitlines()
                     if not line.startswith("rustwrt-final-source:"))
    draft = api.create_draft(stage, source_sha, old.get("name") or "stable",
                             body + "\n\n" + marker)
    new_id = draft["id"]
    if new_id == old_id or draft.get("tag_name") != stage or not draft.get("draft"):
        raise RuntimeError("unexpected draft identity")
    committed = False
    try:
        for file in sorted(previous.iterdir()):
            if file.is_file():
                api.upload(new_id, file)
        verify_inventory(api, new_id, previous)
        verify_source()
        # Recheck exact stable metadata/assets after all uploads.
        if api.by_tag("stable")["id"] != old_id or api.ref("stable") != old_sha:
            raise RuntimeError("stable changed during draft preparation")
        verify_inventory(api, old_id, previous)
        verify_source()
        api.create_ref(backup, old_sha)
        api.patch(old_id, {"tag_name": backup})
        if api.release(old_id)["tag_name"] != backup:
            raise RuntimeError("rollback release was not moved")
        # All bytes exist in both verified collections. Only now replace stable.
        api.delete_ref("stable", old_sha)
        api.create_ref("stable", source_sha)
        api.patch(new_id, {"tag_name":"stable", "target_commitish":source_sha,
                           "draft":False, "prerelease":False, "make_latest":"true"})
        active = api.by_tag("stable")
        if (not active or active["id"] != new_id or active.get("draft")
                or active.get("prerelease") or api.ref("stable") != source_sha):
            raise RuntimeError("replacement stable identity mismatch")
        verify_inventory(api, new_id, previous)
        committed = True
        mark_verified()
        # Cleanup is strictly post-verification. A cleanup failure never
        # invalidates or deletes the newly verified stable collection.
        api.delete_release(old_id, backup)
        api.delete_ref(backup, old_sha)
        if api.ref(stage) is not None:
            api.delete_ref(stage, source_sha)
        print("RECREATED stable", new_id, "with", len(api.inventory(new_id)), "assets")
        return True
    except Exception:
        if committed:
            print("::error::New stable verified; temporary cleanup incomplete")
            raise
        print("::warning::Stable switch failed; restoring previous verified collection")
        # Only touch the two known release IDs and exact expected refs.
        new = api.release(new_id)
        if new["tag_name"] == "stable":
            api.patch(new_id, {"tag_name":stage, "draft":True})
        elif new["tag_name"] != stage:
            raise RuntimeError("draft identity changed; refusing ambiguous rollback")
        prior = api.release(old_id)
        if prior["tag_name"] not in ("stable", backup):
            raise RuntimeError("previous release identity changed; refusing rollback")
        current = api.ref("stable")
        if current not in (None, old_sha, source_sha):
            raise RuntimeError("stable ref changed externally; refusing rollback")
        if current != old_sha:
            if current is not None:
                api.delete_ref("stable", current)
            api.create_ref("stable", old_sha)
        if prior["tag_name"] == backup:
            api.patch(old_id, {"tag_name":"stable", "target_commitish":old_sha,
                               "draft":False, "prerelease":False, "make_latest":"true"})
        if api.by_tag("stable")["id"] != old_id or api.ref("stable") != old_sha:
            raise RuntimeError("previous stable identity restoration failed")
        verify_inventory(api, old_id, previous)
        # A failed stage is private and does not affect production. Clean
        # only the specific known staging release and its exact refs.
        api.delete_release(new_id, stage)
        for tag, sha in ((stage, source_sha), (backup, old_sha)):
            if api.ref(tag) is not None:
                api.delete_ref(tag, sha)
        print("ROLLBACK previous stable collection verified")
        raise


def run(args):
    if args.repo != REPO or not SHA.fullmatch(args.source_sha) or not ID.fullmatch(args.source_run):
        raise ValueError("invalid rotation source")
    # Remove from the process environment before any child processes start;
    # pass the credential only to the narrowly scoped ref-mutation API call.
    ref_token = os.environ.pop("ROTATION_REF_TOKEN", None)
    if os.environ.get("GITHUB_ACTIONS") == "true" and not ref_token:
        raise RuntimeError("STABLE_ROTATION_TOKEN is required for automatic tag rotation; existing stable is unchanged")
    api = Github(args.repo, ref_token=ref_token)

    direct = getattr(args, "direct_final", False)
    if direct:
        # This is a reusable job inside the source workflow, so that source
        # cannot be terminal yet. Require exact own-run context, verified
        # ownership/plan and every prerequisite and matrix job successful.
        verify_direct_final(args.repo, args.source_run, args.source_sha)
    else:
        for _ in range(18):
            source = api.api(f"actions/runs/{args.source_run}")
            if (source["head_sha"] != args.source_sha or source["head_branch"] != "main"
                    or source["event"] not in ("push", "workflow_dispatch")
                    or source["path"] != ".github/workflows/build-packages.yml"):
                raise RuntimeError("rotation source is not the verified main build")
            if source["status"] == "completed":
                if source["conclusion"] != "success":
                    raise RuntimeError("source build did not succeed")
                break
            time.sleep(5)
        else:
            raise RuntimeError("source build completion not confirmed")
    if current_head(args.repo) != args.source_sha:
        print("Skip stale rotation: newer main commit exists")
        return False
    result = candidate_evidence(args.repo, args.source_run)
    if result is None:
        raise RuntimeError("could not prove complete source artifacts")
    plan, records, shards, seen = result
    if set(seen) != {"package-"+s for s in shards}:
        raise RuntimeError("rotation requires every completed planned shard")
    if not records:
        if direct:
            print("Verified complete source contains no package binaries; no rotation")
            return False
        raise RuntimeError("rotation requires verified new package records")
    checked = list_packages(args.repo, args.source_run, args.source_sha)
    if exact_inventory(checked) != exact_inventory(seen):
        raise RuntimeError("source artifact inventory changed")
    manifest, assets = stable_snapshot(args.repo)
    if not coverage(plan, records, manifest, assets):
        raise RuntimeError("not every verified new output is present in stable")
    old = api.by_tag("stable")
    old_sha = api.ref("stable")
    if not old or not old_sha:
        raise RuntimeError("existing stable release/tag unavailable")
    args.work.mkdir(parents=True, exist_ok=False)
    api.download("stable", args.work)
    local, _ = validate_staged(args.work)
    if local != manifest:
        raise RuntimeError("stable manifest changed during download")
    verify_inventory(api, old["id"], args.work)
    def verify_source():
        if current_head(args.repo) != args.source_sha:
            raise RuntimeError("newer main detected before stable cutover")
        check = list_packages(args.repo, args.source_run, args.source_sha)
        if exact_inventory(check) != exact_inventory(seen):
            raise RuntimeError("source artifact set changed before cutover")
    epoch = os.environ.get("GITHUB_RUN_ID", "")
    if not ID.fullmatch(epoch):
        raise ValueError("rotation requires a real serialized publisher run ID")
    def mark_verified():
        with args.github_output.open("a", encoding="utf-8") as out:
            out.write("rotated=true\n")
    return rotate(api, args.work, old, old_sha, args.source_sha,
                  args.source_run, epoch, verify_source, mark_verified)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True)
    parser.add_argument("--source-run", required=True)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--direct-final", action="store_true", help="verify this runner is the source final job")
    parser.add_argument("--github-output", type=Path, required=True)
    args = parser.parse_args()
    rotated = run(args)
    if not rotated:
        with args.github_output.open("a", encoding="utf-8") as out:
            out.write("rotated=false\n")


if __name__ == "__main__":
    main()
