#!/usr/bin/env python3
"""Conservatively merge IPKs whose only payload difference is a native ABI module."""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import gzip
import io
import shutil
import tarfile
import tempfile
from collections import defaultdict
from pathlib import Path
from typing import Any

from common import load_json, safe_id, save_json, sha256_file
from package_formats import parse_control, unpack_ipk

NATIVE_MODULE = re.compile(r"^usr/lib/sponsorblocktv/abi/[^/]+/sponsorblocktv_uclient\.so$")
MERGEABLE_ABI = re.compile(r"^(libubox|libucode)\d+$")


def file_digest(path: Path) -> str:
    if path.is_symlink():
        return "link:" + os.readlink(path)
    return sha256_file(path)


def payload_map(root: Path) -> dict[str, str]:
    result = {}
    for path in sorted(root.rglob("*")):
        if not (path.is_file() or path.is_symlink()):
            continue
        relative = path.relative_to(root).as_posix()
        if NATIVE_MODULE.fullmatch(relative) or relative == "usr/lib/sponsorblocktv/sponsorblocktv_uclient.so":
            continue
        result[relative] = file_digest(path)
    return result


def split_dependencies(value: str) -> tuple[set[str], dict[str, set[str]]]:
    common: set[str] = set()
    abi: dict[str, set[str]] = defaultdict(set)
    for item in value.split(","):
        dependency = item.strip()
        name = re.split(r"\s|\(", dependency, maxsplit=1)[0]
        match = MERGEABLE_ABI.fullmatch(name)
        if match:
            abi[match.group(1)].add(dependency)
        elif dependency:
            common.add(dependency)
    return common, abi


def merged_dependencies(controls: list[dict[str, str]]) -> str | None:
    parsed = [split_dependencies(control.get("Depends", "")) for control in controls]
    if any(common != parsed[0][0] for common, _ in parsed[1:]):
        return None
    families = set().union(*(set(abi) for _, abi in parsed))
    result = sorted(parsed[0][0])
    for family in sorted(families):
        choices = sorted(set().union(*(abi.get(family, set()) for _, abi in parsed)))
        if not choices:
            continue
        result.append(" | ".join(choices))
    return ", ".join(result)


def write_control(path: Path, fields: dict[str, str]) -> None:
    preferred = ["Package", "Version", "Depends", "Provides", "Conflicts", "Source", "SourceName", "License", "Section", "Architecture", "Installed-Size", "Description"]
    keys = [key for key in preferred if key in fields]
    keys.extend(sorted(key for key in fields if key not in keys))
    lines = []
    for key in keys:
        value = fields[key]
        pieces = value.splitlines() or [""]
        lines.append(f"{key}: {pieces[0]}")
        lines.extend(piece if piece.startswith((" ", "\t")) else " " + piece for piece in pieces[1:])
    path.write_bytes(("\n".join(lines) + "\n").encode("utf-8"))


def _tar_modes(archive: Path) -> dict[str, int]:
    with tarfile.open(archive) as tar:
        return {member.name.removeprefix("./").rstrip("/"): member.mode for member in tar}


def _write_tar_gz(root: Path, destination: Path, epoch: int, modes: dict[str, int], *, control: bool = False) -> None:
    with open(destination, "wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", compresslevel=9, fileobj=raw, mtime=epoch) as gz:
            with tarfile.open(fileobj=gz, mode="w", format=tarfile.USTAR_FORMAT) as tar:
                paths = [root, *sorted(root.rglob("*"), key=lambda item: item.relative_to(root).as_posix())]
                for path in paths:
                    relative = "." if path == root else "./" + path.relative_to(root).as_posix()
                    info = tarfile.TarInfo(relative)
                    info.mtime = epoch
                    info.uid = 0
                    info.gid = 0
                    info.uname = ""
                    info.gname = ""
                    key = "." if path == root else path.relative_to(root).as_posix()
                    # Windows stat loses Unix execute bits; read them from the
                    # input tar and do not emit group/world-writable root files.
                    mode = modes.get(key, path.lstat().st_mode) & 0o7755
                    if path.is_symlink():
                        info.type = tarfile.SYMTYPE
                        info.linkname = os.readlink(path)
                        info.mode = 0o777
                        tar.addfile(info)
                    elif path.is_dir():
                        info.type = tarfile.DIRTYPE
                        info.mode = mode
                        tar.addfile(info)
                    else:
                        data = path.read_bytes()
                        info.size = len(data)
                        info.mode = 0o755 if control and key in {"preinst", "postinst", "prerm", "postrm"} else mode
                        tar.addfile(info, io.BytesIO(data))


def _write_ipk_outer(destination: Path, members: list[tuple[str, bytes]], epoch: int) -> None:
    # OpenWrt opkg reads an outer gzip-compressed tar, not a Debian ar archive.
    with destination.open("wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", compresslevel=9, fileobj=raw, mtime=epoch) as gz:
            with tarfile.open(fileobj=gz, mode="w", format=tarfile.USTAR_FORMAT) as tar:
                for name, payload in members:
                    member = tarfile.TarInfo("./" + name)
                    member.mode = 0o644
                    member.uid = member.gid = 0
                    member.mtime = epoch
                    member.size = len(payload)
                    tar.addfile(member, io.BytesIO(payload))


