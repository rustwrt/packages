#!/usr/bin/env python3
"""Discover official OpenWrt package architectures and matching SDK metadata.

No supported architecture list is embedded here.  Versions, targets, subtargets
and package architectures come from https://downloads.openwrt.org/.  CPU, ABI,
endianness, libc and toolchain details come from each official config.buildinfo.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import hashlib
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from pathlib import Path
from typing import Any


ROOT = "https://downloads.openwrt.org/releases/"
VERSION_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")
SDK_RE = re.compile(r"^openwrt-sdk-.+\.Linux-x86_64\.tar\.(?:zst|xz)$")
USER_AGENT = "SponsorBlockTV-architecture-discovery/1.0 (+https://github.com/rustwrt/packages)"


class Links(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.hrefs: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() != "a":
            return
        for key, value in attrs:
            if key.lower() == "href" and value:
                self.hrefs.append(value)


def fetch(url: str, attempts: int = 4) -> bytes:
    error: Exception | None = None
    for attempt in range(attempts):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=45) as response:
                return response.read()
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            error = exc
            if attempt + 1 < attempts:
                time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"unable to fetch {url}: {error}")


def text(url: str) -> str:
    return fetch(url).decode("utf-8", "replace")


def directory_links(url: str) -> list[str]:
    parser = Links()
    parser.feed(text(url))
    found: set[str] = set()
    for href in parser.hrefs:
        parsed = urllib.parse.urlparse(href)
        if parsed.scheme or parsed.netloc:
            continue
        value = urllib.parse.unquote(parsed.path)
        if not value.endswith("/") or value in ("../", "./"):
            continue
        value = value.rstrip("/")
        if "/" in value or not value:
            continue
        found.add(value)
    return sorted(found)


def file_links_from_html(html: str) -> list[str]:
    parser = Links()
    parser.feed(html)
    found: set[str] = set()
    for href in parser.hrefs:
        parsed = urllib.parse.urlparse(href)
        if parsed.scheme or parsed.netloc:
            continue
        value = urllib.parse.unquote(parsed.path)
        if not value or value.endswith("/") or "/" in value:
            continue
        found.add(value)
    return sorted(found)


def version_key(version: str) -> tuple[int, int, int]:
    match = VERSION_RE.fullmatch(version)
    if not match:
        raise ValueError(version)
    return tuple(int(part) for part in match.groups())


def latest_stable_series(minimum_major: int) -> list[str]:
    versions = [
        item
        for item in directory_links(ROOT)
        if VERSION_RE.fullmatch(item) and version_key(item)[0] >= minimum_major
    ]
    newest: dict[tuple[int, int], str] = {}
    for version in versions:
        key = version_key(version)[:2]
        if key not in newest or version_key(version) > version_key(newest[key]):
            newest[key] = version
    return [newest[key] for key in sorted(newest)]


def parse_kconfig(data: str) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for line in data.splitlines():
        if not line.startswith("CONFIG_") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        if value == "y":
            result[key] = True
        elif value == "n":
            result[key] = False
        elif len(value) >= 2 and value[0] == value[-1] == '"':
            result[key] = value[1:-1]
        else:
            result[key] = value
    return result


def checksum_map(data: str) -> dict[str, str]:
    result = {}
    for line in data.splitlines():
        fields = line.split()
        if len(fields) >= 2 and re.fullmatch(r"[0-9a-fA-F]{64}", fields[0]):
            result[fields[-1].lstrip("*")] = fields[0].lower()
    return result


def package_manager(default_packages: list[str]) -> str:
    if any(item == "opkg" or item.startswith("opkg-") for item in default_packages):
        return "OPKG"
    if any(item == "apk" or item.startswith("apk-") for item in default_packages):
        return "APK"
    return "unknown"


def endian(config: dict[str, Any], arch: str) -> tuple[str, str]:
    if config.get("CONFIG_BIG_ENDIAN") is True:
        return "big", "config.buildinfo"
    if config.get("CONFIG_LITTLE_ENDIAN") is True:
        return "little", "config.buildinfo"
    # Fallback is for incomplete future metadata only; it is not a support list.
    if arch.endswith("el") or arch in {"x86_64", "i386", "aarch64", "arm", "riscv64", "loongarch64"}:
        return "little", "inferred-unverified"
    return "unknown", "not-reported"


def sdk_metadata(base: str, html: str) -> dict[str, Any]:
    files = file_links_from_html(html)
    candidates = [name for name in files if SDK_RE.fullmatch(name)]
    sums: dict[str, str] = {}
    try:
        sums = checksum_map(text(base + "sha256sums"))
    except RuntimeError:
        pass
    if len(candidates) != 1:
        return {
            "status": "missing" if not candidates else "ambiguous",
            "url": None,
            "filename": None,
            "sha256": None,
            "candidates": candidates,
        }
    filename = candidates[0]
    return {
        "status": "available" if filename in sums else "checksum-missing",
        "url": base + filename,
        "filename": filename,
        "sha256": sums.get(filename),
    }


def discover_subtarget(version: str, target: str, subtarget: str) -> dict[str, Any]:
    base = f"{ROOT}{version}/targets/{target}/{subtarget}/"
    try:
        profile = json.loads(text(base + "profiles.json"))
        config = parse_kconfig(text(base + "config.buildinfo"))
        listing = text(base)
        sdk = sdk_metadata(base, listing)
    except Exception as exc:
        return {
            "firmware_version": version,
            "target": target,
            "subtarget": subtarget,
            "package_architecture": None,
            "cpu_architecture": None,
            "abi": None,
            "libc_toolchain": None,
            "sdk": {"status": "metadata-error", "url": None, "sha256": None},
            "package_manager": "unknown",
            "build_status": "blocked",
            "test_status": "not-tested",
            "release_status": "not-staged",
            "reason": str(exc),
        }

    arch_packages = profile.get("arch_packages")
    cpu_arch = config.get("CONFIG_ARCH")
    byte_order, endian_source = endian(config, str(cpu_arch or ""))
    bits = 64 if config.get("CONFIG_ARCH_64BIT") is True else 32
    abi = {
        "bits": bits,
        "endianness": byte_order,
        "endianness_source": endian_source,
        "cpu_type": config.get("CONFIG_CPU_TYPE"),
        "cpu_subtype": config.get("CONFIG_CPU_SUBTYPE"),
        "has_fpu": config.get("CONFIG_HAS_FPU") is True,
        "hard_float": config.get("CONFIG_SOFT_FLOAT") is not True
        if config.get("CONFIG_HAS_FPU") is True
        else False,
        "target_suffix": config.get("CONFIG_TARGET_SUFFIX"),
    }
    toolchain = {
        "libc": config.get("CONFIG_LIBC"),
        "gcc": config.get("CONFIG_GCC_VERSION"),
        "binutils": config.get("CONFIG_BINUTILS_VERSION"),
        "llvm": config.get("CONFIG_USE_LLVM") is True,
        "rust_target": "derive-during-sdk-build",
    }
    manager = package_manager(profile.get("default_packages", []))
    reasons = []
    if sdk["status"] != "available":
        reasons.append(f"SDK {sdk['status']}")
    if manager == "unknown":
        reasons.append("package manager absent from profiles.json")
    if not arch_packages or not cpu_arch:
        reasons.append("incomplete official architecture metadata")
    return {
        "firmware_version": version,
        "target": target,
        "subtarget": subtarget,
        "package_architecture": arch_packages,
        "cpu_architecture": cpu_arch,
        "abi": abi,
        "libc_toolchain": toolchain,
        "sdk": sdk,
        "package_manager": manager,
        "build_status": "not-started" if not reasons else "blocked",
        "test_status": "not-tested",
        "release_status": "not-staged",
        "reason": "; ".join(reasons) if reasons else None,
        "official_metadata": {
            "profiles_json": base + "profiles.json",
            "config_buildinfo": base + "config.buildinfo",
            "source_date_epoch": profile.get("source_date_epoch"),
            "version_code": profile.get("version_code"),
        },
    }


def discover_version(version: str, workers: int) -> tuple[list[dict[str, Any]], list[str]]:
    packages_url = f"{ROOT}{version}/packages/"
    official_arches = directory_links(packages_url)
    targets_url = f"{ROOT}{version}/targets/"
    targets = directory_links(targets_url)
    pairs: list[tuple[str, str]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {
            pool.submit(directory_links, f"{targets_url}{target}/"): target for target in targets
        }
        for future in concurrent.futures.as_completed(futures):
            target = futures[future]
            try:
                pairs.extend((target, subtarget) for subtarget in future.result())
            except Exception as exc:
                print(f"warning: {version}/{target}: {exc}", file=sys.stderr)

    rows: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [
            pool.submit(discover_subtarget, version, target, subtarget)
            for target, subtarget in sorted(pairs)
        ]
        for future in concurrent.futures.as_completed(futures):
            rows.append(future.result())
    rows.sort(key=lambda item: (item["target"], item["subtarget"]))

    mapped = {row.get("package_architecture") for row in rows}
    for arch in sorted(set(official_arches) - mapped):
        rows.append(
            {
                "firmware_version": version,
                "target": None,
                "subtarget": None,
                "package_architecture": arch,
                "cpu_architecture": None,
                "abi": None,
                "libc_toolchain": None,
                "sdk": {"status": "unmapped", "url": None, "sha256": None},
                "package_manager": "unknown",
                "build_status": "blocked",
                "test_status": "not-tested",
                "release_status": "not-staged",
                "reason": "official package architecture has no target/subtarget mapping",
            }
        )
    for row in rows:
        arch = row.get("package_architecture")
        if arch and arch not in official_arches:
            row["build_status"] = "blocked"
            row["reason"] = (
                (row.get("reason") + "; " if row.get("reason") else "")
                + "architecture absent from official packages directory"
            )
        row["official_package_feed"] = (
            f"{packages_url}{arch}/" if arch in official_arches else None
        )
    return rows, official_arches


def assign_build_groups(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        if not row.get("package_architecture") or not row.get("abi"):
            continue
        material = {
            "firmware_version": row["firmware_version"],
            "package_architecture": row["package_architecture"],
            "cpu_architecture": row["cpu_architecture"],
            "abi": row["abi"],
            "libc_toolchain": row["libc_toolchain"],
            "package_manager": row["package_manager"],
        }
        digest = hashlib.sha256(
            json.dumps(material, sort_keys=True).encode()
        ).hexdigest()[:16]
        group_id = (
            f"{row['firmware_version']}-{row['package_architecture']}-"
            f"{row['package_manager'].lower()}-{digest}"
        )
        row["build_group"] = group_id
        grouped.setdefault(group_id, []).append(row)

    output = []
    represented = set()
    for group_id, members in sorted(grouped.items()):
        representatives = [row for row in members if row["sdk"]["status"] == "available"]
        representative = sorted(
            representatives or members,
            key=lambda row: (str(row["target"]), str(row["subtarget"])),
        )[0]
        represented.add(
            (representative["firmware_version"], representative["package_architecture"])
        )
        output.append(
            {
                "id": group_id,
                "firmware_version": representative["firmware_version"],
                "package_architecture": representative["package_architecture"],
                "package_manager": representative["package_manager"],
                "sdk": representative["sdk"],
                "representative_target": representative["target"],
                "representative_subtarget": representative["subtarget"],
                "compatible_target_subtargets": [
                    f"{row['target']}/{row['subtarget']}" for row in members
                ],
                "build_status": "not-started"
                if representative["sdk"]["status"] == "available"
                else "blocked",
                "test_status": "not-tested",
                "release_status": "not-staged",
            }
        )

    # Official package-feed architectures without a target/subtarget SDK are
    # retained as explicit blocked groups instead of silently disappearing.
    for row in rows:
        key = (row.get("firmware_version"), row.get("package_architecture"))
        if not key[1] or key in represented:
            continue
        group_id = f"{key[0]}-{key[1]}-unmapped"
        row["build_group"] = group_id
        output.append(
            {
                "id": group_id,
                "firmware_version": key[0],
                "package_architecture": key[1],
                "package_manager": row.get("package_manager", "unknown"),
                "sdk": row["sdk"],
                "representative_target": None,
                "representative_subtarget": None,
                "compatible_target_subtargets": [],
                "build_status": "blocked",
                "test_status": "not-tested",
                "release_status": "not-staged",
                "reason": row.get("reason") or "no matching official SDK",
            }
        )
        represented.add(key)
    output.sort(key=lambda item: item["id"])
    return output


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--minimum-major", type=int, default=24)
    parser.add_argument("--versions", nargs="*")
    parser.add_argument("--workers", type=int, default=16)
    parser.add_argument("--previous", type=Path)
    args = parser.parse_args()

    versions = args.versions or latest_stable_series(args.minimum_major)
    all_rows: list[dict[str, Any]] = []
    per_version: dict[str, list[str]] = {}
    for version in versions:
        if not VERSION_RE.fullmatch(version):
            raise SystemExit(f"only stable x.y.z releases are accepted: {version}")
        rows, arches = discover_version(version, max(1, args.workers))
        all_rows.extend(rows)
        per_version[version] = arches

    unique_arches = sorted(
        {row["package_architecture"] for row in all_rows if row.get("package_architecture")}
    )
    build_groups = assign_build_groups(all_rows)
    blocked = sum(1 for group in build_groups if group["build_status"] == "blocked")
    document = {
        "schema": 1,
        "generated_at_utc": dt.datetime.now(dt.timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z"),
        "source": ROOT,
        "policy": {
            "version_selection": "latest stable patch of every release series at or above minimum major"
            if not args.versions
            else "explicit stable versions",
            "minimum_major": args.minimum_major,
            "no_hardcoded_supported_architectures": True,
            "support_requires": [
                "build PASS",
                "static validation PASS",
                "emulated or real runtime evidence recorded separately",
            ],
        },
        "firmware_versions": versions,
        "package_architectures_by_version": per_version,
        "summary": {
            "unique_package_architectures": len(unique_arches),
            "target_subtarget_rows": sum(1 for row in all_rows if row["target"] is not None),
            "build_groups": len(build_groups),
            "blocked_build_groups": blocked,
            "build_pass": 0,
            "static_validation_pass": 0,
            "emulated_runtime_pass": 0,
            "real_router_pass": 0,
        },
        "package_architectures": unique_arches,
        "build_groups": build_groups,
        "entries": sorted(
            all_rows,
            key=lambda item: (
                version_key(item["firmware_version"]),
                str(item["target"]),
                str(item["subtarget"]),
                str(item["package_architecture"]),
            ),
        ),
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(document, indent=2, sort_keys=False) + "\n", encoding="utf-8"
    )
    print(
        f"discovered {len(unique_arches)} package architectures, "
        f"{len(build_groups)} build groups, {blocked} blocked"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
