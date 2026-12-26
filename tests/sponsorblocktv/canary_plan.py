"""Isolated SponsorBlockTV x86_64 canary using the production build path.

This is NOT a release plan. All six target outputs are confined to this test
and must never feed incremental publication.
"""
from __future__ import annotations

import argparse
import copy
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))

from common import load_json, save_json
from discover_architectures import inspect_subtarget
from discover_packages import discover
from resolve_build_matrix import resolve

PIN = "1864152619092e781fa36a401960c8e9ae42d6a364c44ee5f0b197ca5f3c0fcc"
RELEASE = "25.12.6"
RELEASE_URL = f"https://downloads.openwrt.org/releases/{RELEASE}"
SDK_URL = f"{RELEASE_URL}/targets/x86/64/openwrt-sdk-{RELEASE}-x86-64_gcc-14.3.0_musl.Linux-x86_64.tar.zst"
SDK_BYTES = 285832189
VERSIONS = {
    "sponsorblocktv": "0.2.0-r4",
    "luci-app-sponsorblocktv": "0.2.0-r7",
    "luci-i18n-sponsorblocktv-vi": "0.2.0-r7",
}


def demand(condition, message):
    if not condition:
        raise ValueError(message)


def plan(out, *, verify_official=False):
    sdk = {
        "sdk_id": "x86-64-x86_64",
        "target": "x86",
        "subtarget": "64",
        "architecture": "x86_64",
        "sdk_url": SDK_URL,
        "sdk_sha256": PIN,
        "profiles_url": f"{RELEASE_URL}/targets/x86/64/profiles.json",
    }
    if verify_official:
        official = inspect_subtarget(RELEASE_URL, "x86", "64")
        demand(official == sdk, "official SDK pin mismatch")
    sdk["compatible_sdk_variants"] = [
        {k: sdk[k] for k in ("target", "subtarget", "sdk_url", "sdk_sha256")}
    ]
    config = load_json(ROOT / "ci/targets.json")
    original, derived = config["tracks"]
    demand(original["id"] == "apk-25" and original["release"] == RELEASE and
           derived["id"] == "ipk-25" and derived["derive_from"] == original["id"],
           "production tracks changed; re-review canary")
    apk = {**original, "release_url": RELEASE_URL, "sdks": [sdk], "discovery_errors": []}
    ipk = {**copy.deepcopy(apk), **derived}
    architectures = {"schema": 1, "build_shards": 1, "max_parallel_builds": 1,
                     "tracks": [apk, ipk]}
    packages = [p for p in discover(ROOT) if p["name"] in VERSIONS]
    demand(len(packages) == 3, "unexpected canary package scope")
    for p in packages:
        version = p["version"]
        if p["name"] == "sponsorblocktv":
            version = (ROOT / p["path"] / "VERSION").read_text().strip()
        demand(f"{version}-r{p['release']}" == VERSIONS[p["name"]],
               f"wrong recipe release: {p['name']}")
        demand(set(p["local_dependencies"]) <= VERSIONS.keys(),
               f"unexpected local dependency: {p['name']}")
    package_data = {"schema": 1, "packages": packages}
    changes = {"schema": 1, "packages": sorted(VERSIONS), "files": [], "global_change": False}
    result = resolve(ROOT, package_data, architectures, None, changes, True,
                     sdk_sizes={(PIN, SDK_URL): SDK_BYTES})
    entries = [entry for shard in result["matrix"]["include"] for entry in shard["entries"]]
    demand(len(result["expected"]) == 6 and not result["reused"] and len(entries) == 2,
           "scope must be six fresh targets in two entries")
    demand({e["format"] for e in entries} == {"apk", "ipk"}, "formats differ")
    for e in entries:
        demand(e["architecture"] == "x86_64" and e["sdk_sha256"] == PIN and
               e["sdk_url"] == SDK_URL and e["firmware"] == RELEASE and
               {p["name"] for p in e["packages"]} == VERSIONS.keys(),
               "unexpected target/package/SDK in canary")
    # Respect the production budget: native backend estimates 290 min per
    # format. Keep independent fresh APK/IPK jobs under the five-hour cap.
    shards = result["matrix"]["include"]
    demand(len(shards) == 2 and all(shard["estimated_minutes"] <= 300 for shard in shards),
           "canary expects one bounded native shard per format")
    out.mkdir(parents=True, exist_ok=True)
    for name, data in (("packages", package_data), ("architectures", architectures),
                       ("plan", result)):
        save_json(out / f"{name}.json", data)
    for shard in shards:
        demand(len(shard["entries"]) == 1, "unexpected paired shard; re-review budget")
        fmt = shard["entries"][0]["format"]
        save_json(out / f"shard-{fmt}.json", shard)
    print("Canary-only plan: 6 fresh targets, two bounded APK/IPK jobs x86_64 + all/noarch")


def verify(evidence):
    verified = load_json(evidence / "verified.json")
    expected = load_json(evidence / "plan.json")["expected"]
    demand(set(verified["entries"]) == set(expected) and len(expected) == 6,
           "unexpected verified target set")
    demand(len(verified["new_assets"]) == len(verified["records"]) == 6 and
           not verified["unsupported"], "missing or unexpected build artifacts")
    for key, entry in verified["entries"].items():
        package = entry["package"]
        demand(entry["status"] == "built" and entry["sdk_sha256"] == PIN and
               entry["control"]["Version"] == VERSIONS[package],
               f"wrong verified artifact: {key}")
        deps = entry["control"].get("Depends", "").replace(" ", "").replace("(", "").replace(")", "")
        if package == "luci-app-sponsorblocktv":
            demand("sponsorblocktv>=0.2.0-r4" in deps, "backend requirement missing")
        if package == "luci-i18n-sponsorblocktv-vi":
            demand("luci-app-sponsorblocktv>=0.2.0-r7" in deps, "LuCI requirement missing")
    print("PASS: exactly six verified outputs, expected versions, native module and dependency closure; NO publication")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("plan", "verify"))
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--verify-official", action="store_true")
    args = parser.parse_args()
    if args.mode == "plan":
        plan(args.output, verify_official=args.verify_official)
    else:
        verify(args.output)


if __name__ == "__main__":
    main()
