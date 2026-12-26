#!/usr/bin/env python3
"""Transactionally publish only package binaries and package-feed.json."""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
from pathlib import Path

from common import load_json, sha256_file

PUBLIC_NAME = re.compile(
    r"^[A-Za-z0-9][A-Za-z0-9+_.-]*_[A-Za-z0-9][A-Za-z0-9_.+~-]*_"
    r"[A-Za-z0-9][A-Za-z0-9_.+~-]*_openwrt-\d+\.\d+\.(?:ipk|apk)$"
)


def gh(*args: str, check: bool = True) -> str:
    process = subprocess.run(["gh", *args], text=True, capture_output=True)
    if process.returncode and check:
        raise RuntimeError(
            f"GitHub API failure: {list(args)}\n"
            f"{process.stderr[-600:]}\n{process.stdout[-600:]}"
        )
    return process.stdout


def assets(repo: str) -> tuple[int, dict[str, dict]]:
    release = json.loads(gh("api", f"repos/{repo}/releases/tags/stable"))
    release_id = int(release["id"])
    pages = json.loads(gh(
        "api", "--paginate", "--slurp",
        f"repos/{repo}/releases/{release_id}/assets?per_page=100",
    ))
    return release_id, {item["name"]: item for page in pages for item in page}


def upload(repo: str, file: Path, current: dict[str, dict], mutable: bool) -> None:
    expected = "sha256:" + sha256_file(file)
    existing = current.get(file.name)
    if (existing and existing.get("digest") == expected
            and existing["size"] == file.stat().st_size):
        return
    if existing and not mutable:
        raise ValueError(f"immutable asset collision: {file.name}")
    command = ["release", "upload", "stable", str(file), "--repo", repo]
    if existing:
        command.append("--clobber")
    gh(*command)
    current[file.name] = {
        "name": file.name,
        "size": file.stat().st_size,
        "digest": expected,
    }
    print("UPLOADED", file.name, flush=True)


def verify_inventory(repo: str, expected_directory: Path, exact: bool = False) -> None:
    _, remote = assets(repo)
    expected = {path.name: path for path in expected_directory.iterdir() if path.is_file()}
    for name, path in expected.items():
        item = remote.get(name)
        if not item or item["size"] != path.stat().st_size:
            raise RuntimeError(f"missing or incorrectly sized release file: {name}")
        if item.get("digest") and item["digest"] != "sha256:" + sha256_file(path):
            raise RuntimeError(f"release hash mismatch: {name}")
    if exact and set(remote) != set(expected):
        raise RuntimeError(f"release extra/missing files: {sorted(set(remote) ^ set(expected))[:20]}")


def validate_staged(staged: Path) -> tuple[dict, set[str]]:
    manifest = load_json(staged / "package-feed.json")
    if manifest.get("schema") != 2 or not isinstance(manifest.get("build_state"), dict):
        raise ValueError("package-feed.json must be schema 2 with embedded build_state")
    rows = manifest.get("packages", [])
    names = {str(row["name"]) for row in rows}
    if len(names) != len(rows):
        raise ValueError("duplicate package names in proposed manifest")
    if any(not PUBLIC_NAME.fullmatch(name) for name in names):
        raise ValueError("manifest contains a non-standard package filename")
    intended = names | {"package-feed.json"}
    disk = {path.name for path in staged.iterdir() if path.is_file()}
    if intended != disk:
        raise ValueError(f"unexpected staged files: {sorted(intended ^ disk)}")
    for row in rows:
        file = staged / row["name"]
        if file.stat().st_size != row["size"] or sha256_file(file) != row["sha256"]:
            raise ValueError(f"staged manifest checksum mismatch: {row['name']}")
    for entry in manifest["build_state"].get("entries", {}).values():
        if entry.get("status") == "built" and entry.get("assets", [None])[0] not in names:
            raise ValueError("built state points outside proposed release")
    return manifest, intended


