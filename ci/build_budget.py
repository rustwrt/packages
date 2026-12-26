"""Deterministic conservative CI workload estimates, not measured runtimes."""
from __future__ import annotations

import datetime as dt
import json
import math
import re
from pathlib import Path

from common import canonical_json, sha256_bytes

JOB_BUDGET_MINUTES = 300
# Follower may poll for 5–10 minutes if the planned job has room.
# Leave two minutes for the retry restore and one minute of step overhead.
PRISTINE_WAIT_MIN_SECONDS = 300
PRISTINE_WAIT_MAX_SECONDS = 600
PRISTINE_RETRY_RESERVE_MINUTES = 3
# Runner checkout/cache/upload overhead is shared only within a matching
# SDK job; each format still uses a separate clean SDK workspace.
RUNNER_OVERHEAD_MINUTES = 15
DEFAULT_WORKSPACE_MINUTES = 45
MEASURED_WORKSPACE_MINUTES = 15
# Authenticated actual GH Actions run 50306376582:
#   Octeon: 9.55m paired APK+IPK SponsorBlockTV 0.2.0-r3, both native
#     outputs present, no unsupported (artifact 17230049044).
#   Malta BE64: 28.08m paired APK+IPK; both native Sponsor and LuCI
#     outputs plus WARP backend/UI present (artifact 17249886660).
#   x86_64: 269.57m paired native Sponsor outputs (artifact 17251594929);
#     other ordinary Rust jobs reached 276.58m.
# Modern WARP APK/IPK: 23.25m/12.97m (run 51884559176).
# Current Octeon Sponsor LuCI APK/IPK: 6.8m/9.5m successful jobs
# (run 51889944453; job IDs 160428869567/160428869438).
# Exact SDK pins, format/mode and Sponsor release 3 are the only measured
# fast profile. Cache hit/miss could not be verified, so keep conservative
# reserves rather than treating measured paired duration as cold-build time.
MEASURED_SDKS = {
    ("mips64_octeonplus", "80672030b3ff8ac7f089f9b7309f663ab9387f2cda63896ade5353c36e8d2fa2"),
    ("mips64_mips64r2", "f0d70fe5b1a8031f36c05738e7335106b743360feaf3e2945625edb5fe8c7ef9"),
}
MEASURED_SPONSOR_MINUTES = 45

# Reviewed, complete-job timing evidence is intentionally not a build input.
# The planner does not consume arbitrary external history. Add evidence only
# after verifying the exact Actions source, plan, successful job, cold compile
# and resulting artifact. Profiles can qualify any SDK/format/root set.
TIMING_CATALOG = Path(__file__).with_name("build_budget_profiles.json")
TIMING_MAX_AGE_DAYS = 180
TIMING_MIN_MARGIN_MINUTES = 11
TIMING_MARGIN_PERCENT = 7.5
# Independent whole-job observations include setup time. Offset the generic
# paired formula's 15-minute shared-overhead subtraction on both sides.
# Rounding up to 8 per side avoids unmeasured savings even in same-mode pairs.
TIMING_OVERHEAD_COMPENSATION = math.ceil(RUNNER_OVERHEAD_MINUTES / 2)
TIMING_SDK_FIELDS = ("architecture", "sdk_id", "sdk_sha256", "sdk_url",
                     "target", "subtarget", "firmware", "series", "abi_family",
                     "format", "sdk_mode", "manager", "track", "vendor")
TIMING_SHA = re.compile(r"[0-9a-f]{64}\Z")
TIMING_COMMIT = re.compile(r"[0-9a-f]{40}\Z")
KNOWN_PACKAGE_MINUTES = {
    "sponsorblocktv": 200,
    "luci-app-sponsorblocktv": 15,
    "luci-i18n-sponsorblocktv-vi": 15,
    "warp": 15,
    "luci-app-warp": 15,
    "luci-i18n-warp-vi": 15,
}
DEFAULT_NATIVE_MINUTES = 200
DEFAULT_UNIVERSAL_MINUTES = 25


def dependency_closure(name: str, by_name: dict[str, dict[str, object]]) -> set[str]:
    result: set[str] = set()
    pending = [name]
    while pending:
        item = pending.pop()
        if item in result:
            continue
        result.add(item)
        pending.extend(str(dep) for dep in by_name[item].get("local_dependencies", []))
    return result


def measured_sdk(entry: dict[str, object], by_name: dict[str, dict[str, object]]) -> bool:
    fmt, mode = entry.get("format"), entry.get("sdk_mode")
    return (
        (entry.get("architecture"), entry.get("sdk_sha256")) in MEASURED_SDKS
        and entry.get("firmware") == "25.12.6"
        and (fmt, mode) in {("apk", "standard"), ("ipk", "kwrt-opkg")}
        and str(by_name.get("sponsorblocktv", {}).get("release")) == "3"
    )


