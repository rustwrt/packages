#!/usr/bin/env python3
"""Merge validated native ABI directories into one package payload."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path


NEEDED_RE = re.compile(r"\(NEEDED\).*?\[([^\]]+)\]")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def elf_needed(path: Path, readelf: str) -> list[str]:
    proc = subprocess.run(
        [readelf, "-d", str(path)],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if proc.returncode:
        raise SystemExit(f"readelf failed for {path}: {proc.stderr.strip()}")
    return sorted(set(NEEDED_RE.findall(proc.stdout)))


def validate(source: Path, package_arch: str, readelf: str) -> tuple[dict, Path]:
    manifest_path = source / "module.json"
    module_path = source / "sponsorblocktv_uclient.so"
    if not manifest_path.is_file() or not module_path.is_file():
        raise SystemExit(f"incomplete native ABI directory: {source}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("schema") != 1 or manifest.get("module") != "sponsorblocktv_uclient":
        raise SystemExit(f"unsupported native manifest: {manifest_path}")
    if manifest.get("package_architecture") != package_arch:
        raise SystemExit(
            f"native module architecture mismatch: {source.name}: "
            f"{manifest.get('package_architecture')} != {package_arch}"
        )
    if manifest.get("abi", {}).get("id") != source.name:
        raise SystemExit(f"ABI directory and manifest id differ: {source}")
    expected = sorted(manifest.get("abi", {}).get("needed", []))
    actual = elf_needed(module_path, readelf)
    if actual != expected:
        raise SystemExit(f"DT_NEEDED mismatch in {source}: {actual} != {expected}")
    if sha256(module_path) != manifest.get("sha256"):
        raise SystemExit(f"module digest mismatch: {module_path}")
    return manifest, module_path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", action="append", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--manifest-list", required=True, type=Path)
    parser.add_argument("--id-list", required=True, type=Path)
    parser.add_argument("--package-architecture", required=True)
    parser.add_argument("--readelf", default="readelf")
    args = parser.parse_args()

    modules: dict[str, tuple[dict, Path, Path]] = {}
    for root in args.input:
        if not root.is_dir():
            raise SystemExit(f"native bundle input is not a directory: {root}")
        for source in sorted(path for path in root.iterdir() if path.is_dir()):
            manifest, module = validate(source, args.package_architecture, args.readelf)
            identity = manifest["abi"]["id"]
            previous = modules.get(identity)
            if previous:
                if previous[0] != manifest or sha256(previous[1]) != sha256(module):
                    raise SystemExit(f"conflicting binaries for ABI {identity}")
                continue
            modules[identity] = (manifest, module, source / "module.json")

    if not modules:
        raise SystemExit("native ABI bundle is empty")

    if args.output.exists():
        shutil.rmtree(args.output)
    args.output.mkdir(parents=True)
    rows = []
    for identity in sorted(modules):
        manifest, module, manifest_path = modules[identity]
        destination = args.output / identity
        destination.mkdir()
        shutil.copy2(module, destination / module.name)
        shutil.copy2(manifest_path, destination / manifest_path.name)
        rows.append(
            {
                "abi_id": identity,
                "module_sha256": manifest["sha256"],
                "needed": manifest["abi"]["needed"],
                "package_architecture": manifest["package_architecture"],
            }
        )

    args.manifest_list.parent.mkdir(parents=True, exist_ok=True)
    args.manifest_list.write_text(
        json.dumps({"schema": 1, "modules": rows}, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    args.id_list.parent.mkdir(parents=True, exist_ok=True)
    args.id_list.write_text(
        "".join(identity + "\n" for identity in sorted(modules)),
        encoding="utf-8",
    )
    print(f"validated {len(rows)} native ABI module(s) for {args.package_architecture}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
