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
GLOBAL_FILES = frozenset((*BUILD_PIPELINE_INPUTS, "provenance.json"))
GLOBAL_PREFIXES = ("repository/config/",)


def affects_all_packages(path: str) -> bool:
    return path in GLOBAL_FILES or any(path.startswith(prefix) for prefix in GLOBAL_PREFIXES)


def git_files(root: Path, base: str, head: str) -> list[str]:
    try:
        output = subprocess.check_output(
            ["git", "diff", "--name-only", "--diff-filter=ACMRTUXB", base, head, "--"],
            cwd=root,
            text=True,
            stderr=subprocess.STDOUT,
        )
    except subprocess.CalledProcessError as exc:
        raise SystemExit(f"unable to diff {base}..{head}: {exc.output}") from exc
    return sorted({line.strip() for line in output.splitlines() if line.strip()})


def resolve(files: list[str], packages: list[dict[str, object]], full: bool = False) -> dict[str, object]:
    all_names = {str(package["name"]) for package in packages}
    selected: set[str] = set(all_names if full else ())
    global_change = full or any(affects_all_packages(path) for path in files)
    if global_change:
        selected.update(all_names)
    else:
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
    result = resolve(files, package_data["packages"], args.full)
    save_json(args.output, result)
    print("Affected packages:", ", ".join(result["packages"]) or "none")


if __name__ == "__main__":
    main()
