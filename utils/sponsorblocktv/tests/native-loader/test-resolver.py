#!/usr/bin/env python3
"""Fixture tests for the fail-closed native ABI resolver."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path


SOURCE = Path(__file__).parents[2] / "files/ucode/lib/native-transport.uc"
UCODE = Path(os.environ.get("UCODE", "/home/khaiphan/.local/bin/ucode"))
LD_LIBRARY_PATH = os.environ.get("UCODE_LD_LIBRARY_PATH", "/home/khaiphan/.local/lib")


def manifest(root: Path, identity: str, arch: str, data: str, needed: list[str]) -> None:
    directory = root / "abi" / identity
    directory.mkdir(parents=True)
    (directory / "sponsorblocktv_uclient.so").write_bytes(b"fixture")
    document = {
        "schema": 1,
        "module": "sponsorblocktv_uclient",
        "file": "sponsorblocktv_uclient.so",
        "abi": {"id": identity, "fingerprint": "fixture", "needed": needed},
        "elf": {"class": "ELF64", "data": data, "machine": "fixture"},
        "package_architecture": arch,
        "sha256": "fixture",
    }
    (directory / "module.json").write_text(json.dumps(document), encoding="utf-8")


def run_case(
    workspace: Path,
    name: str,
    candidates: list[tuple[str, str, list[str]]],
    libraries: list[str],
    maps: list[str],
    expected_ok: bool,
    expected_text: str,
    runtime_arch: str = "x86_64",
    elf_data: int = 1,
) -> dict:
    case = workspace / name
    base = case / "usr/lib/sponsorblocktv"
    libdir = case / "lib"
    base.mkdir(parents=True)
    libdir.mkdir(parents=True)
    release = case / "openwrt_release"
    release.write_text(f"DISTRIB_ARCH='{runtime_arch}'\n", encoding="utf-8")
    self_exe = case / "self.exe"
    self_exe.write_bytes(b"\x7fELF" + bytes([2, elf_data]))
    self_maps = case / "maps"
    self_maps.write_text(
        "\n".join(f"0000-0001 r-xp 0 00:00 0 {libdir / item}" for item in maps),
        encoding="utf-8",
    )
    for item in libraries:
        (libdir / item).write_bytes(b"fixture")
    for identity, arch, needed in candidates:
        manifest(
            base,
            identity,
            arch,
            "2's complement, little endian"
            if elf_data == 1
            else "2's complement, big endian",
            needed,
        )

    transformed = SOURCE.read_text(encoding="utf-8")
    transformed = transformed.replace(
        "const BASE = '/usr/lib/sponsorblocktv';",
        f"const BASE = '{base}';",
    )
    transformed = transformed.replace(
        "const RELEASE_FILES = [ '/etc/openwrt_release', '/etc/os-release' ];",
        f"const RELEASE_FILES = [ '{release}' ];",
    )
    transformed = transformed.replace(
        "const SELF_EXE = '/proc/self/exe';", f"const SELF_EXE = '{self_exe}';"
    )
    transformed = transformed.replace(
        "const SELF_MAPS = '/proc/self/maps';", f"const SELF_MAPS = '{self_maps}';"
    )
    transformed = transformed.replace(
        "const LIBRARY_DIRS = [ '/lib', '/usr/lib', '/lib64', '/usr/lib64' ];",
        f"const LIBRARY_DIRS = [ '{libdir}' ];",
    )
    module_path = case / "native-transport.uc"
    module_path.write_text(transformed, encoding="utf-8")
    probe = case / "probe.uc"
    probe.write_text(
        "import * as native from './native-transport.uc';\n"
        "print(sprintf('%.J', native.resolve_native_module()));\n",
        encoding="utf-8",
    )
    env = os.environ.copy()
    env["LD_LIBRARY_PATH"] = LD_LIBRARY_PATH
    proc = subprocess.run(
        [str(UCODE), "-L", str(case), str(probe)],
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
    )
    if proc.returncode:
        raise AssertionError(f"{name}: ucode failed: {proc.stderr}")
    result = json.loads(proc.stdout)
    passed = result.get("ok") is expected_ok and expected_text in json.dumps(result)
    if not passed:
        raise AssertionError(f"{name}: unexpected result: {result}")
    return {"case": name, "passed": True, "result": result}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not UCODE.is_file():
        raise SystemExit(f"ucode not found: {UCODE}")
    old_needed = ["libc.so", "libubox.so.20240329", "libucode.so.20230711"]
    new_needed = ["libc.so", "libubox.so.20260213", "libucode.so.20230711"]
    common = ["libc.so", "libucode.so.20230711"]
    rows = []
    with tempfile.TemporaryDirectory(prefix="sbtv-native-loader-") as temporary:
        root = Path(temporary)
        rows.append(run_case(root, "old", [("old", "x86_64", old_needed)],
            common + ["libubox.so.20240329"],
            ["libubox.so.20240329", "libucode.so.20230711"], True, "old/*.so"))
        rows.append(run_case(root, "new", [("new", "x86_64", new_needed)],
            common + ["libubox.so.20260213"],
            ["libubox.so.20260213", "libucode.so.20230711"], True, "new/*.so"))
        rows.append(run_case(root, "both-installed-old-loaded",
            [("old", "x86_64", old_needed), ("new", "x86_64", new_needed)],
            common + ["libubox.so.20240329", "libubox.so.20260213"],
            ["libubox.so.20240329", "libucode.so.20230711"], True, "old/*.so"))
        rows.append(run_case(root, "ambiguous-loaded",
            [("old", "x86_64", old_needed), ("new", "x86_64", new_needed)],
            common + ["libubox.so.20240329", "libubox.so.20260213"],
            ["libubox.so.20240329", "libubox.so.20260213", "libucode.so.20230711"],
            False, "multiple native ABI modules match"))
        rows.append(run_case(root, "missing-library",
            [("old", "x86_64", old_needed)], ["libc.so", "libubox.so.20240329"],
            ["libubox.so.20240329"], False, "required library unavailable"))
        rows.append(run_case(root, "wrong-architecture",
            [("old", "mipsel_24kc", old_needed)], common + ["libubox.so.20240329"],
            ["libubox.so.20240329", "libucode.so.20230711"], False,
            "package architecture mismatch"))
    document = {"tests": rows, "passed": len(rows)}
    rendered = json.dumps(document, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered, encoding="utf-8")
    print(rendered, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
