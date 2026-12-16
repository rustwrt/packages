#!/usr/bin/env python3
"""Execute SponsorBlockTV builds from architecture-matrix.json.

This runner never claims support from discovery alone.  Every build group keeps
separate build, static, emulated-runtime and real-router states.  Missing SDKs
remain explicit blocked/not-started rows instead of disappearing from reports.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path
from typing import Any


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def run(
    command: list[str],
    *,
    cwd: Path | None = None,
    log: Path | None = None,
    env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    proc = subprocess.run(
        command,
        cwd=cwd,
        env=env,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    if log:
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text(proc.stdout, encoding="utf-8", errors="replace")
    if proc.returncode:
        raise RuntimeError(
            f"command failed ({proc.returncode}): {' '.join(command)}"
            + (f"; see {log}" if log else f"\n{proc.stdout[-4000:]}")
        )
    return proc


def parse_sdk_map(items: list[str]) -> dict[str, Path]:
    result = {}
    for item in items:
        if "=" not in item:
            raise SystemExit(f"--local-sdk must be KEY=PATH: {item}")
        key, value = item.split("=", 1)
        result[key] = Path(value).expanduser().resolve()
    return result


def choose_sdk(group: dict[str, Any], local: dict[str, Path]) -> Path | None:
    keys = (
        group["id"],
        f"{group['firmware_version']}:{group['package_architecture']}",
        group["firmware_version"],
    )
    for key in keys:
        if key in local:
            return local[key]
    return None


def download_sdk(group: dict[str, Any], cache: Path) -> Path:
    sdk = group["sdk"]
    if sdk.get("status") != "available" or not sdk.get("sha256"):
        raise RuntimeError("official SDK URL/checksum is unavailable")
    archive = cache / "archives" / sdk["filename"]
    archive.parent.mkdir(parents=True, exist_ok=True)
    if not archive.exists():
        temporary = archive.with_suffix(archive.suffix + ".partial")
        with urllib.request.urlopen(sdk["url"], timeout=120) as response, temporary.open(
            "wb"
        ) as output:
            shutil.copyfileobj(response, output)
        temporary.replace(archive)
    actual = sha256(archive)
    if actual != sdk["sha256"]:
        raise RuntimeError(f"SDK checksum mismatch: {actual} != {sdk['sha256']}")

    destination = cache / "extracted" / sdk["sha256"][:20]
    if destination.exists():
        children = [path for path in destination.iterdir() if path.is_dir()]
        if len(children) == 1:
            return children[0]
        if (destination / "Makefile").exists():
            return destination
        shutil.rmtree(destination)
    destination.mkdir(parents=True)
    run(["tar", "-xf", str(archive), "-C", str(destination)])
    children = [path for path in destination.iterdir() if path.is_dir()]
    return children[0] if len(children) == 1 else destination


def configure_feed(sdk: Path, source: Path) -> None:
    feeds = sdk / "feeds.conf.default"
    marker = f"src-link sponsorblocktv {source}"
    contents = feeds.read_text(encoding="utf-8")
    cleaned = "\n".join(
        line
        for line in contents.splitlines()
        if not line.startswith("src-link sponsorblocktv ")
    )
    feeds.write_text(cleaned.rstrip() + "\n" + marker + "\n", encoding="utf-8")
    if (
        (sdk / "feeds/packages/lang/rust/rust-package.mk").is_file()
        and (sdk / "feeds/luci").is_dir()
    ):
        run(["./scripts/feeds", "update", "sponsorblocktv"], cwd=sdk)
    else:
        run(["./scripts/feeds", "update", "-a"], cwd=sdk)
    for package in (
        "sponsorblocktv",
        "luci-app-sponsorblocktv",
        "luci-i18n-sponsorblocktv-vi",
    ):
        run(
            ["./scripts/feeds", "install", "-f", "-p", "sponsorblocktv", package],
            cwd=sdk,
        )
    run(["make", "defconfig"], cwd=sdk)


def find_artifacts(sdk: Path, group: dict[str, Any]) -> list[Path]:
    version = "0.2.0-r2"
    arch = group["package_architecture"]
    manager = group["package_manager"]
    patterns = (
        [f"sponsorblocktv_{version}_{arch}.ipk", f"luci-app-sponsorblocktv_{version}_all.ipk"]
        if manager == "OPKG"
        else [
            f"sponsorblocktv-{version}-{arch.replace('_', '_')}.apk",
            f"luci-app-sponsorblocktv-{version}-noarch.apk",
        ]
    )
    found = []
    for pattern in patterns:
        matches = sorted((sdk / "bin").rglob(pattern))
        if not matches and pattern.startswith("sponsorblocktv"):
            # OpenWrt APK keeps hyphens in filenames but normalizes arch metadata.
            matches = sorted((sdk / "bin").rglob(f"sponsorblocktv-{version}-*.apk"))
        if matches:
            found.append(matches[-1])
    root = [path for path in found if path.name.startswith(("sponsorblocktv_", "sponsorblocktv-"))]
    if not root:
        raise RuntimeError(f"no SponsorBlockTV artifact found for {group['id']}")
    return found


def extract_ipk(package: Path, destination: Path) -> None:
    with tarfile.open(package, "r:*") as outer:
        member = next(
            item
            for item in outer.getmembers()
            if item.name.lstrip("./").startswith("data.tar")
        )
        payload = outer.extractfile(member)
        if payload is None:
            raise RuntimeError(f"missing IPK payload: {package}")
        suffix = ".tar.gz" if member.name.endswith(".gz") else ".tar"
        temporary = destination / ("payload" + suffix)
        temporary.write_bytes(payload.read())
    with tarfile.open(temporary, "r:*") as archive:
        archive.extractall(destination)
    temporary.unlink()


def find_apk_tool(sdk: Path) -> Path:
    candidates = list((sdk / "staging_dir" / "host" / "bin").glob("apk"))
    if not candidates:
        raise RuntimeError(f"SDK apk tool not found: {sdk}")
    return candidates[0]


def extract_package(package: Path, destination: Path, sdk: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    if package.suffix == ".ipk":
        extract_ipk(package, destination)
    else:
        run(
            [
                str(find_apk_tool(sdk)),
                "--allow-untrusted",
                "extract",
                "--destination",
                str(destination),
                str(package),
            ]
        )


def readelf_values(path: Path) -> tuple[dict[str, str], list[str]]:
    header = run(["readelf", "-h", str(path)]).stdout
    dynamic = run(["readelf", "-d", str(path)]).stdout
    fields = {}
    for line in header.splitlines():
        if ":" in line:
            key, value = (part.strip() for part in line.split(":", 1))
            if key in ("Class", "Data", "Machine"):
                fields[key.lower()] = value
    needed = sorted(
        set(re.findall(r"\(NEEDED\).*?\[([^\]]+)\]", dynamic))
    )
    return fields, needed


def validate_payload(package: Path, sdk: Path, group: dict[str, Any], output: Path) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="sbtv-validate-") as temporary:
        root = Path(temporary)
        extract_package(package, root, sdk)
        library = root / "usr/lib/sponsorblocktv"
        engine = root / "usr/sbin/sponsorblocktv-engine"
        bridge = root / "usr/sbin/sponsorblocktv-cast-bridge"
        abi_root = library / "abi"
        if not engine.is_file() or not bridge.is_file() or not abi_root.is_dir():
            raise RuntimeError("required Rust/native payload is absent")

        engine_elf, engine_needed = readelf_values(engine)
        native_rows = []
        for manifest_path in sorted(abi_root.glob("*/module.json")):
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            module = manifest_path.parent / "sponsorblocktv_uclient.so"
            if not module.is_file():
                raise RuntimeError(f"module missing for {manifest_path}")
            elf, needed = readelf_values(module)
            if needed != sorted(manifest["abi"]["needed"]):
                raise RuntimeError(f"DT_NEEDED mismatch: {manifest_path}")
            if sha256(module) != manifest["sha256"]:
                raise RuntimeError(f"module checksum mismatch: {manifest_path}")
            if manifest["package_architecture"] != group["package_architecture"]:
                raise RuntimeError(f"module package architecture mismatch: {manifest_path}")
            if (
                elf.get("class") != manifest["elf"].get("class")
                or elf.get("machine") != manifest["elf"].get("machine")
                or elf.get("data") != manifest["elf"].get("data")
            ):
                raise RuntimeError(f"ELF header mismatch: {manifest_path}")
            native_rows.append(
                {
                    "abi_id": manifest["abi"]["id"],
                    "needed": needed,
                    "sha256": manifest["sha256"],
                    "elf": elf,
                }
            )
        if not native_rows:
            raise RuntimeError("native ABI bundle has no valid modules")

        ucode_files = sorted(library.glob("*.uc"))
        ucode_tool = sdk / "staging_dir/host/bin/ucode"
        ucode_status = "not-tested"
        if ucode_tool.is_file():
            for source in ucode_files:
                run([str(ucode_tool), "-cmodule", str(source), "-o", os.devnull])
            ucode_status = "PASS"

        report = {
            "artifact": package.name,
            "sha256": sha256(package),
            "bytes": package.stat().st_size,
            "package_manager": group["package_manager"],
            "package_architecture": group["package_architecture"],
            "engine_elf": engine_elf,
            "engine_needed": engine_needed,
            "native_modules": native_rows,
            "ucode_syntax": ucode_status,
            "build": "PASS",
            "static_validation": "PASS",
            "emulated_runtime": "not-tested",
            "real_router": "not-tested",
            "install_upgrade": "not-tested",
            "https_tls": "not-tested",
            "signature": "not-signed-sandbox",
            "release": "sandbox-only",
        }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report


def build_group(
    group: dict[str, Any],
    sdk: Path,
    source: Path,
    sandbox: Path,
    jobs: int,
    bundle: Path | None,
) -> dict[str, Any]:
    logdir = sandbox / "logs" / group["id"]
    configure_feed(sdk, source)
    make_vars = []
    if bundle:
        make_vars.append(f"SPONSORBLOCKTV_NATIVE_BUNDLE_DIR={bundle}")
    run(
        ["make", "package/sponsorblocktv/clean"],
        cwd=sdk,
        log=logdir / "clean.log",
    )
    run(
        [
            "make",
            f"-j{jobs}",
            "V=s",
            "package/sponsorblocktv/compile",
            *make_vars,
        ],
        cwd=sdk,
        log=logdir / "sponsorblocktv.log",
    )
    run(
        ["make", f"-j{jobs}", "V=s", "package/luci-app-sponsorblocktv/compile"],
        cwd=sdk,
        log=logdir / "luci-app.log",
    )
    run(
        [
            "make",
            f"-j{jobs}",
            "V=s",
            "package/luci-i18n-sponsorblocktv-vi/compile",
        ],
        cwd=sdk,
        log=logdir / "luci-i18n.log",
    )

    artifact_dir = sandbox / "artifacts" / group["id"]
    artifact_dir.mkdir(parents=True, exist_ok=True)
    reports = []
    copied = []
    for artifact in find_artifacts(sdk, group):
        target = artifact_dir / artifact.name
        shutil.copy2(artifact, target)
        copied.append(target.name)
        if artifact.name.startswith(("sponsorblocktv_", "sponsorblocktv-")):
            reports.append(
                validate_payload(
                    target,
                    sdk,
                    group,
                    sandbox / "validation" / f"{group['id']}.json",
                )
            )
    return {"artifacts": copied, "reports": reports}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--matrix", required=True, type=Path)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--sandbox", required=True, type=Path)
    parser.add_argument("--local-sdk", action="append", default=[])
    parser.add_argument("--select", action="append", default=[])
    parser.add_argument("--download-missing", action="store_true")
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--jobs", type=int, default=2)
    parser.add_argument("--native-bundle", type=Path)
    args = parser.parse_args()

    matrix = json.loads(args.matrix.read_text(encoding="utf-8"))
    local = parse_sdk_map(args.local_sdk)
    selectors = [re.compile(item) for item in args.select]
    groups = [
        group
        for group in matrix["build_groups"]
        if not selectors or any(regex.search(group["id"]) for regex in selectors)
    ]
    args.sandbox.mkdir(parents=True, exist_ok=True)
    plan = []
    for group in groups:
        sdk = choose_sdk(group, local)
        if sdk is None and args.download_missing:
            try:
                sdk = download_sdk(group, args.sandbox / "sdk-cache")
            except Exception as exc:
                group["build_status"] = "blocked"
                group["reason"] = str(exc)
        row = {
            "group": group["id"],
            "sdk": str(sdk) if sdk else None,
            "status": "planned" if sdk else "blocked-no-sdk",
        }
        if args.execute and sdk:
            try:
                result = build_group(
                    group,
                    sdk,
                    args.source.resolve(),
                    args.sandbox,
                    max(1, args.jobs),
                    args.native_bundle.resolve() if args.native_bundle else None,
                )
                group["build_status"] = "PASS"
                group["test_status"] = "static-validation-PASS"
                group["release_status"] = "sandbox-only"
                row.update(status="PASS", **result)
            except Exception as exc:
                group["build_status"] = "FAIL"
                group["test_status"] = "not-tested"
                group["release_status"] = "not-staged"
                group["reason"] = str(exc)
                row.update(status="FAIL", error=str(exc))
        plan.append(row)

    matrix["summary"]["build_pass"] = sum(
        group["build_status"] == "PASS" for group in matrix["build_groups"]
    )
    matrix["summary"]["static_validation_pass"] = sum(
        group["test_status"] == "static-validation-PASS"
        for group in matrix["build_groups"]
    )
    args.matrix.write_text(json.dumps(matrix, indent=2) + "\n", encoding="utf-8")
    (args.sandbox / "build-plan.json").write_text(
        json.dumps(plan, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps({"groups": len(groups), "plan": plan}, indent=2))
    return 1 if any(row["status"] == "FAIL" for row in plan) else 0


if __name__ == "__main__":
    raise SystemExit(main())
