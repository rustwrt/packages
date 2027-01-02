#!/usr/bin/env python3
"""Compose the exact package-only stable release consumed by rustwrt-site."""
from __future__ import annotations

import argparse
import copy
import re
import shutil
from pathlib import Path
from typing import Any

from common import load_json, save_json, sha256_file
from incremental_release import ready_records, dependency_closure
from release_dependencies import dependencies_satisfied, compare_versions
from package_formats import parse_control
from verify_packages import dependency_names

PACKAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9+_.-]*$")
SAFE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.+~-]*$")


def supported(record: dict[str, Any]) -> bool:
    firmware = record.get("firmware", {})
    if isinstance(firmware, dict):
        firmware = firmware.get("version", "")
    return isinstance(firmware, str) and bool(re.match(r"^25(?:\.|$)", firmware))


def normalized_package_name(entry: dict[str, Any], digest: str = "") -> str:
    """Return the public asset name shared by IPK and APK packages."""
    package = str(entry["package"])
    version = str(entry.get("control", {}).get("Version", entry.get("version", "")))
    arch = str(entry.get("control", {}).get("Architecture", entry.get("architecture", entry.get("arch", ""))))
    fmt = str(entry["format"])
    firmware = entry.get("firmware", "")
    if isinstance(firmware, dict):
        firmware = firmware.get("version", "")
    match = re.fullmatch(r"(\d+\.\d+)(?:\.\d+)?", str(firmware))
    if (not PACKAGE_RE.fullmatch(package) or not version or not SAFE.fullmatch(version)
            or not arch or not SAFE.fullmatch(arch) or not match):
        raise ValueError(f"invalid package identity or firmware: {package} {version} {arch} {firmware}")
    if fmt not in {"ipk", "apk"}:
        raise ValueError(f"unsupported package format: {fmt}")
    return f"{package}_{version}_{arch}_openwrt-{match.group(1)}.{fmt}"


def legacy_package_name(row: dict[str, Any]) -> str:
    if row.get("package"):
        return str(row["package"])
    name = str(row["name"])
    if name.endswith(".ipk") and "_" in name:
        return name.split("_", 1)[0]
    known = (
        "luci-i18n-sponsorblocktv-vi", "luci-app-sponsorblocktv",
        "luci-i18n-warp-vi", "luci-app-warp", "rustwrt-pkgmgr-opkg",
        "rustwrt-pkgmgr-apk", "rustwrt-pkgmgr", "sponsorblocktv", "warp",
    )
    for package in known:
        if name.startswith(package + "-") or name.startswith(package + "_"):
            return package
    raise ValueError(f"unrecognized legacy package name: {name}")


def version_rank(value: str) -> tuple[int, ...]:
    return tuple(int(x) for x in re.findall(r"\d+", value or ""))


def row_scope(row: dict[str, Any]) -> tuple[str, str, str, str]:
    firmware = row.get("firmware", {})
    firmware = firmware.get("version", "") if isinstance(firmware, dict) else firmware
    return (
        legacy_package_name(row),
        str(row.get("format") or str(row["name"]).rsplit(".", 1)[-1]),
        str(row.get("arch", "")),
        str(firmware),
    )


def public_slot(row: dict[str, Any]) -> tuple[str, ...]:
    package,fmt,architecture,firmware=row_scope(row)
    match=re.fullmatch(r"(\d+\.\d+)(?:\.\d+)?",firmware)
    if not match:
        raise ValueError("invalid stable package firmware identity")
    # Public feed paths and names share a major/minor firmware series.
    arch="all" if architecture=="noarch" else architecture
    return package,fmt,arch,match.group(1)


def not_downgrade(candidate: dict[str, Any], previous: list[dict[str, Any]]) -> bool:
    slot=public_slot(candidate)
    for old in previous:
        if not supported(old) or public_slot(old)!=slot:
            continue
        try:
            order=compare_versions(str(candidate["version"]),str(old["version"]),slot[1])
        except (ValueError,TypeError,KeyError):
            return False
        if order<0 or (order==0 and candidate["sha256"]!=old["sha256"]):
            return False
    return True


