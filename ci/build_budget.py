"""Deterministic conservative CI workload estimates, not measured runtimes."""
from __future__ import annotations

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
    for entry in entries:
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
