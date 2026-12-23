#!/usr/bin/env python3
"""Map a Git diff to changed packages and reverse local dependencies."""

from __future__ import annotations

import argparse
import subprocess
from pathlib import Path

from common import load_json, save_json
from resolve_build_matrix import BUILD_PIPELINE_INPUTS

# Rebuild every package only when a shared input can change package bytes or
# target compatibility. Workflow orchestration, tests and publication/feed
# scripts may run the planner, but must reuse already verified packages.
GLOBAL_FILES = frozenset(BUILD_PIPELINE_INPUTS)
GLOBAL_PREFIXES = ("repository/config/",)

# Reviewed byte-exact transition: only the LuCI build gains daemon prerequisites.
# A different edit to this shared builder is still treated as global.
SCOPED_TRANSITIONS = {
    ("ci/build_sdk.py", "96bbbcf71f554c713319b939a1a65916852e44d9",
     "14f52f1e3f83beea49c3a5d35144e526a27b19d0"): frozenset({
         "luci-app-sponsorblocktv", "luci-i18n-sponsorblocktv-vi",
     }),
    # Pinning apk-25 from "latest" to the already-published 25.12.6 changes
    # no SDK bytes (latest had slid to 25.12.7 upstream); it only stops the
    # warp-vi fix build from sliding firmware. A real point-release bump
    # is a different blob pair and stays global.
    ("ci/targets.json", "5312c0be1ae173e705bb8f7bfcb6b459a6f276ac",
     "154a99aa72c8462978d5b6491fca8287b350a541"): frozenset({
         "luci-i18n-warp-vi",
     }),
}



def affects_all_packages(path: str) -> bool:
    return path in GLOBAL_FILES or any(path.startswith(prefix) for prefix in GLOBAL_PREFIXES)


def git_files(root: Path, base: str, head: str) -> list[str]:
    try:
        output = subprocess.check_output(
            ["git", "diff", "--name-only", "--no-renames", "-z", base, head, "--"],
            cwd=root,
            text=True,
            stderr=subprocess.STDOUT,
        )
    except subprocess.CalledProcessError as exc:
        raise SystemExit(f"unable to diff {base}..{head}: {exc.output}") from exc
    return sorted(set(output.split("\0")) - {""})


def scoped_changes(root: Path, base: str, head: str, files: list[str]) -> dict[str, frozenset[str]]:
    result = {}
    for path, old, new in SCOPED_TRANSITIONS:
        if path not in files:
            continue
        blobs = []
        for ref in (base, head):
            command = subprocess.run(["git", "rev-parse", "--verify", f"{ref}:{path}"],
                                     cwd=root, capture_output=True, text=True, check=False)
            blobs.append(command.stdout.strip() if command.returncode == 0 else None)
        if blobs == [old, new]:
            result[path] = SCOPED_TRANSITIONS[path, old, new]
    return result


def resolve(files: list[str], packages: list[dict[str, object]], full: bool = False,
            scoped: dict[str, frozenset[str]] | None = None) -> dict[str, object]:
    all_names = {str(package["name"]) for package in packages}
    selected: set[str] = set(all_names if full else ())
    scoped = scoped or {}
    global_change = full or any(affects_all_packages(path) and path not in scoped for path in files)
    if global_change:
        selected.update(all_names)
    else:
        for path in files:
            if path in scoped:
                selected.update(scoped[path] & all_names)
        for package in packages:
            prefix = str(package["path"]).rstrip("/") + "/"
            if any(path.startswith(prefix) for path in files):
                selected.add(str(package["name"]))

    changed = True
    while changed:
        changed = False
        for package in packages:
            name = str(package["name"])
            dependencies = {str(value) for value in package.get("local_dependencies", [])}
            if name not in selected and dependencies & selected:
                selected.add(name)
                changed = True

    return {
        "schema": 1,
        "files": files,
        "global_change": global_change,
        "packages": sorted(selected),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--packages", type=Path, required=True)
    parser.add_argument("--base", required=True)
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    package_data = load_json(args.packages)
    files = git_files(args.root.resolve(), args.base, args.head)
    scoped = scoped_changes(args.root.resolve(), args.base, args.head, files)
    result = resolve(files, package_data["packages"], args.full, scoped)
    save_json(args.output, result)
    print("Affected packages:", ", ".join(result["packages"]) or "none")


if __name__ == "__main__":
    main()