def timing_catalog() -> list[dict]:
    try:
        data = json.loads(TIMING_CATALOG.read_text(encoding="utf8"))
        if data.get("schema") == 1 and isinstance(data.get("profiles"), list):
            return data["profiles"]
    except (OSError, ValueError, AttributeError):
        pass
    # Unavailable or malformed policy cannot qualify a build.
    return []


def measured_seconds(observation: dict, now: dt.datetime) -> int | None:
    try:
        seconds = observation["elapsed_seconds"]
        completed = dt.datetime.fromisoformat(observation["completed_at"].replace("Z", "+00:00"))
        required = ("plan_zip_sha256", "artifact_zip_sha256")
        if (type(seconds) is not int or not 0 < seconds <= JOB_BUDGET_MINUTES * 60
                or not dt.timedelta(0) <= now - completed <= dt.timedelta(days=TIMING_MAX_AGE_DAYS)
                or observation["conclusion"] != "success"
                or observation["cold_build_verified"] is not True
                or observation["complete_outputs_verified"] is not True
                or observation["standalone_format_job"] is not True
                or observation["kmod_policy"] != "baseline-v1"
                or observation["kmod_status"] != "baseline"
                or observation["complete_config_baseline"] is not True
                or not all(type(observation[k]) is int and observation[k] > 0
                           for k in ("run_id", "job_id", "artifact_id"))
                or not TIMING_COMMIT.fullmatch(observation["source_commit"])
                or not all(TIMING_SHA.fullmatch(observation[k]) for k in required)):
            return None
        return seconds
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
        return None


def calibrated_timing(entry: dict[str, object], by_name: dict[str, dict[str, object]],
                      profiles: list[dict], *, now: dt.datetime | None = None) -> int | None:
    now = now or dt.datetime.now(dt.timezone.utc)
    try:
        sdk = {key: entry[key] for key in TIMING_SDK_FIELDS}
        if not TIMING_SHA.fullmatch(sdk["sdk_sha256"]):
            return None
        roots = {}
        for selected in entry["packages"]:
            name = selected["name"]
            if name in roots or not TIMING_SHA.fullmatch(selected["fingerprint"]):
                return None
            roots[name] = {"fingerprint": selected["fingerprint"],
                           "published_architecture": selected["published_architecture"],
                           "release": by_name[name]["release"],
                           "kind": by_name[name]["kind"],
                           "local_dependencies": sorted(by_name[name].get("local_dependencies", []))}
        if not roots:
            return None
    except (KeyError, TypeError, ValueError, AttributeError):
        return None
    durations = []
    for profile in profiles:
        # Exact full root set and fingerprints, not partial selection or
        # architecture-only or package-version-only extrapolation.
        if not isinstance(profile, dict) or profile.get("sdk") != sdk or profile.get("roots") != roots:
            continue
        observations = profile.get("observations")
        if not isinstance(observations, list):
            continue
        for observation in observations:
            if not isinstance(observation, dict):
                continue
            actual_roots = observation.get("observed_roots")
            if not isinstance(actual_roots, list) or not all(isinstance(r, str) for r in actual_roots):
                continue
            # A verified larger workload may bound a smaller one only if the
            # current qualified recipe/pipeline identity was reviewed in the
            # catalog. Never infer the reverse from fewer observed outputs.
            if not roots.keys() <= set(actual_roots):
                continue
            observed_fingerprints = observation.get("observed_source_fingerprints")
            if not isinstance(observed_fingerprints,dict) or not all(
                    isinstance(v,str) and TIMING_SHA.fullmatch(v) for v in observed_fingerprints.values()):
                continue
            target_fingerprints = {name:root["fingerprint"] for name,root in roots.items()}
            actual_fingerprints = {name:observed_fingerprints.get(name) for name in roots}
            if actual_fingerprints != target_fingerprints:
                # Reviewed seed transfer is an exact mapping, not an assertion
                # that the old canary measured a later pipeline fingerprint.
                compatibility = profile.get("reviewed_pipeline_compatibility")
                if (not isinstance(compatibility,dict)
                        or compatibility.get("observed_root_fingerprints") != actual_fingerprints
                        or compatibility.get("qualified_root_fingerprints") != target_fingerprints
                        or compatibility.get("observed_pipeline_sha256") != observation.get("observed_pipeline_sha256")
                        or not all(isinstance(compatibility.get(k),str) and TIMING_SHA.fullmatch(compatibility[k])
                                   for k in ("observed_pipeline_sha256","qualified_pipeline_sha256"))
                        or not isinstance(compatibility.get("qualified_source_commit"),str)
                        or not TIMING_COMMIT.fullmatch(compatibility["qualified_source_commit"])):
                    continue
            seconds = measured_seconds(observation, now)
            if seconds is not None:
                durations.append(seconds)
    if not durations:
        return None
    rounded = math.ceil(max(durations) / 60)
    margin = max(TIMING_MIN_MARGIN_MINUTES, math.ceil(rounded * TIMING_MARGIN_PERCENT / 100))
    return rounded + margin + TIMING_OVERHEAD_COMPENSATION