def remove_old_or_replaced(existing: list[dict[str, Any]],
                           fresh: list[dict[str, Any]]) -> list[dict[str, Any]]:
    newest: dict[tuple[str, str, str, str], str] = {}
    for row in fresh:
        scope = row_scope(row)
        version = str(row.get("version", ""))
        if scope not in newest or version_rank(version) > version_rank(newest[scope]):
            newest[scope] = version
    kept = []
    for row in existing:
        if not supported(row):
            continue
        current = newest.get(row_scope(row))
        if current and version_rank(str(row.get("version", ""))) <= version_rank(current):
            continue
        kept.append(row)
    return kept


def manifest_entry(state: dict[str, Any], name: str) -> dict[str, Any]:
    control = state.get("control", {})
    result = {
        "name": name,
        "package": state["package"],
        "version": str(control.get("Version", state.get("version", ""))),
        "arch": str(control.get("Architecture", state.get("architecture", ""))),
        "format": state["format"],
        "manager": state["manager"],
        "track": state["track"],
        "sha256": state["sha256"],
        "size": state["size"],
        "firmware": {"version": state["firmware"], "allow_snapshots": False},
    }
    if state["format"] == "ipk":
        result["control"] = "".join(f"{key}: {value}\n" for key, value in control.items())
    return result


