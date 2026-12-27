#!/usr/bin/env python3
"""Map a Git diff to changed packages and reverse local dependencies."""

from __future__ import annotations

import argparse
import re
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
    # Verified SponsorBlockTV-only native-to-noarch payload gate.
    ("ci/verify_packages.py", "8e095339e218c41382d92f48f77841c8e2c81f08", "93eb6b107642fd50cf2533a8785d8f326fce6028"): frozenset({"sponsorblocktv"}),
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


# Reviewed, atomic policy-only transition from the exact pre-rollout builder.
# No existing package state is relabelled: old bytes retain actual old fingerprints.
# Newly selected outputs use the new full pipeline fingerprint. Missing or changed
# member of this bundle restores normal global invalidation.
POLICY_ONLY_TRANSITION = {
    '.github/workflows/build-packages.yml': ('0b756ee24b5201f94d7c68fade9e5f798d22b9b6', 'b7a47e3964b942bd53634b5662e5b024c83f81b3'),
    'ci/build_cache.py': ('c3acf7062434cd0e98dbc9e1c76a2f638e7e62dc', '5800cd5a8ce193abadb75bee768321e8425f75a7'),
    'ci/build_sdk.py': ('28c738c7d484ee96eeb400c0ad0b7ba0e92238dc', 'd4f8b4558e0b17a01abe43c89a234bf5cae4b2b8'),
    'ci/candidate_count.py': ('232ecd1cf1f582a863d430501776710d988bee42', 'a2c6d29614fe1d4686fcf161f2afb3dbc3ea1606'),
    'ci/publisher_download.py': ('63b60e62cd9e3608098c57cdc599f4f6184701d3', 'c850d544bc5e22fa6903afa21f59f12a7eff731f'),
    'ci/resolve_build_matrix.py': ('d32156ca2f5980b3087a8204d22ed51d45e42448', '9d159c16609842a0d7d8872a588633feb819841e'),
    'ci/site_release.py': ('a230022ba43476660979304895c68f496c7540da', '389eb22b15e35e383a230afef181ed709a76860f'),
    'ci/verify_packages.py': ('4ff8f0c2f3bb3245fe0edb9521d9b7079338f96d', '29d51059df4ca41e96c545a34a61a91b1aaea1a3'),
    'ci/sdk_kmod_guard.py': (None, '38bcc7e370c7ad8e4092af6ae6109819cd45f86e'),
    'ci/sdk_kmod_transaction.py': (None, '2f5ead7ddae34330699e7217d0b8abf930958541'),
    'ci/sdk_kmod_policy.py': (None, 'b258211f6aeeb009c7e49286b6c3637d763a4cef'),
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


# Reviewed exact external-Core migration; any mismatch triggers global rebuild.
EXTERNAL_CORE_TRANSITION = {'.github/workflows/build-packages.yml': ('045d58192f1db5e55d93717eb33556a63285d95b',
                                          '4c18c4693db01666456049b84990b25f8df7146e'),
 'ci/build_sdk.py': ('d4f8b4558e0b17a01abe43c89a234bf5cae4b2b8', '71846b2889b5be38085fae2879ed21cf66f919a0'),
 'ci/resolve_build_matrix.py': ('08ef0bd3fa160bac425f951b707d2dcbb19ebc36',
                                '68327854e8077c13a22e03f186d70c85dc9b444c'),
 'ci/rust-targets/armeb-unknown-linux-musleabi.json': ('630a3d738fe0174d609e38ff1eea7bf67db797d4', None),
 'ci/rust-targets/mips64el-openwrt-linux-musl.json': ('d5e9d2f4471cf38e1e5eae21f56fd4a62562cbbd', None),
 'ci/verify_packages.py': ('29d51059df4ca41e96c545a34a61a91b1aaea1a3',
                           '8e095339e218c41382d92f48f77841c8e2c81f08')}

def scoped_changes(root: Path, base: str, head: str, files: list[str]) -> dict[str, frozenset[str]]:
    def blobs(path):
        result = []
        for ref in (base, head):
            command = subprocess.run(["git", "rev-parse", "--verify", f"{ref}:{path}"],
                                     cwd=root, capture_output=True, text=True, check=False)
            result.append(command.stdout.strip() if command.returncode == 0 else None)
        return tuple(result)
    result = {}
    if set(POLICY_ONLY_TRANSITION) <= set(files) and all(
            blobs(path) == pair for path, pair in POLICY_ONLY_TRANSITION.items()):
        result.update({path: frozenset() for path in POLICY_ONLY_TRANSITION})

    if set(EXTERNAL_CORE_TRANSITION) <= set(files) and all(
            blobs(path) == pair for path, pair in EXTERNAL_CORE_TRANSITION.items()):
        result.update({path: frozenset({"sponsorblocktv"}) for path in EXTERNAL_CORE_TRANSITION})

    for path, old, new in SCOPED_TRANSITIONS:
        if path not in files:
            continue
        if blobs(path) == (old, new):
            result[path] = SCOPED_TRANSITIONS[path, old, new]
    return result


def reverse_local_closure(selected: set[str], packages: list[dict[str, object]]) -> set[str]:
    selected = set(selected)
    changed = True
    while changed:
        changed = False
        for package in packages:
            name = str(package["name"])
            dependencies = {str(value) for value in package.get("local_dependencies", [])}
            if name not in selected and dependencies & selected:
                selected.add(name)
                changed = True
    return selected


def resolve_explicit(raw: str, packages: list[dict[str, object]]) -> dict[str, object]:
    """Build-only selection, not an override of the automatic publish scope."""
    if len(raw) > 4096 or not re.fullmatch(r"[A-Za-z0-9_.+, -]+", raw):
        raise ValueError("invalid explicit package selection: use comma-separated package names")
    names = [item.strip(" ") for item in raw.split(",")]
    if any(not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.+-]*", name) for name in names):
        raise ValueError("invalid or empty package name in explicit selection")
    selected = set(names)
    unknown = selected - {str(package["name"]) for package in packages}
    if unknown:
        raise ValueError("unknown explicit package names: " + ", ".join(sorted(unknown)))
    return {
        "schema": 1,
        "files": [],
        "global_change": False,
        "explicit_packages": sorted(selected),
        "packages": sorted(reverse_local_closure(selected, packages)),
    }


def resolve_release(raw: str, packages: list[dict[str, object]]) -> dict[str, object]:
    """Explicit release-eligible scope; distinct from build-only validation."""
    result = resolve_explicit(raw, packages)
    result["release_packages"] = result.pop("explicit_packages")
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

    selected = reverse_local_closure(selected, packages)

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
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--select-packages", help="explicit build-only CSV package selection")
    selection.add_argument("--release-packages", help="explicit authorized CSV release scope")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    package_data = load_json(args.packages)
    if args.select_packages is not None or args.release_packages is not None:
        if args.full:
            parser.error("explicit package selection cannot be combined with --full")
        try:
            result = (resolve_release(args.release_packages, package_data["packages"])
                      if args.release_packages is not None else
                      resolve_explicit(args.select_packages, package_data["packages"]))
        except ValueError as exc:
            parser.error(str(exc))
    else:
        files = git_files(args.root.resolve(), args.base, args.head)
        scoped = scoped_changes(args.root.resolve(), args.base, args.head, files)
        result = resolve(files, package_data["packages"], args.full, scoped)
    save_json(args.output, result)
    print("Affected packages:", ", ".join(result["packages"]) or "none")


if __name__ == "__main__":
    main()