def package_weight(name: str, by_name: dict[str, dict[str, object]], fast: bool) -> int:
    if name == "sponsorblocktv" and fast:
        return MEASURED_SPONSOR_MINUTES
    default = DEFAULT_UNIVERSAL_MINUTES if by_name[name]["kind"] == "universal" else DEFAULT_NATIVE_MINUTES
    return KNOWN_PACKAGE_MINUTES.get(name, default)


def estimate(names: set[str], by_name: dict[str, dict[str, object]], fast: bool) -> int:
    workspace = MEASURED_WORKSPACE_MINUTES if fast else DEFAULT_WORKSPACE_MINUTES
    return RUNNER_OVERHEAD_MINUTES + workspace + sum(package_weight(name, by_name, fast) for name in names)


def paired_estimate(first: int, second: int) -> int:
    """Two sequential clean workspaces, shared runner overhead only once."""
    return first + second - RUNNER_OVERHEAD_MINUTES


def split_entries(entries: list[dict[str, object]], by_name: dict[str, dict[str, object]],
                  budget: int = JOB_BUDGET_MINUTES
                  ) -> tuple[list[dict[str, object]], dict[str, int]]:
    """Keep overlapping local dependency closures atomic; split only independent work."""
    result = []
    estimates = {}
    profiles = timing_catalog()
    for entry in entries:
        calibrated = calibrated_timing(entry, by_name, profiles)
        if calibrated is not None and calibrated <= budget:
            result.append(entry)
            estimates[str(entry["id"])] = calibrated
            continue
        fast = measured_sdk(entry, by_name)
        # Each component owns selected output packages and the full set of local
        # prerequisites, even if those prerequisites were reused in the release.
        components: list[tuple[list[dict[str, object]], set[str]]] = []
        for package in sorted(entry["packages"], key=lambda item: str(item["state_key"])):
            names = dependency_closure(str(package["name"]), by_name)
            selected = [package]
            retained = []
            for previous_selected, previous_names in components:
                if names & previous_names:
                    selected.extend(previous_selected)
                    names.update(previous_names)
                else:
                    retained.append((previous_selected, previous_names))
            retained.append((selected, names))
            components = retained
        all_names = set().union(*(names for _, names in components))
        total = estimate(all_names, by_name, fast)
        if total <= budget:
            result.append(entry)
            estimates[str(entry["id"])] = total
            continue

        # Components do not overlap: first-fit decreasing is deterministic and
        # accounts for repeated SDK setup on every runner. Never duplicate a
        # selected output or omit prerequisites to make a component fit.
        bins: list[tuple[list[dict[str, object]], set[str]]] = []
        for packages, names in sorted(components, key=lambda pair: (
            -estimate(pair[1], by_name, fast), sorted(str(p["state_key"]) for p in pair[0])
        )):
            component = estimate(names, by_name, fast)
            if component > budget:
                raise RuntimeError(
                    f"SDK entry {entry['id']} has an indivisible dependency component "
                    f"estimated at {component} minutes, above {budget}: "
                    f"{', '.join(sorted(names))}. Reduce or separately qualify this "
                    "dependency closure before dispatch; no package was dropped."
                )
            for existing_packages, existing_names in bins:
                if estimate(existing_names | names, by_name, fast) <= budget:
                    existing_packages.extend(packages)
                    existing_names.update(names)
                    break
            else:
                bins.append((list(packages), set(names)))
        for packages, names in bins:
            key = sha256_bytes(canonical_json(sorted(str(p["state_key"]) for p in packages)))[:12]
            split = {**entry, "id": f"{entry['id']}-part-{key}",
                     "packages": sorted(packages, key=lambda package: str(package["name"]))}
            result.append(split)
            estimates[str(split["id"])] = estimate(names, by_name, fast)
    if len(result) != len(estimates):
        raise RuntimeError("duplicate budgeted SDK entry identity")
    return sorted(result, key=lambda item: str(item["id"])), estimates