def publish(repo: str, staged: Path, previous: Path,
            expected_manifest_digest: str, execute: bool, *, precommit=None) -> tuple[int, int]:
    manifest, intended = validate_staged(staged)
    names = intended - {"package-feed.json"}
    _release_id, remote = assets(repo)
    baseline = remote.get("package-feed.json")
    if not baseline or baseline.get("digest") != "sha256:" + expected_manifest_digest:
        raise RuntimeError("stable changed since snapshot; refusing concurrent overwrite")
    to_delete = sorted(set(remote) - intended)
    print(
        "PLAN", len(names), "packages", len(intended), "total assets",
        len(to_delete), "delete candidates", flush=True,
    )
    if not execute:
        for name in to_delete:
            print("DRY-DELETE", name)
        return len(names), len(to_delete)

    if precommit is not None:
        precommit()
    old_manifest = previous / "package-feed.json"
    if not old_manifest.is_file():
        raise RuntimeError("no previous package-feed.json backup")
    if sha256_file(old_manifest) != expected_manifest_digest:
        raise RuntimeError("previous manifest backup does not match stable snapshot")
    old_manifest_data = load_json(old_manifest)
    rollback_packages = {}
    for row in old_manifest_data.get("packages", []):
        if row["name"] not in remote:
            # Stale manifest row: asset already gone from stable, nothing to
            # roll back. site_release drops such rows from the new manifest.
            print("STALE-ROW", row["name"], flush=True)
            continue
        path = previous / row["name"]
        if not path.is_file() or sha256_file(path) != row["sha256"]:
            raise RuntimeError(f"rollback package missing or damaged: {row['name']}")
        rollback_packages[row["name"]] = (path, "sha256:" + row["sha256"])

    old_names = {row["name"] for row in old_manifest_data.get("packages", [])}
    for name in names:
        current = remote.get(name)
        path = staged / name
        if current and (
            current.get("digest") != "sha256:" + sha256_file(path)
            or current["size"] != path.stat().st_size
        ):
            if name in old_names:
                raise ValueError(f"package naming collision with live release: {name}")
            # Orphan from a crashed publish: uploaded but never referenced
            # by the manifest. Manifest is the source of truth, so retire
            # the orphan and upload the staged bytes instead of failing
            # every subsequent publish.
            print("RETIRE-ORPHAN", name, flush=True)
            gh("api", "--method", "DELETE",
               f"repos/{repo}/releases/assets/{current['id']}")
            del remote[name]

    manifest_path = staged / "package-feed.json"
    staged_digest = "sha256:" + sha256_file(manifest_path)
    manifest_attempted = False
    try:
        for file in sorted(staged.iterdir()):
            if file.is_file() and file.name != "package-feed.json":
                upload(repo, file, remote, mutable=False)
        # Re-check source freshness immediately before mutating the public
        # manifest. If the source changed during package upload, the old
        # manifest remains authoritative; next publisher can retire orphans.
        if precommit is not None:
            precommit()
        # clobber deletes the old asset before uploading its replacement.
        manifest_attempted = True
        upload(repo, manifest_path, remote, mutable=True)
        # Catch a source push racing the mutable manifest upload before any
        # old referenced asset is retired; the existing transaction rolls back.
        if precommit is not None:
            precommit()
        for name in to_delete:
            _, latest = assets(repo)
            item = latest.get(name)
            if item:
                gh("api", "--method", "DELETE",
                   f"repos/{repo}/releases/assets/{item['id']}")
                print("DELETED", name, flush=True)
        verify_inventory(repo, staged, exact=True)
        # Also close the cleanup window before notifying the downstream site.
        if precommit is not None:
            precommit()
        print("PACKAGE RELEASE VERIFIED", len(names), "packages", flush=True)
        return len(names), len(to_delete)
    except Exception:
        if not manifest_attempted:
            raise
        print("ERROR: attempting manifest and package rollback", flush=True)
        try:
            current_release_id, current = assets(repo)
            active = current.get("package-feed.json")
            if current_release_id != _release_id or (
                active and active.get("digest") not in {
                    baseline["digest"], staged_digest
                }
            ):
                raise RuntimeError("stable changed during publish; refusing rollback overwrite")
            for path, _ in rollback_packages.values():
                upload(repo, path, current, mutable=False)
            upload(repo, old_manifest, current, mutable=True)
            restored_release_id, restored = assets(repo)
            if restored_release_id != _release_id:
                raise RuntimeError("stable release changed before rollback verification")
            for path, digest in [(old_manifest, baseline["digest"]), *rollback_packages.values()]:
                item = restored.get(path.name)
                if not item or item.get("digest") != digest or item.get("size") != path.stat().st_size:
                    raise RuntimeError(f"rollback verification failed: {path.name}")
            print("ROLLBACK verified prior manifest and previously present package bytes", flush=True)
        except Exception as rollback_error:
            print("CRITICAL rollback could not complete", repr(rollback_error), flush=True)
        raise


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", "rustwrt/packages"))
    parser.add_argument("--staged", type=Path, required=True)
    parser.add_argument("--previous", type=Path, required=True)
    parser.add_argument("--expected-manifest-sha", required=True)
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--source-plan", type=Path)
    parser.add_argument("--source-sha")
    parser.add_argument("--github-output", type=Path)
    args = parser.parse_args()
    if bool(args.source_plan)!=bool(args.source_sha):
        parser.error("source plan and source SHA must be supplied together")
    precommit=None
    if args.source_plan:
        from publication_freshness import require_current_staged
        plan=load_json(args.source_plan)
        old=load_json(args.previous/"package-feed.json")
        staged_manifest=load_json(args.staged/"package-feed.json")
        precommit=lambda: require_current_staged(args.repo,Path.cwd(),args.source_sha,plan,old,staged_manifest)
    count, removed = publish(
        args.repo, args.staged, args.previous,
        args.expected_manifest_sha, args.execute, precommit=precommit,
    )
    if args.github_output:
        with args.github_output.open("a", encoding="utf-8") as stream:
            stream.write(f"package_count={count}\nretired_count={removed}\n")


if __name__ == "__main__":
    main()
