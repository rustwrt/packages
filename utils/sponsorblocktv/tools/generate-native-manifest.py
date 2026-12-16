#!/usr/bin/env python3
"""Create a runtime ABI manifest for the SponsorBlockTV ucode native module.

The manifest is generated from the built ELF, never from a firmware-name
assumption.  The runtime loader uses the complete DT_NEEDED set, the package
architecture and ELF identity before it adds the module to REQUIRE_SEARCH_PATH.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path


NEEDED_RE = re.compile(r"\(NEEDED\).*?\[([^\]]+)\]")
HEADER_FIELDS = {
    "Class": "class",
    "Data": "data",
    "Machine": "machine",
    "OS/ABI": "os_abi",
    "ABI Version": "abi_version",
}


def run(readelf: str, *args: str) -> str:
    proc = subprocess.run(
        [readelf, *args],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if proc.returncode:
        raise SystemExit(
            f"{readelf} {' '.join(args)} failed ({proc.returncode}): {proc.stderr.strip()}"
        )
    return proc.stdout


def parse_elf(module: Path, readelf: str) -> tuple[dict[str, str], list[str]]:
    if module.read_bytes()[:4] != b"\x7fELF":
        raise SystemExit(f"not an ELF shared object: {module}")

    header_text = run(readelf, "-h", str(module))
    dynamic_text = run(readelf, "-d", str(module))
    header: dict[str, str] = {}
    for line in header_text.splitlines():
        if ":" not in line:
            continue
        key, value = (part.strip() for part in line.split(":", 1))
        if key in HEADER_FIELDS:
            header[HEADER_FIELDS[key]] = value
    needed = sorted(set(NEEDED_RE.findall(dynamic_text)))
    if not needed:
        raise SystemExit(f"ELF has no DT_NEEDED entries: {module}")
    if "libubox.so" in needed or "libucode.so" in needed:
        raise SystemExit(
            "unversioned libubox/libucode dependency is unsafe for a multi-ABI package"
        )
    return header, needed


def safe_component(value: str) -> str:
    value = value.replace(".so.", "").replace(".so", "")
    return re.sub(r"[^A-Za-z0-9_.+-]+", "-", value).strip("-")


def abi_id(needed: list[str]) -> tuple[str, str]:
    material = "\n".join(needed).encode()
    fingerprint = hashlib.sha256(material).hexdigest()
    important = [
        item
        for item in needed
        if item.startswith(("libubox.so.", "libucode.so.", "libssl.so.", "libcrypto.so."))
    ]
    prefix = "-".join(safe_component(item) for item in important)
    if not prefix:
        prefix = "native"
    return f"{prefix}-{fingerprint[:12]}", fingerprint


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--module", required=True, type=Path)
    parser.add_argument("--output-root", required=True, type=Path)
    parser.add_argument("--package-architecture", required=True)
    parser.add_argument("--firmware-version", default="unknown")
    parser.add_argument("--target", default="unknown")
    parser.add_argument("--subtarget", default="unknown")
    parser.add_argument("--readelf", default="readelf")
    args = parser.parse_args()

    module = args.module.resolve()
    header, needed = parse_elf(module, args.readelf)
    identity, fingerprint = abi_id(needed)
    destination = args.output_root / identity
    destination.mkdir(parents=True, exist_ok=True)

    target_module = destination / "sponsorblocktv_uclient.so"
    shutil.copy2(module, target_module)
    digest = hashlib.sha256(target_module.read_bytes()).hexdigest()
    manifest = {
        "schema": 1,
        "module": "sponsorblocktv_uclient",
        "file": target_module.name,
        "abi": {
            "id": identity,
            "fingerprint": fingerprint,
            "needed": needed,
        },
        "elf": header,
        "package_architecture": args.package_architecture,
        "build": {
            "firmware_version": args.firmware_version,
            "target": args.target,
            "subtarget": args.subtarget,
        },
        "sha256": digest,
    }
    (destination / "module.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    print(json.dumps(manifest, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