def verified_prior_state(prior_state: dict[str, Any], intact_rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Only existing, verified manifest bytes may satisfy a local dependency.

    The caller verifies every retained asset's SHA256 and size. Match the
    state identity and actual package metadata back to that intact row.
    """
    rows = {row["name"]: row for row in intact_rows}
    if len(rows) != len(intact_rows):
        raise ValueError("duplicate intact stable manifest rows")
    entries = {}
    for key, item in prior_state.get("entries", {}).items():
        if item.get("status") != "built":
            continue
        names = item.get("assets", [])
        if len(names) != 1 or names[0] not in rows:
            continue
        name = names[0]
        if Path(name).name != name or name in ("", ".", ".."):
            continue
        row = rows[name]
        try:
            identity = manifest_entry(item, name)
            fields = ("name", "package", "version", "arch", "format", "manager", "track", "sha256", "size")
            if any(row.get(field) != identity[field] for field in fields):
                continue
            if row.get("firmware", {}).get("version") != item["firmware"]:
                continue
            control = item.get("control", {})
            if control.get("Package") != item["package"] or not control.get("Version") or not control.get("Architecture"):
                continue
            if item["format"] == "ipk" and parse_control(row.get("control", "")) != control:
                continue
            entries[key] = item
        except (TypeError, ValueError, KeyError, AttributeError):
            continue
    return {**prior_state, "entries": entries}



def readiness_catalog(expected: dict[str, Any], actual: dict[str, Any]) -> dict[str, Any]:
    # Retained packages preserve their actual old fingerprints/SDK identity;
    # requiring the new build fingerprint would incorrectly reject valid old
    # relationships. Missing planned targets remain visible to the native
    # coverage check, but are not considered available.
    return {**expected, **actual}


def newly_broken_consumers(previous: dict[str, Any], projected: dict[str, Any],
                           expected: dict[str, Any]) -> list[str]:
    """Previously satisfiable retained packages cannot lose their dependency."""
    old_catalog = readiness_catalog(expected, previous)
    new_catalog = readiness_catalog(expected, projected)
    old_ready = dependency_closure(previous, old_catalog)
    new_ready = dependency_closure(projected, new_catalog)
    broken = []
    for key, owner in previous.items():
        retained = projected.get(key)
        if not retained or any(retained.get(field) != owner.get(field)
                               for field in ("fingerprint", "sha256", "control")):
            continue
        if key in old_ready and key not in new_ready:
            broken.append(key)
    return sorted(broken)


def reverse_safe_selection(plan: dict[str, Any], assembled: dict[str, Any], new_assets: Path,
                           prior: dict[str, Any], admissible) -> list[dict[str, Any]]:
    """Defer a breaking replacement plus any candidates it would unlock.

    Unrelated completed groups may still publish; the deferred provider is
    reconsidered when a matching consumer artifact arrives in a later shard.
    """
    previous = prior["entries"]
    expected = plan["expected"]
    blocked = set()
    for _ in range(len(expected) + 1):
        selected = ready_records(
            plan, assembled, new_assets, prior,
            admit=lambda key, record: key not in blocked and admissible(key, record))
        projected = dict(previous)
        for record in selected:
            key = str(record["state_key"])
            projected[key] = {**expected[key], "status": "built", "control": record["control"],
                              "sha256": record["sha256"]}
        broken = newly_broken_consumers(previous, projected, expected)
        if not broken:
            return selected
        implicated = set()
        for key in broken:
            consumer = previous[key]
            names = dependency_names(consumer["control"].get("Depends", ""))
            for record in selected:
                provider_key = str(record["state_key"])
                provider = previous.get(provider_key)
                if provider is None or provider["package"] not in names:
                    continue
                same_family = all(provider.get(field) == consumer.get(field)
                                  for field in ("track", "firmware", "manager", "format"))
                same_slot = (provider.get("architecture") == "all"
                             or consumer.get("architecture") == "all"
                             or all(provider.get(field) == consumer.get(field)
                                    for field in ("architecture", "abi_family", "sdk_sha256")))
                if same_family and same_slot:
                    implicated.add(provider_key)
            print(f"retaining prior dependency coverage for {key}", flush=True)
        if not implicated - blocked:
            raise ValueError("unable to isolate a newly broken retained dependency")
        blocked.update(implicated)
        print("deferring dependency-breaking provider replacements:", sorted(implicated), flush=True)
    raise ValueError("dependency-safe publication selection did not converge")


# One-way migration of the former native backend to its portable replacement.
# The old LuCI dependency checker loaded the native module, so the three
# replacement outputs of a format must be admitted together. Never retire a
# different package, format, firmware, or native version newer than the candidate.
SPONSOR_PORTABLE_GROUP = frozenset({"sponsorblocktv", "luci-app-sponsorblocktv",
                                   "luci-i18n-sponsorblocktv-vi"})

def release_family(entry):
    return tuple(entry.get(k) for k in ("track", "firmware", "manager", "format"))

def sponsor_portable_migration(plan, selected, prior):
    expected = plan["expected"]
    selected_by_key = {r["state_key"]: r for r in selected}
    legacy = {release_family(v) for v in prior.values()
              if v.get("package") == "sponsorblocktv" and v.get("architecture") != "all"
              and v.get("status") == "built"}
    portable = {release_family(v) for v in expected.values()
                if v.get("package") == "sponsorblocktv" and v.get("architecture") == "all"}
    migrations = legacy & portable
    ready_families = set()
    for family in migrations:
        group = {k:v for k,v in expected.items() if release_family(v) == family
                 and v.get("package") in SPONSOR_PORTABLE_GROUP}
        if (len(group) != 3 or {v["package"] for v in group.values()} != SPONSOR_PORTABLE_GROUP
                or any(v.get("architecture") != "all" for v in group.values())):
            continue
        verified = {}
        for k,v in group.items():
            record = selected_by_key.get(k) or prior.get(k)
            if not record or record.get("fingerprint") != v.get("fingerprint"):
                break
            control = record.get("control", {})
            if control.get("Architecture") not in ("all", "noarch") or control.get("Package") != v["package"]:
                break
            verified[v["package"]] = control.get("Version", "")
        if len(verified) != 3:
            continue
        fmt = family[3]
        try:
            if any(compare_versions(verified["sponsorblocktv"], old.get("control", {}).get("Version",""), fmt) <= 0
                   for old in prior.values() if release_family(old) == family
                   and old.get("package") == "sponsorblocktv" and old.get("architecture") != "all"):
                continue
        except (ValueError, TypeError):
            continue
        ready_families.add(family)
    selected = [r for r in selected if not
                (expected[r["state_key"]].get("package") in SPONSOR_PORTABLE_GROUP
                 and release_family(expected[r["state_key"]]) in migrations - ready_families)]
    retired = {k for k,v in prior.items() if release_family(v) in ready_families
               and v.get("package") == "sponsorblocktv" and v.get("architecture") != "all"}
    return selected, retired


def produce(previous_manifest: dict[str, Any], old_assets: Path,
            assembled: dict[str, Any], new_assets: Path, plan: dict[str, Any],
            output: Path, build_id: str) -> tuple[dict[str, Any], bool]:
    output.mkdir(parents=True, exist_ok=True)
    old_rows = list(previous_manifest.get("packages", []))
    previous_state = previous_manifest.get("build_state", {"entries": {}})
    intact_rows = []
    for row in old_rows:
        source = old_assets / row["name"]
        if (Path(row["name"]).name != row["name"] or source.is_symlink() or not source.is_file() or source.stat().st_size != row["size"]
                or sha256_file(source) != row["sha256"]):
            # A retired asset can leave a stale manifest row behind;
            # dropping it heals the manifest instead of blocking publish.
            print(f"dropping stale manifest row: {row['name']}", flush=True)
            continue
        intact_rows.append(row)
    old_rows = intact_rows

    live_names = {row["name"]: row["sha256"] for row in old_rows}
    def admissible(key: str, record: dict[str, Any]) -> bool:
        probe = {**plan["expected"][key], "control": record["control"]}
        if not supported(probe):
            return False
        name = normalized_package_name(probe)
        candidate=manifest_entry({**probe,"sha256":record["sha256"],"size":record["size"]},name)
        if not not_downgrade(candidate,old_rows):
            print(f"keeping newer/equal immutable live version, skipping candidate: {name}",flush=True)
            return False
        if name in live_names and live_names[name] != record["sha256"]:
            # Keep immutable live bytes; this candidate cannot unlock a
            # dependent package because it will not be admitted.
            print(f"keeping live asset, skipping rebuild: {name}", flush=True)
            return False
        return True

    prior_ready = verified_prior_state(previous_state, old_rows)
    selected = reverse_safe_selection(plan, assembled, new_assets, prior_ready, admissible)
    # A parity-qualified SBTV trio is one publication unit. Native dependency
    # or immutability checks can still decline a candidate; then retain the
    # whole previous trio and recompute unrelated dependency admission.
    sbtv_group = set(assembled.get("sbtv_native_parity", []))
    if sbtv_group and not sbtv_group.issubset({r["state_key"] for r in selected}):
        print("DEFER SBTV publication: native trio admission incomplete", flush=True)
        remaining = [r for r in assembled["records"] if r["state_key"] not in sbtv_group]
        if plan.get("changed", {}).get("release_packages"):
            remaining = []
        selected = reverse_safe_selection(plan, {**assembled, "records": remaining},
                                          new_assets, prior_ready, admissible)
    selected, portable_retired = sponsor_portable_migration(plan, selected, prior_ready["entries"])
    retired_assets = {n for k in portable_retired for n in previous_state["entries"][k]["assets"]}
    effective_build_id = build_id if selected else str(
        previous_manifest.get("build_id", previous_state.get("build_id", build_id))
    )
    state = copy.deepcopy(previous_state)
    state.update({
        "schema": 1,
        "build_id": effective_build_id,
        "feeds": [],
        "entries": dict(previous_state.get("entries", {})),
    })

    for key in portable_retired:
        state["entries"].pop(key, None)
    migrated: dict[str, tuple[dict[str, Any], Path, str]] = {}
    for key, item in state["entries"].items():
        if item.get("status") != "built" or not supported(item):
            continue
        source = old_assets / item["assets"][0]
        if not source.is_file() or sha256_file(source) != str(item["sha256"]):
            print(f"dropping stale build-state entry: {item['assets'][0]}", flush=True)
            continue
        migrated[key] = (item, source, normalized_package_name(item))

    applied = 0
    applied_keys = set()
    for record in selected:
        key = str(record["state_key"])
        probe = {**plan["expected"][key], "control": record["control"], "assets": [record["asset"]]}
        live_name = normalized_package_name(probe)
        if live_name in live_names and live_names[live_name] != record["sha256"]:
            # Same filename/version already published with different bytes
            # (non-deterministic universal rebuild). Release assets are
            # immutable: keep the live bytes; a real change must bump
            # the package version/release.
            print(f"keeping live asset, skipping rebuild: {live_name}", flush=True)
            continue
        item = {
            **plan["expected"][key],
            "status": "built",
            "assets": [record["asset"]],
            "sha256": record["sha256"],
            "size": record["size"],
            "control": record["control"],
            "original_filename": record["original_filename"],
            "abi_key": record["abi_key"],
            "abi_assembly": record.get("abi_assembly", "split"),
            **({"build_optimization": record["build_optimization"]} if "build_optimization" in record else {}),
        }
        if supported(item):
            applied += 1
            applied_keys.add(key)
            state["entries"][key] = item
            migrated[key] = (item, new_assets / record["asset"], normalized_package_name(item))

    names_to_hash: dict[str, str] = {}
    for item, _source, name in migrated.values():
        prior = names_to_hash.setdefault(name, str(item["sha256"]))
        if prior != str(item["sha256"]):
            raise ValueError(f"package filename collision with different bytes: {name}")

    fresh: dict[str, dict[str, Any]] = {}
    migration_changed = False
    for item, source, name in migrated.values():
        if (not source.is_file() or source.stat().st_size != item["size"]
                or sha256_file(source) != item["sha256"]):
            raise ValueError(f"source disappeared or hash mismatch: {source}")
        destination = output / name
        if destination.exists() and sha256_file(destination) != item["sha256"]:
            raise ValueError(f"package filename collision: {name}")
        if not destination.exists():
            shutil.copy2(source, destination)
        if item.get("assets") != [name]:
            migration_changed = True
        item["assets"] = [name]
        row = manifest_entry(item, name)
        if name in fresh and fresh[name]["sha256"] != row["sha256"]:
            raise ValueError(f"merged state asset collision: {name}")
        fresh[name] = row

    retained = remove_old_or_replaced([r for r in old_rows if r["name"] not in retired_assets], list(fresh.values()))
    state["entries"] = {
        key: item for key, item in state["entries"].items()
        if item.get("status") != "built" or supported(item)
    }
    for row in retained:
        shutil.copy2(old_assets / row["name"], output / row["name"])

    manifest = {
        "schema": 2,
        "channel": "stable",
        "build_id": build_id if applied else str(previous_manifest.get("build_id", effective_build_id)),
        "packages": sorted(retained + list(fresh.values()), key=lambda row: row["name"]),
        "apk_indexes": [],
        "feeds": [],
        "signing_keys": {},
        "build_state": state,
    }
    package_names = [row["name"] for row in manifest["packages"]]
    if len(package_names) != len(set(package_names)):
        raise ValueError("duplicate manifest filenames")
    # Last defense against any post-selection skip/migration. A new record
    # must have all actual dependency providers admitted or retained in the
    # staged release, not merely selected earlier from completed shards.
    final_verified = verified_prior_state(state, manifest["packages"])["entries"]
    broken = newly_broken_consumers(prior_ready["entries"], final_verified, plan["expected"])
    if broken:
        raise ValueError(f"staged release breaks retained dependency coverage: {broken}")
    final_ready = {key: item for key, item in final_verified.items()
                   if key in plan["expected"] and item.get("fingerprint") == plan["expected"][key]["fingerprint"]}
    final_ready = dependency_closure(final_ready, plan["expected"])
    for key in sorted(applied_keys):
        if key not in final_ready:
            raise ValueError(f"staged release missing admitted dependency closure: {key}")
    save_json(output / "package-feed.json", manifest)
    changed = bool(applied or portable_retired) or migration_changed or previous_manifest.get("schema") != 2 or "build_state" not in previous_manifest
    print(
        "SITE RELEASE", len(manifest["packages"]), "packages;",
        len(selected), "new;", len(migrated), "state entries;",
        len(retained), "retained auxiliary packages",
    )
    return manifest, changed


def main() -> None:
    parser = argparse.ArgumentParser()
    for name in ("plan", "assembly", "built-assets", "stable-assets", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--build-id", required=True)
    parser.add_argument("--github-output", type=Path)
    args = parser.parse_args()
    manifest, changed = produce(
        load_json(args.stable_assets / "package-feed.json", {"packages": []}),
        args.stable_assets,
        load_json(args.assembly),
        args.built_assets,
        load_json(args.plan),
        args.output,
        args.build_id,
    )
    if args.github_output:
        with args.github_output.open("a", encoding="utf-8") as stream:
            stream.write(f"has_update={'true' if changed else 'false'}\n")
            stream.write(f"package_count={len(manifest['packages'])}\n")


if __name__ == "__main__":
    main()
