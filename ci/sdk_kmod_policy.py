"""Versioned, explicitly planned kernel-packaging policy.

The policy is selected before dispatch; users cannot vary it through runner
environment. Future SDK qualification is a reviewed source change, not a
hardcoded list of modules.
"""
from __future__ import annotations

import re

BASELINE = "baseline-v1"
GUARDED = "guarded-kmod-v1"
GUARD_RESERVE_MINUTES = 7
OCTEON_SHA = "80672030b3ff8ac7f089f9b7309f663ab9387f2cda63896ade5353c36e8d2fa2"
OCTEON_URL = ("https://downloads.openwrt.org/releases/25.12.6/targets/octeon/generic/"
              "openwrt-sdk-25.12.6-octeon-generic_gcc-14.3.0_musl.Linux-x86_64.tar.zst")
QUALIFIED_SDK = {"sdk_sha256": OCTEON_SHA, "sdk_url": OCTEON_URL,
                 "sdk_id": "octeon-generic-mips64_octeonplus", "target": "octeon",
                 "subtarget": "generic", "architecture": "mips64_octeonplus",
                 "firmware": "25.12.6", "series": "25.12", "abi_family": "25.x"}
QUALIFIED_MODES = {
    ("apk", "standard", "apk", "apk-25", "openwrt"),
    ("ipk", "kwrt-opkg", "opkg", "ipk-25", "kwrt"),
}
# Exact SDK ABI/mode and application root families verified by native
# independent baseline/candidate runs. Selection subsets still must pass the
# actual native graph proof; no static kmod allow/deny list is used.
QUALIFIED_ROOTS = frozenset({
    "warp", "luci-app-warp", "luci-i18n-warp-vi",
    "sponsorblocktv", "luci-app-sponsorblocktv", "luci-i18n-sponsorblocktv-vi",
})
SHA = re.compile(r"[a-f0-9]{64}\Z")
SIGNATURE_FIELDS = frozenset({
    ".config", "Makefile", "Config-build.in", "include/toplevel.mk",
    "tmp/.packageinfo", "tmp/.packagedeps", "tmp/.config-package.in",
    "tmp/.packageauxvars", "tmp/.packageusergroup", "tmp/.config-target.in",
    "tmp/.config-feeds.in",
})


def qualified(entry: dict) -> bool:
    roots = {str(p["name"]) for p in entry["packages"]}
    return (all(entry.get(field) == value for field, value in QUALIFIED_SDK.items())
            and tuple(entry.get(field) for field in ("format", "sdk_mode", "manager", "track", "vendor")) in QUALIFIED_MODES
            and bool(roots) and roots <= QUALIFIED_ROOTS)


def annotate_policy(matrix: list[dict], budget: int) -> None:
    """Reserve pre/post proof time before optional cache waiting."""
    for shard in matrix:
        cost = int(shard.get("estimated_minutes", budget))
        for entry in shard["entries"]:
            entry["kmod_policy"] = BASELINE
            if qualified(entry) and cost + GUARD_RESERVE_MINUTES <= budget:
                entry["kmod_policy"] = GUARDED
                cost += GUARD_RESERVE_MINUTES
        shard["estimated_minutes"] = cost


def validate_result_policy(entry: dict, result: dict) -> bool:
    """Accept only explicit, status-specific evidence for the planned policy."""
    try:
        if not isinstance(result, dict) or not isinstance(result.get("entry", {}), dict):
            return False
        records = []
        for kind in ("built", "unsupported"):
            values = result.get(kind, [])
            if not isinstance(values, list) or any(not isinstance(record, dict) for record in values):
                return False
            records.extend(values)
        policy = entry.get("kmod_policy")
        info = result.get("kmod_optimization")
        # Historical plans/results remain valid, but unplanned experiments or
        # forged per-record optimization claims must not reach publication.
        if policy is None:
            return ("kmod_optimization" not in result
                    and "kmod_policy" not in result.get("entry", {})
                    and all("build_optimization" not in record for record in records))
        if result.get("entry", {}).get("kmod_policy") != policy or not isinstance(info, dict):
            return False
        if info.get("policy") != policy:
            return False
        status = info.get("status")
        if policy == BASELINE:
            valid = status == "baseline" and set(info) == {"policy", "status"}
        elif policy == GUARDED and qualified(entry):
            if status == "optimized":
                proof = info.get("proof")
                signature = info.get("baseline_signature")
                if (set(info) != {"policy", "status", "proof", "baseline_signature"}
                        or not isinstance(proof, dict) or not isinstance(signature, dict)):
                    return False
                integers = {"baseline_kmods", "candidate_kmods", "selected_non_kmods",
                            "active_runtime_packages", "hidden_sdk_defaults_without_metadata",
                            "dag_nodes", "dag_edges", "frozen_kernel_files"}
                digests = {"kernel_identity_sha256", "runtime_sha256", "dag_sha256", "candidate_kmod_sha256"}
                if set(proof) != integers | digests | {"result", "roots", "extra_make_roots"}:
                    return False
                roots = sorted(str(p["name"]) for p in entry["packages"])
                observed_roots = proof["roots"]
                extra_roots = (["package/feeds/base/openssl/compile"]
                               if any("sponsorblocktv" in name for name in roots) else [])
                valid = (all(type(proof[field]) is int and proof[field] >= 0 for field in integers)
                         and proof["baseline_kmods"] > proof["candidate_kmods"] > 0
                         and proof["active_runtime_packages"] > 0 and proof["dag_nodes"] > 0
                         and proof["frozen_kernel_files"] > 0
                         and isinstance(observed_roots, list) and all(isinstance(x, str) for x in observed_roots)
                         and sorted(observed_roots) == roots
                         and proof["extra_make_roots"] == extra_roots
                         and proof["result"] == "configuration-proof-only"
                         and all(isinstance(proof[field], str) and SHA.fullmatch(proof[field]) for field in digests)
                         and set(signature) == SIGNATURE_FIELDS
                         and all(isinstance(v, str) and SHA.fullmatch(v) for v in signature.values()))
            elif status == "no-kernel":
                valid = (set(info) == {"policy", "status", "dag_sha256"}
                         and isinstance(info["dag_sha256"], str) and bool(SHA.fullmatch(info["dag_sha256"])))
            else:
                valid = (status == "fallback" and set(info) == {"policy", "status", "reason", "rollback_status"}
                         and isinstance(info["reason"], str) and 0 < len(info["reason"]) <= 500
                         and info["rollback_status"] in {"not-mutated", "restored"})
        else:
            return False
        return bool(valid) and all(record.get("build_optimization") == info for record in records)
    except (AttributeError, KeyError, TypeError, ValueError):
        return False
