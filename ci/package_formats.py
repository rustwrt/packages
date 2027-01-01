#!/usr/bin/env python3
"""Minimal package inspection helpers used by build and release gates."""

from __future__ import annotations

import json
import re
import os
import os
import shutil
import subprocess
import tarfile
import tarfile
import tempfile
from pathlib import Path
from typing import Any


def parse_control(text: str) -> dict[str, str]:
    fields: dict[str, str] = {}
    current = ""
    for line in text.splitlines():
        if line.startswith((" ", "\t")) and current:
            fields[current] += "\n" + line
            continue
        if ": " not in line:
            continue
        current, value = line.split(": ", 1)
        if current in fields:
            raise ValueError(f"duplicate control field: {current}")
        fields[current] = value
    return fields


def _safe_tar_members(archive: Path) -> None:
    with tarfile.open(archive) as tar:
        for member in tar.getmembers():
            path = Path(member.name)
            if path.is_absolute() or ".." in path.parts:
                raise ValueError(f"unsafe archive member: {member.name}")


def _extract_tar(archive: Path, output: Path) -> None:
    _safe_tar_members(archive)
    with tarfile.open(archive) as tar:
        for member in tar.getmembers():
            target = output / member.name
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif member.issym():
                target.parent.mkdir(parents=True, exist_ok=True)
                target.unlink(missing_ok=True)
                try:
                    os.symlink(member.linkname, target)
                except OSError:
                    target.write_text(member.linkname, encoding="utf-8")
            elif member.isfile():
                target.parent.mkdir(parents=True, exist_ok=True)
                source = tar.extractfile(member)
                target.write_bytes(source.read() if source else b"")
                try:
                    target.chmod(member.mode & 0o7777)
                except OSError:
                    pass


def _extract_ar(package: Path, outer: Path) -> None:
    data = package.read_bytes()
    if not data.startswith(b"!<arch>\n"):
        raise ValueError(f"invalid ar archive: {package}")
    offset = 8
    while offset + 60 <= len(data):
        header = data[offset:offset + 60]
        name = header[0:16].decode("ascii", "replace").strip().rstrip("/")
        size = int(header[48:58].decode("ascii").strip() or "0")
        body = data[offset + 60:offset + 60 + size]
        if name and name not in ("/", "//"):
            (outer / Path(name).name).write_bytes(body)
        offset += 60 + size + (size % 2)


def unpack_ipk(package: Path, destination: Path) -> tuple[Path, Path]:
    destination.mkdir(parents=True, exist_ok=True)
    outer = destination / "outer"
    control = destination / "control"
    data = destination / "data"
    outer.mkdir()
    control.mkdir()
    data.mkdir()
    with package.open("rb") as handle:
        is_ar = handle.read(8) == b"!<arch>\n"
    if is_ar:
        _extract_ar(package, outer)
    else:
        _extract_tar(package, outer)
    control_archive = next(iter(sorted(outer.glob("control.tar.*"))), None)
    data_archive = next(iter(sorted(outer.glob("data.tar.*"))), None)
    if not control_archive or not data_archive:
        raise ValueError(f"invalid IPK members: {package}")
    for archive, output in ((control_archive, control), (data_archive, data)):
        _extract_tar(archive, output)
    return control, data

def inspect_ipk(package: Path) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="rustwrt-ipk-") as temporary:
        control_directory, data_directory = unpack_ipk(package, Path(temporary))
        control_file = next(iter(control_directory.rglob("control")), None)
        if not control_file:
            raise ValueError(f"IPK has no control file: {package}")
        fields = parse_control(control_file.read_text(encoding="utf-8"))
        files = sorted(path.relative_to(data_directory).as_posix() for path in data_directory.rglob("*") if path.is_file() or path.is_symlink())
        return {"fields": fields, "files": files}


def normalize_apk_metadata(decoded: Any) -> dict[str, str]:
    """Convert apk adbdump JSON into the control-style fields used by CI."""
    packages = decoded.get("packages") if isinstance(decoded, dict) else decoded
    if packages is None and isinstance(decoded, dict):
        packages = [decoded]
    if isinstance(packages, dict):
        packages = [packages]
    if not isinstance(packages, list) or len(packages) != 1 or not isinstance(packages[0], dict):
        raise ValueError("APK metadata does not describe exactly one package")
    package = packages[0]
    info = package.get("info", package)
    if not isinstance(info, dict):
        raise ValueError("APK metadata has no info object")

    def scalar(name: str) -> str:
        value = info.get(name, "")
        if isinstance(value, list):
            return ", ".join(str(item) for item in value)
        if value is None:
            return ""
        return str(value)

    fields = {
        "Package": scalar("name"),
        "Version": scalar("version"),
        "Architecture": scalar("arch"),
        "Depends": scalar("depends"),
        "Provides": scalar("provides"),
        "Description": scalar("description"),
    }
    if not fields["Package"] or not fields["Version"] or not fields["Architecture"]:
        raise ValueError("APK metadata is missing name, version or architecture")
    return {key: value for key, value in fields.items() if value}


def apk_payload_files(decoded: Any) -> list[str]:
    if not isinstance(decoded, dict) or not isinstance(decoded.get("paths"), list):
        raise ValueError("APK metadata has no paths array")
    result = []
    for directory in decoded["paths"]:
        if not isinstance(directory, dict):
            raise ValueError("APK path record is not an object")
        prefix = str(directory.get("name", "")).strip("/")
        for item in directory.get("files", []):
            if not isinstance(item, dict) or not item.get("name") or not item.get("hash"):
                raise ValueError("APK file record is missing name or hash")
            filename = f"{prefix}/{item['name']}".strip("/")
            path = Path(filename)
            if not filename or path.is_absolute() or ".." in path.parts:
                raise ValueError(f"unsafe APK payload path: {filename!r}")
            result.append(filename)
    return sorted(set(result))


def inspect_apk(package: Path, apk_tool: Path | None = None, *, keys_dir: Path | None = None) -> dict[str, Any]:
    if not apk_tool:
        if keys_dir is not None:
            raise ValueError("signed APK verification requires the SDK tool")
        return {"tool_verified": False, "fields": {}, "files": []}
    dump = subprocess.run(
        [str(apk_tool), "adbdump", "--format", "json", str(package)],
        check=True,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    metadata = json.loads(dump.stdout)
    # Existing unsigned metadata inspection remains unchanged; the separate
    # VM lab demands positive producer signature verification.
    trust = ["--keys-dir", str(keys_dir)] if keys_dir is not None else ["--allow-untrusted"]
    subprocess.run(
        [str(apk_tool), *trust, "verify", str(package)],
        check=True,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    return {
        "tool_verified": True,
        "fields": normalize_apk_metadata(metadata),
        "files": apk_payload_files(metadata),
    }


def abi_dependencies(fields: dict[str, str]) -> list[str]:
    dependencies = fields.get("Depends", "")
    names = []
    for item in dependencies.split(","):
        name = re.split(r"\s|\(", item.strip(), maxsplit=1)[0]
        if re.match(r"^(?:libubox|libucode|libopenssl|libgcc)\d", name):
            names.append(name)
    return sorted(set(names))


def copy_tree(source: Path, destination: Path) -> None:
    if destination.exists():
        shutil.rmtree(destination)
    shutil.copytree(source, destination, symlinks=True)
