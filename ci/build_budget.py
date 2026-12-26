"""Deterministic conservative CI workload estimates, not measured runtimes."""
from __future__ import annotations

from common import canonical_json, sha256_bytes

JOB_BUDGET_MINUTES = 300
SDK_AND_JOB_OVERHEAD_MINUTES = 60
# Historical paired APK+IPK SponsorBlockTV jobs reached 276.6 minutes
# (Actions run 50306376582). Current single-format WARP jobs took 13-23m
# (run 51884559176). There is no per-package telemetry, so deliberately
# use cold-build conservative estimates and reserve setup/upload overhead.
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


def package_weight(name: str, by_name: dict[str, dict[str, object]]) -> int:
    default = DEFAULT_UNIVERSAL_MINUTES if by_name[name]["kind"] == "universal" else DEFAULT_NATIVE_MINUTES
    return KNOWN_PACKAGE_MINUTES.get(name, default)


def estimate(names: set[str], by_name: dict[str, dict[str, object]]) -> int:
    return SDK_AND_JOB_OVERHEAD_MINUTES + sum(package_weight(name, by_name) for name in names)


def split_entries(entries: list[dict[str, object]], by_name: dict[str, dict[str, object]],
                  budget: int = JOB_BUDGET_MINUTES
                  ) -> tuple[list[dict[str, object]], dict[str, int]]:
    """Keep overlapping local dependency closures atomic; split only independent work."""
    result = []
    estimates = {}
    for entry in entries:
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
        total = estimate(all_names, by_name)
        if total <= budget:
            result.append(entry)
            estimates[str(entry["id"])] = total
            continue

        # Components do not overlap: first-fit decreasing is deterministic and
        # accounts for repeated SDK setup on every runner. Never duplicate a
        # selected output or omit prerequisites to make a component fit.
        bins: list[tuple[list[dict[str, object]], set[str]]] = []
        for packages, names in sorted(components, key=lambda pair: (
            -estimate(pair[1], by_name), sorted(str(p["state_key"]) for p in pair[0])
        )):
            component = estimate(names, by_name)
            if component > budget:
                raise RuntimeError(
                    f"SDK entry {entry['id']} has an indivisible dependency component "
                    f"estimated at {component} minutes, above {budget}: "
                    f"{', '.join(sorted(names))}. Reduce or separately qualify this "
                    "dependency closure before dispatch; no package was dropped."
                )
            for existing_packages, existing_names in bins:
                if estimate(existing_names | names, by_name) <= budget:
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
            estimates[str(split["id"])] = estimate(names, by_name)
    if len(result) != len(estimates):
        raise RuntimeError("duplicate budgeted SDK entry identity")
    return sorted(result, key=lambda item: str(item["id"])), estimates