def repack_ipk(control: Path, data: Path, destination: Path, *,
               control_modes: dict[str, int] | None = None,
               data_modes: dict[str, int] | None = None) -> None:
    epoch = int(os.environ.get("SOURCE_DATE_EPOCH", "0"))
    with tempfile.TemporaryDirectory(prefix="rustwrt-repack-") as temporary_name:
        temporary = Path(temporary_name)
        control_tar = temporary / "control.tar.gz"
        data_tar = temporary / "data.tar.gz"
        _write_tar_gz(control, control_tar, epoch, control_modes or {}, control=True)
        _write_tar_gz(data, data_tar, epoch, data_modes or {})
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.unlink(missing_ok=True)
        _write_ipk_outer(destination, [
            ("debian-binary", b"2.0\n"),
            ("control.tar.gz", control_tar.read_bytes()),
            ("data.tar.gz", data_tar.read_bytes()),
        ], epoch)


def assemble_group(records: list[dict[str, Any]], output_dir: Path) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    if len(records) < 2 or any(record["format"] != "ipk" for record in records):
        return records, {"status": "split", "reason": "one-candidate-or-non-ipk"}
    workspaces = []
    temporary = tempfile.TemporaryDirectory(prefix="rustwrt-abi-")
    temporary_path = Path(temporary.name)
    try:
        controls = []
        payloads = []
        for index, record in enumerate(records):
            control, data = unpack_ipk(Path(record["_source_dir"]) / record["asset"], temporary_path / str(index))
            control_file = next(control.rglob("control"))
            controls.append(parse_control(control_file.read_text(encoding="utf-8")))
            payloads.append(payload_map(data))
            workspaces.append((control, data, control_file))
        if any(payload != payloads[0] for payload in payloads[1:]):
            return records, {"status": "split", "reason": "non-native-payload-differs"}
        dependencies = merged_dependencies(controls)
        if dependencies is None:
            return records, {"status": "split", "reason": "non-mergeable-dependencies-differ"}

        base_control, base_data, base_control_file = workspaces[0]
        base_outer = base_control.parent / "outer"
        control_modes = _tar_modes(next(base_outer.glob("control.tar.*")))
        data_modes = _tar_modes(next(base_outer.glob("data.tar.*")))
        for _, data, _ in workspaces[1:]:
            other_modes = _tar_modes(next((data.parent / "outer").glob("data.tar.*")))
            for module in data.glob("usr/lib/sponsorblocktv/abi/*/sponsorblocktv_uclient.so"):
                relative = module.relative_to(data)
                destination = base_data / relative
                destination.parent.mkdir(parents=True, exist_ok=True)
                if destination.exists() and file_digest(destination) != file_digest(module):
                    return records, {"status": "split", "reason": "abi-directory-collision"}
                shutil.copy2(module, destination)
                key = relative.as_posix()
                if key in other_modes:
                    data_modes[key] = other_modes[key]
        fields = dict(controls[0])
        if dependencies:
            fields["Depends"] = dependencies
        write_control(base_control_file, fields)
        identity = hashlib.sha256("".join(sorted(record["sha256"] for record in records)).encode()).hexdigest()
        original = records[0]["original_filename"]
        asset = "multiabi--" + identity[:16] + "--" + original
        destination = output_dir / asset
        repack_ipk(base_control, base_data, destination, control_modes=control_modes, data_modes=data_modes)
        merged = []
        for record in records:
            merged.append({
                **record,
                "asset": asset,
                "size": destination.stat().st_size,
                "sha256": sha256_file(destination),
                "abi_assembly": "merged",
            })
        return merged, {"status": "merged", "asset": asset, "members": [record["asset"] for record in records]}
    finally:
        temporary.cleanup()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, required=True, help="Merged build artifact directory")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    records = []
    unsupported = []
    for result_path in sorted(args.input.rglob("result.json")):
        result = load_json(result_path)
        entry = result["entry"]
        for built in result["built"]:
            records.append({
                **entry,
                **built,
                "_source_dir": str(result_path.parent / "packages"),
            })
        unsupported.extend({**entry, **item} for item in result["unsupported"])

    groups: dict[tuple[str, ...], list[dict[str, Any]]] = defaultdict(list)
    for record in records:
        control = record.get("control", {})
        # SponsorBlockTV IPKs may safely span firmware tracks when their entire
        # non-native payload is byte-identical. assemble_group() still refuses
        # the merge when any dependency outside the approved ABI families or
        # any Rust/script payload differs.
        scope = "cross-track" if record["name"] == "sponsorblocktv" and record["format"] == "ipk" else str(record["track"])
        groups[(
            scope, str(record["manager"]), str(record["format"]),
            str(record["published_architecture"]), str(record["name"]),
            str(control.get("Version", "unknown")),
        )].append(record)

    final_records = []
    decisions = []
    for key, candidates in sorted(groups.items()):
        assembled, decision = assemble_group(candidates, args.output)
        if decision["status"] == "split":
            assembled = [{**record, "abi_assembly": "split", "abi_assembly_reason": decision["reason"]} for record in assembled]
            for record in assembled:
                source = Path(record["_source_dir"]) / record["asset"]
                destination = args.output / record["asset"]
                if destination.exists() and sha256_file(destination) != record["sha256"]:
                    # Same asset name, different bytes: keep both under a
                    # digest-qualified name instead of silently keeping the
                    # first record's bytes for the second.
                    stem, dot, suffix = record["asset"].rpartition(".")
                    record["asset"] = f"{stem}--{record['sha256'][:12]}{dot}{suffix}"
                    destination = args.output / record["asset"]
                if not destination.exists():
                    shutil.copy2(source, destination)
        final_records.extend({key: value for key, value in record.items() if key != "_source_dir"} for record in assembled)
        decisions.append({"group": list(key), **decision})

    save_json(args.output / "assembly.json", {
        "schema": 1,
        "records": final_records,
        "unsupported": unsupported,
        "decisions": decisions,
    })
    print("ABI groups:", len(decisions), "merged:", sum(item["status"] == "merged" for item in decisions))


if __name__ == "__main__":
    main()
