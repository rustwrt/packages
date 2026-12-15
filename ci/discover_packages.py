#!/usr/bin/env python3
"""Discover OpenWrt package recipes without assuming a fixed package list."""

from __future__ import annotations

import argparse
import re
from pathlib import Path

from common import save_json

ROOTS = ("net", "utils", "luci", "routing", "libs", "lang", "admin", "multimedia")
ASSIGNMENT = re.compile(r"^\s*(PKG_NAME|PKG_VERSION|PKG_RELEASE)\s*:?=\s*([^#\r\n]+)", re.M)
PACKAGE_BLOCK = re.compile(r"define\s+Package/([A-Za-z0-9+_.-]+)\b")
DEPENDENCY = re.compile(r"(?:^|\s)\+?(?:[A-Za-z0-9_()!&|@-]+:)?([A-Za-z0-9][A-Za-z0-9+_.-]+)")


def scalar(assignments: dict[str, str], key: str) -> str:
    value = assignments.get(key, "unknown").strip()
    return value if "$" not in value else "dynamic"


def dependency_names(text: str) -> list[str]:
    chunks: list[str] = []
    for match in re.finditer(r"(?:DEPENDS|EXTRA_DEPENDS)\s*:?=\s*([^\n]*(?:\\\n[^\n]*)*)", text):
        chunks.append(match.group(1).replace("\\\n", " "))
    names: set[str] = set()
    for chunk in chunks:
        for match in DEPENDENCY.finditer(chunk):
            name = match.group(1)
            if name not in {"y", "m"} and not name.startswith(("CONFIG_", "TARGET_")):
                names.add(name)
    return sorted(names)


def discover(root: Path) -> list[dict[str, object]]:
    recipes: list[tuple[Path, str]] = []
    for top in ROOTS:
        directory = root / top
        if directory.exists():
            recipes.extend((path, path.read_text(encoding="utf-8")) for path in directory.rglob("Makefile"))

    packages: list[dict[str, object]] = []
    # Canonical developer workspace contains private work-in-progress feeds.
    # Do not publish local-only NetBraid without explicit owner approval.
    local_only = {"net/netbraid", "luci/luci-app-netbraid"}
    for path, text in sorted(recipes):
        if path.parent.relative_to(root).as_posix() in local_only:
            continue
        assignments = {key: value.strip() for key, value in ASSIGNMENT.findall(text)}
        names = PACKAGE_BLOCK.findall(text)
        if not names and "PKG_NAME" in assignments:
            names = [assignments["PKG_NAME"]]
        universal = bool(re.search(r"^\s*PKGARCH\s*:?=\s*(?:all|noarch)\s*$", text, re.M))
        for name in sorted(set(names)):
            if "$" in name or name.endswith("/Default"):
                continue
            packages.append({
                "name": name,
                "path": path.parent.relative_to(root).as_posix(),
                "makefile": path.relative_to(root).as_posix(),
                "version": scalar(assignments, "PKG_VERSION"),
                "release": scalar(assignments, "PKG_RELEASE"),
                "kind": "universal" if universal else "native",
                "declared_dependencies": dependency_names(text),
            })

    by_name = {str(package["name"]): package for package in packages}
    for package in packages:
        package["local_dependencies"] = sorted(
            name for name in package.pop("declared_dependencies") if name in by_name and name != package["name"]
        )
    return sorted(packages, key=lambda package: str(package["name"]))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    packages = discover(args.root.resolve())
    if not packages:
        raise SystemExit("no OpenWrt package recipes discovered")
    save_json(args.output, {"schema": 1, "packages": packages})
    print(f"Discovered {len(packages)} packages")


if __name__ == "__main__":
    main()
