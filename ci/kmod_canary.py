#!/usr/bin/env python3
"""A narrow, quarantined GitHub-runner experiment. Never publish its artifacts."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import platform
import subprocess
import tarfile
import time
from pathlib import Path

from build_sdk import apk_tool, download, extract_sdk
from common import sha256_file
from discover_packages import discover
from package_formats import apk_payload_files, normalize_apk_metadata
from resolve_build_matrix import build_pipeline_fingerprint, package_fingerprint, state_key
from verify_packages import verify_record

ROOT = Path(__file__).resolve().parents[1]
BASE = "fcf01a5605f7540560b66fbd9a9158fb218b44be"
SDK_SHA = "80672030b3ff8ac7f089f9b7309f663ab9387f2cda63896ade5353c36e8d2fa2"
SDK_URL = "https://downloads.openwrt.org/releases/25.12.6/targets/octeon/generic/openwrt-sdk-25.12.6-octeon-generic_gcc-14.3.0_musl.Linux-x86_64.tar.zst"
ARCH = "mips64_octeonplus"
SDK_ID = "octeon-generic-mips64_octeonplus"
ROOTS = {
    "warp": "all",
    "luci-app-warp": "all",
    "luci-i18n-warp-vi": "all",
    "sponsorblocktv": ARCH,
    "luci-app-sponsorblocktv": "all",
    "luci-i18n-sponsorblocktv-vi": "all",
}
SNAPSHOTS = {".config", "Makefile", "Config-build.in", "include/toplevel.mk",
             "tmp/.packageinfo", "tmp/.packagedeps", "tmp/.config-package.in",
             "tmp/.packageauxvars", "tmp/.packageusergroup", "tmp/.config-target.in", "tmp/.config-feeds.in"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def save(path, data):
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def git_head():
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()


def make_entry(mode):
    """Construct exactly six targets using normal planner identity functions."""
    require(mode in ("apk", "ipk"), "invalid format")
    all_packages = {p["name"]: p for p in discover(ROOT)}
    require(set(all_packages) == set(ROOTS), "source package inventory drift")
    for name, arch in ROOTS.items():
        require(all_packages[name]["kind"] == ("universal" if arch == "all" else "native"), "package architecture drift: " + name)
    track = next(t for t in read(ROOT / "ci/targets.json")["tracks"] if t["id"] == mode + "-25")
    track = {**track, "series": "25.12", "release": "25.12.6"}
    sdk = {"sdk_url": SDK_URL, "sdk_sha256": SDK_SHA, "sdk_id": SDK_ID, "architecture": ARCH,
           "target": "octeon", "subtarget": "generic"}
    pipeline = build_pipeline_fingerprint(ROOT)
    packages = []
    for name, arch in sorted(ROOTS.items()):
        packages.append({
            "name": name,
            "published_architecture": arch,
            "state_key": state_key(track, arch, "universal" if arch == "all" else SDK_ID, name),
            "fingerprint": package_fingerprint(ROOT, all_packages[name], all_packages, track, sdk, arch, pipeline),
            "format": mode,
        })
    return {
        **sdk, "id": f"{mode}-25-25.12.6-{ARCH}-{SDK_SHA[:10]}", "track": track["id"],
        "vendor": track["vendor"], "series": track["series"], "firmware": track["release"],
        "abi_family": track["abi_family"], "manager": track["manager"], "format": track["format"],
        "sdk_mode": track["sdk_mode"], "compatible_firmwares": track["compatible_firmwares"],
        "packages": packages,
    }


def member_name(name):
    while name.startswith("./"):
        name = name[2:]
    name = name.rstrip("/")
    require(not name.startswith("/") and ".." not in Path(name).parts, "unsafe tar path")
    return name or "."


def tar_manifest(data):
    """Compare payload/control bytes, path, type, ownership, permissions and links.
    Ignore tar ordering/header timestamps only; do not unpack a tar archive.
    """
    result = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:*") as tar:
        for member in tar:
            name = member_name(member.name)
            require(name not in result, "duplicate archive entry " + name)
            record = {
                "type": member.type.decode("ascii"), "mode": member.mode,
                "uid": member.uid, "gid": member.gid, "uname": member.uname, "gname": member.gname,
                "link": member.linkname, "size": member.size,
                "pax": {k: v for k, v in member.pax_headers.items() if k not in {"mtime", "atime", "ctime"}},
            }
            if member.isfile():
                body = tar.extractfile(member)
                require(body is not None, "missing archive file data")
                record["sha256"] = hashlib.sha256(body.read()).hexdigest()
            else:
                require(member.isdir() or member.issym() or member.islnk(), "unsupported tar member type")
            result[name] = record
    require(bool(result), "empty tar archive")
    return result


def ipk_members(package):
    data = package.read_bytes()
    members = {}
    if data.startswith(b"!<arch>\n"):
        offset = 8
        while offset < len(data):
            header = data[offset:offset + 60]
            require(len(header) == 60 and header[-2:] == b"`\n", "invalid ar member")
            name = header[:16].decode("ascii").strip().rstrip("/")
            size = int(header[48:58].decode("ascii").strip())
            offset += 60
            require(name and "/" not in name and name not in members and size >= 0 and offset + size <= len(data),
                    "invalid IPK ar entry")
            members[name] = data[offset:offset + size]
            offset += size + size % 2
        require(offset == len(data), "invalid IPK ar padding")
    else:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:*") as tar:
            for member in tar:
                name = member_name(member.name)
                require(member.isfile() and name not in members, "invalid IPK outer member")
                body = tar.extractfile(member)
                require(body is not None, "invalid IPK outer data")
                members[name] = body.read()
    require(members.get("debian-binary") == b"2.0\n", "unexpected IPK format marker")
    controls = [k for k in members if k.startswith("control.tar.")]
    payloads = [k for k in members if k.startswith("data.tar.")]
    require(len(controls) == len(payloads) == 1 and len(members) == 3, "unexpected IPK member inventory")
    return {"control": tar_manifest(members[controls[0]]), "payload": tar_manifest(members[payloads[0]])}


def apk_manifest(package, apk):
    tool = str(apk)
    subprocess.run([tool, "--allow-untrusted", "verify", str(package)], check=True, capture_output=True)
    document = json.loads(subprocess.check_output([tool, "adbdump", "--format", "json", str(package)]))
    require(isinstance(document, dict) and "info" in document and "paths" in document, "invalid APK metadata")
    normalize_apk_metadata(document)
    apk_payload_files(document)
    # Package identity hash is an archive aggregate. File hashes remain exact.
    # Origin remains exact (same source checkout path on both runners).
    document["info"].pop("hashes", None)
    for directory in document["paths"]:
        for item in directory.get("files", []):
            item.pop("mtime", None)
    return document


def record_semantics(result, packages, apk):
    require(not result.get("unsupported"), "unsupported targets in six-package canary")
    records = result["built"]
    require(len(records) == 6 and set(r["name"] for r in records) == set(ROOTS), "unexpected build package scope")
    manifests = {}
    assets = {r["asset"] for r in records}
    require({p.name for p in packages.iterdir()} == assets, "extra/missing build asset")
    for record in records:
        name = record["name"]
        require(record["published_architecture"] == ROOTS[name], "published architecture drift")
        require(Path(record["asset"]).name == record["asset"], "unsafe asset")
        asset = packages / record["asset"]
        verified = verify_record(record, packages)
        semantic = apk_manifest(asset, apk) if record["format"] == "apk" else ipk_members(asset)
        if record["format"] == "apk":
            require(normalize_apk_metadata(semantic) == verified["control"], "APK control report mismatch")
            require(apk_payload_files(semantic) == verified["payload_files"], "APK payload report mismatch")
        manifests[name] = {"record": verified, "semantic": semantic, "semantic_sha256": digest(semantic)}
    return manifests


def run(mode, arm, output, scratch):
    require(arm in ("baseline", "optimized"), "invalid experiment arm")
    output.mkdir(parents=True, exist_ok=False)
    scratch.mkdir(parents=True, exist_ok=False)
    entry = make_entry(mode)
    save(output / "entry.json", entry)
    env = {k: v for k, v in os.environ.items() if not k.startswith("RUSTWRT_")}
    # No production cache restore, no binary/prebuilt/ccache reuse; each runner
    # downloads the same pinned SDK once before the timed independent build.
    cache = scratch / "sdk-cache"
    cache.mkdir()
    archive = cache / (SDK_SHA + ".tar")
    start = time.monotonic()
    download(SDK_URL, archive, SDK_SHA)
    env["RUSTWRT_SDK_CACHE_DIR"] = str(cache)
    env["RUSTWRT_PREBUILT_CACHE_DIR"] = str(scratch / "prebuilt")
    # Avoid default runner cargo registry reuse; isolated per arm. Toolchain is
    # pinned and handled by ordinary builder, not custom build commands.
    env["CARGO_HOME"] = str(scratch / "cargo")
    env["PYTHONUNBUFFERED"] = "1"
    env["CARGO_TERM_COLOR"] = "never"
    print("Runner:", platform.platform(), "CPU:", os.cpu_count(), flush=True)
    setup_seconds = time.monotonic() - start
    flag = "--experiment-kmod-" + ("baseline" if arm == "baseline" else "closure")
    command = ["python", "ci/build_sdk.py", "--entry", str(output / "entry.json"), "--output", str(output / "build"), flag]
    start = time.monotonic()
    milestones = []
    with (output / "build.log").open("w", encoding="utf-8") as log:
        proc = subprocess.Popen(command, cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
        for line in proc.stdout:
            if line.startswith(("+ make defconfig", "+ make package/feeds/base/openssl/compile", "+ cargo ", "+ make rustwrt-ci-compile")):
                milestones.append({"command": line.strip(), "seconds_from_start": time.monotonic() - start})
            log.write(line)
            print(line, end="", flush=True)
        code = proc.wait()
    seconds = time.monotonic() - start
    timing = {"source_sha": git_head(), "mode": mode, "arm": arm, "build_seconds": seconds,
              "sdk_download_seconds": setup_seconds, "returncode": code, "cpu_count": os.cpu_count(),
              "runner_platform": platform.platform(), "sdk_sha256": SDK_SHA, "milestones": milestones}
    save(output / "timing.json", timing)
    require(code == 0, "native builder failed")
    result = read(output / "build/result.json")
    require(result["entry"] == {k: v for k, v in entry.items() if k != "packages"}, "entry identity changed")
    for record in result["built"]:
        require(record["format"] == mode, "artifact mode drift")
    # Decode using apk tooling from these same verified SDK bytes.
    apk = None
    if mode == "apk":
        require(sha256_file(archive) == SDK_SHA, "SDK archive changed")
        sdk = extract_sdk(archive, scratch / "inspect-sdk")
        apk = apk_tool(sdk)
        require(apk is not None, "missing SDK APK tool")
    manifests = record_semantics(result, output / "build/packages", apk)
    status = result.get("kmod_optimization", {}).get("status")
    save(output / "evidence.json", {"timing": timing, "optimization": result.get("kmod_optimization"), "packages": manifests})
    require(status == arm, f"{arm} experiment failed closed with status {status}; not optimization success")


def verify_arm(folder, mode, arm, apk=None):
    report = read(folder / "evidence.json")
    require(report["timing"]["source_sha"] == git_head(), "source SHA mismatch")
    require(report["timing"]["sdk_sha256"] == SDK_SHA and report["timing"]["mode"] == mode and report["timing"]["arm"] == arm, "arm identity mismatch")
    require(report["timing"]["returncode"] == 0, "builder returncode mismatch")
    require(report["optimization"]["status"] == arm, f"{mode}/{arm} status {report['optimization']['status']}: {report['optimization'].get('reason', 'no reason')}")
    entry = make_entry(mode)
    require(read(folder / "entry.json") == entry, "entry source/fingerprint mismatch")
    result = read(folder / "build/result.json")
    require(result["kmod_optimization"] == report["optimization"], "optimization evidence mismatch")
    require(len(result["built"]) == 6 and not result["unsupported"], "unexpected output count")
    require(set(report["packages"]) == set(ROOTS), "package scope mismatch")
    for name, package in report["packages"].items():
        record = package["record"]
        require(record["name"] == name and record["published_architecture"] == ROOTS[name] and record["format"] == mode, "package identity mismatch")
        require(any(x["asset"] == record["asset"] and x["sha256"] == record["sha256"] for x in result["built"]), "record provenance mismatch")
        require(Path(record["asset"]).name == record["asset"], "unsafe asset")
        p = folder / "build/packages" / record["asset"]
        actual = verify_record(record, p.parent)
        require(actual["control"] == record["control"] and actual["payload_files"] == record["payload_files"], "independent package report mismatch")
        require(digest(package["semantic"]) == package["semantic_sha256"], "semantic evidence digest mismatch")
        if mode == "ipk":
            require(ipk_members(p) == package["semantic"], "independent IPK semantic evidence mismatch")
        else:
            require(apk is not None, "missing independent APK verification tool")
            observed = apk_manifest(p, apk)
            require(observed == package["semantic"], "independent APK semantic evidence mismatch")
            require(normalize_apk_metadata(observed) == record["control"] and apk_payload_files(observed) == record["payload_files"], "independent APK record mismatch")
    return report


def compare(source, output, apk):
    summary = {"scope": "one pinned Octeon SDK; 6 targets per format (1 native, 5 universal including WARP backend); no stable publication",
               "sdk_sha256": SDK_SHA, "source_sha": git_head(), "formats": {}, "errors": [],
               "timing_note": "One cold build per arm on separate GitHub-hosted runners; includes feeds/dependency downloads and guard overhead, excludes pre-download of pinned SDK. Not a controlled repeated benchmark.",
               "normalizations": "APK package aggregate hashes and file mtime; IPK archive ordering/compression and timestamps. Preserve payload bytes, ACL/mode, ownership/link and control/scripts."}
    for mode in ("apk", "ipk"):
        try:
            baseline = verify_arm(source / f"kmod-canary-evidence-{mode}-baseline", mode, "baseline", apk)
            optimized = verify_arm(source / f"kmod-canary-evidence-{mode}-optimized", mode, "optimized", apk)
            base, opt = baseline["optimization"], optimized["optimization"]
            require(set(base["baseline_signature"]) == SNAPSHOTS, "incomplete baseline signature")
            require(base["baseline_signature"] == opt["baseline_signature"], "independent baseline signature mismatch")
            proof = opt["proof"]
            require(proof["result"] == "configuration-proof-only" and proof["candidate_kmods"] < proof["baseline_kmods"], "missing reduction proof")
            require(proof["kernel_identity_sha256"] == base["kernel_identity_sha256"], "independent kernel ABI mismatch")
            require(set(proof["roots"]) == set(ROOTS) and "package/feeds/base/openssl/compile" in proof["extra_make_roots"], "native root scope proof mismatch")
            compared = {}
            for name in sorted(ROOTS):
                left = baseline["packages"][name]
                right = optimized["packages"][name]
                require(left["semantic"] == right["semantic"], "semantic payload/control mismatch: " + name)
                for key in ("state_key", "fingerprint", "published_architecture", "control", "payload_files", "abi_dependencies"):
                    require(left["record"][key] == right["record"][key], f"package {name} {key} differs")
                compared[name] = {"semantic_sha256": left["semantic_sha256"], "archive_sha256_equal": left["record"]["sha256"] == right["record"]["sha256"]}
            b, c = baseline["timing"], optimized["timing"]
            summary["formats"][mode] = {"status": "native-semantic-pass", "proof": proof, "packages": compared,
                "baseline_seconds": b["build_seconds"], "optimized_seconds": c["build_seconds"],
                "wall_seconds_saved": b["build_seconds"] - c["build_seconds"],
                "baseline_milestones": b.get("milestones", []), "optimized_milestones": c.get("milestones", []),
                "runner_specs_match": b["cpu_count"] == c["cpu_count"] and b["runner_platform"] == c["runner_platform"],
                "speedup_observed": c["build_seconds"] < b["build_seconds"],
                "baseline_sdk_download_seconds": b["sdk_download_seconds"], "optimized_sdk_download_seconds": c["sdk_download_seconds"],
                "runner_baseline": {"cpu": b["cpu_count"], "platform": b["runner_platform"]},
                "runner_optimized": {"cpu": c["cpu_count"], "platform": c["runner_platform"]}}
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
            summary["errors"].append(f"{mode}: {type(error).__name__}: {error}")
    summary["result"] = "PASS" if not summary["errors"] and len(summary["formats"]) == 2 else "FAIL"
    save(output, summary)
    print(json.dumps(summary, indent=2))
    require(summary["result"] == "PASS", "experimental comparison failed; no activation")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    r = sub.add_parser("run")
    r.add_argument("--mode", choices=("apk", "ipk"), required=True)
    r.add_argument("--arm", choices=("baseline", "optimized"), required=True)
    r.add_argument("--output", type=Path, required=True)
    r.add_argument("--scratch", type=Path, required=True)
    c = sub.add_parser("compare")
    c.add_argument("--input", type=Path, required=True)
    c.add_argument("--output", type=Path, required=True)
    c.add_argument("--scratch", type=Path, required=True)
    args = parser.parse_args()
    if args.action == "run":
        run(args.mode, args.arm, args.output.resolve(), args.scratch.resolve())
    else:
        scratch = args.scratch.resolve()
        scratch.mkdir(parents=True, exist_ok=False)
        apk = None
        try:
            archive = scratch / "sdk.tar"
            download(SDK_URL, archive, SDK_SHA)
            apk = apk_tool(extract_sdk(archive, scratch / "extract"))
        except (OSError, RuntimeError, subprocess.SubprocessError) as error:
            print(f"Independent APK inspection unavailable: {error}", flush=True)
        compare(args.input.resolve(), args.output.resolve(), apk)


if __name__ == "__main__":
    main()
