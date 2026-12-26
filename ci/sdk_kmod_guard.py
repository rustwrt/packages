#!/usr/bin/env python3
"""Offline proof tool for pruning SDK-default kmods; deliberately not CI integrated.

The caller supplies two ordinary defconfig snapshots for the same disposable,
verified SDK, and generated package metadata for each. A pass proves a narrow
configuration invariant, not package-byte equivalence or support for other
SDKs. Never point a future production optimizer at a shared/pristine SDK.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path

KMOD = "CONFIG_PACKAGE_kmod-"
PACKAGE = "CONFIG_PACKAGE_"
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.+\-]*\Z")
CONFIG_NAME = re.compile(r"CONFIG_[A-Za-z0-9_.+\-]+\Z")
DEP_EXPR = re.compile(r"[A-Za-z0-9_.+\-@!():|& ]*\Z")
RECIPE = re.compile(r"package/[A-Za-z0-9_.+\-/]+/(?:host/)?compile\Z")
BLOCK = re.compile(r"(?m)^config PACKAGE_(kmod-[A-Za-z0-9_.+\-]+)\n\t(tristate|bool)\n\tdefault ([ymn])\n(?=\n|\Z)(?!\n*[ \t])")


class UnsafeCandidate(ValueError):
    pass


def digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def config_dict(text: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in text.splitlines():
        if m := re.fullmatch(r"(CONFIG_[A-Za-z0-9_.+\-]+)=(.*)", line):
            key, value = m.groups()
        elif m := re.fullmatch(r"# (CONFIG_[A-Za-z0-9_.+\-]+) is not set", line):
            key, value = m[1], "n"
        elif line.startswith("CONFIG_") or line.startswith("# CONFIG_"):
            raise UnsafeCandidate("unknown config assignment syntax")
        else:
            continue
        if key in values:
            raise UnsafeCandidate(f"duplicate config symbol: {key}")
        if key.startswith(KMOD) and value not in {"y", "m", "n"}:
            raise UnsafeCandidate(f"invalid Kmod config value: {key}")
        values[key] = value
    return values


def package_selected(config: dict[str, str]) -> set[str]:
    return {k[len(PACKAGE):] for k, v in config.items() if k.startswith(PACKAGE) and v in {"m", "y"}}


def neutralize_hidden_kmod_defaults(text: str) -> tuple[str, set[str]]:
    """Return proposed text, not write it; reject any unfamiliar Kmod declaration."""
    declarations = re.findall(r"(?m)^\s*(?:menuconfig|config) PACKAGE_(kmod-[^\n\s]+)\s*$", text)
    matches = BLOCK.findall(text)
    if not matches or sorted(declarations) != sorted(n for n, _, _ in matches):
        raise UnsafeCandidate("unfamiliar hidden Kmod Kconfig block")
    if len(declarations) != len(set(declarations)):
        raise UnsafeCandidate("duplicate hidden Kmod Kconfig block")
    if any(kind != "tristate" and value == "m" for _, kind, value in matches):
        raise UnsafeCandidate("unexpected bool module default")
    changed = {name for name, kind, value in matches if kind == "tristate" and value == "m"}
    proposed = BLOCK.sub(lambda m: m[0][:-2] + "n\n" if m[1] in changed else m[0], text)
    if not changed:
        raise UnsafeCandidate("no module defaults to neutralize")
    return proposed, changed


def explicit_n_config(text: str, names: set[str]) -> str:
    config_dict(text)
    # Explicitly select n only from existing m entries; never alter built-ins.
    for n in names:
        if not NAME.fullmatch(n) or not n.startswith("kmod-"):
            raise UnsafeCandidate("invalid module name")
    return re.sub(r"(?m)^CONFIG_PACKAGE_(kmod-[^=\n]+)=m$",
                  lambda m: f"# CONFIG_PACKAGE_{m[1]} is not set" if m[1] in names else m[0], text)


def check_config(baseline: str, candidate: str, roots: list[str]) -> tuple[dict[str, str], dict[str, str], set[str], set[str]]:
    b, c = config_dict(baseline), config_dict(candidate)
    keys = b.keys() | c.keys()
    if any(b.get(k, "n") != c.get(k, "n") for k in keys if not k.startswith(KMOD)):
        raise UnsafeCandidate("non-Kmod config differs")
    if any(b.get(k, "n") != c.get(k, "n") and (b.get(k) == "y" or c.get(k) == "y")
           for k in keys if k.startswith(KMOD)):
        raise UnsafeCandidate("fixed built-in y module value differs")
    before, after = package_selected(b), package_selected(c)
    if not after <= before:
        raise UnsafeCandidate("new package selected")
    if not before - after or any(not n.startswith("kmod-") for n in before - after):
        raise UnsafeCandidate("candidate did not strictly reduce only Kmods")
    if any(not NAME.fullmatch(n) or n not in before or n not in after for n in roots):
        raise UnsafeCandidate("selected root missing/unsupported")
    return b, c, before, after


def hidden_package_defaults(text: str) -> dict[str, str]:
    # Only the SDK's exact promptless literal defaults qualify for exclusion
    # from the generated metadata graph. A reachable dependency still fails.
    pairs = re.findall(r"(?m)^config PACKAGE_([A-Za-z0-9_.+\-]+)\n\t(?:bool|tristate)\n\tdefault ([ymn])\n(?=\n|\Z)(?!\n*[ \t])", text)
    if len(pairs) != len(dict(pairs)):
        raise UnsafeCandidate("duplicate hidden package default")
    return dict(pairs)


def packageinfo(path: Path) -> dict[str, dict[str, str]]:
    records: dict[str, dict[str, str]] = {}
    current: dict[str, str] | None = None
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("Source-Makefile:"):
            current = None
        elif line.startswith("Package: "):
            name = line[9:]
            if not NAME.fullmatch(name) or name in records:
                raise UnsafeCandidate("unknown/duplicate package metadata name")
            current = records[name] = {"Package": name}
        elif current is not None:
            for field in ("Depends", "Provides"):
                if line.startswith(field + ":"):
                    if field in current:
                        raise UnsafeCandidate("duplicate dependency metadata field")
                    current[field] = line[len(field)+1:].strip()
    if not records:
        raise UnsafeCandidate("missing package metadata")
    if any(not {"Depends", "Provides"} <= record.keys() for record in records.values()):
        raise UnsafeCandidate("incomplete Depends/Provides package metadata")
    return records


def _make_lines(config: dict[str, str]) -> list[str]:
    # The SDK includes its .config as Make variables; preserve a non-n value
    # without interpolating it into a shell. Never accept executable Make text.
    lines = ["empty :=", "space := $(empty) $(empty)", "comma := ,", "curdir := package"]
    for n, v in config.items():
        if not CONFIG_NAME.fullmatch(n) or re.search(r"[$#\\\r\n;]", v):
            raise UnsafeCandidate("configuration contains unfamiliar Make text")
        if v != "n":
            lines.append(f"{n} := {v}")
    return lines


def _make_query(sdk: Path, lines: list[str]) -> list[str]:
    # No recipes, build goals, or shell commands. Native functions run only
    # for already verified SDK files and strictly validated metadata strings.
    inp = "\n".join(lines + [".PHONY: query", "query:", ""]).encode()
    env = {"PATH": os.defpath, "LC_ALL": "C"}
    result = subprocess.run(["make", "--no-builtin-rules", "--no-builtin-variables", "--no-print-directory", "-s", "-n", "-f", "-", "query"], cwd=sdk,
                            input=inp, capture_output=True, timeout=30, check=False, env=env)
    if result.returncode or result.stderr:
        raise UnsafeCandidate("native Make metadata query failed: " + result.stderr.decode(errors="replace")[:300])
    return result.stdout.decode().splitlines()


def runtime_closure(sdk: Path, config: dict[str, str], records: dict[str, dict[str, str]],
                    only: set[str] | None = None) -> dict[str, list[str]]:
    native = (sdk / "include/package-pack.mk").read_text(encoding="utf-8")
    # Own source extraction, not a reimplementation of dependency condition semantics.
    begin, end = "PARENL :=(\n", "\ndefine AddDependency\n"
    if native.count(begin) != 1 or native.count(end) != 1:
        raise UnsafeCandidate("unknown SDK filter_deps layout")
    macro = native[native.index(begin):native.index(end)].strip()
    if hashlib.sha256(macro.encode()).hexdigest() != "edc8b2b36060c39350d3d8daddead4b663d3af917c473161f6414dc3ab3e39ac":
        raise UnsafeCandidate("unfamiliar native dependency function")
    selected = package_selected(config)
    # Uninstalled default SDK symbols may not have metadata in a partial feed
    # install. Never permit an actually selected module with no metadata.
    missing_kmods = {n for n in (selected if only is None else only) if n.startswith("kmod-") and n not in records}
    if missing_kmods:
        raise UnsafeCandidate(f"selected Kmod without metadata: {sorted(missing_kmods)[:5]}")
    all_active = selected & records.keys()
    active = sorted(all_active if only is None else (only & all_active))
    if not active:
        raise UnsafeCandidate("no active package metadata")
    lines = _make_lines(config) + [macro]
    providers: dict[str, set[str]] = {}
    for n in sorted(all_active):
        if n in active:
            deps = records[n].get("Depends", "")
            if not DEP_EXPR.fullmatch(deps):
                raise UnsafeCandidate(f"unfamiliar dependency expression in {n}")
            lines.append(f"$(info KMODDEP|{n}|$(strip $(call filter_deps,{deps})))")
        for v in records[n].get("Provides", "").split():
            v = v.removeprefix("@")
            if not NAME.fullmatch(v):
                raise UnsafeCandidate(f"unfamiliar provider expression in {n}")
            providers.setdefault(v, set()).add(n)
    output = _make_query(sdk, lines)
    graph: dict[str, list[str]] = {}
    for line in output:
        if not line.startswith("KMODDEP|"):
            if line == "make: Nothing to be done for 'query'.":
                continue
            raise UnsafeCandidate("unexpected output from native dependency query")
        _, n, deps = line.split("|", 2)
        if n in graph or n not in active:
            raise UnsafeCandidate("unexpected dependency result identity")
        resolved = []
        for v in deps.split():
            if not NAME.fullmatch(v):
                raise UnsafeCandidate(f"unfamiliar resolved dependency {v}")
            # Do not assume a package-manager provider preference, even if
            # one of several selected providers is an exact name.
            found = providers.get(v, set()) | ({v} if v in all_active else set())
            if len(found) != 1:
                raise UnsafeCandidate(f"missing/ambiguous active dependency {n} -> {v}: {sorted(found)}")
            resolved.append(f"{v}={next(iter(found))}")
        graph[n] = resolved
    if set(graph) != set(active):
        raise UnsafeCandidate("incomplete native runtime graph")
    return graph


def validate_generated_make(text: str) -> None:
    # Only the observed generated assignment grammar is supported. No recipe,
    # include, directive, continuation, alternate expansion or dynamic call.
    lhs = re.compile(r"(?:package-(?:\$\(CONFIG_[A-Za-z0-9_.+\-]+\)|[ymn]?)|buildtypes-[A-Za-z0-9_.+\-/]+|\$\(curdir\)/[A-Za-z0-9_.+\-/]+/(?:compile|variants|default-variant))")
    if len(text) > 20_000_000:
        raise UnsafeCandidate("generated SDK dependency graph too large")
    for line in text.splitlines():
        if not line:
            continue
        m = re.fullmatch(r"([^ \t]+) +(?:[:+?]?=) *(.*)", line)
        if not m or not lhs.fullmatch(m[1]):
            raise UnsafeCandidate("unfamiliar generated SDK dependency assignment")
        rhs = re.sub(r"\$\((?:curdir|CONFIG_[A-Za-z0-9_.+\-]+)\)", "X", m[2])
        while new := re.sub(r"\$\(if [A-Za-z0-9_.+\-/ ,]*\)", "X", rhs):
            if new == rhs:
                break
            rhs = new
        if not re.fullmatch(r"[A-Za-z0-9_.+\-/ ,]*", rhs):
            raise UnsafeCandidate("unfamiliar generated SDK dependency expression")


def make_dag(sdk: Path, config: dict[str, str], deps: Path, roots: list[str]) -> dict[str, list[str]]:
    text = deps.read_text(encoding="utf-8")
    validate_generated_make(text)
    # Generated assignments are ordinary variable values, evaluated by GNU Make.
    raw_names = set(re.findall(r"(?m)^\$\(curdir\)(/[A-Za-z0-9_.+\-/]+/(?:host/)?compile)\s*[:+?]?=", text))
    names = sorted("package" + name for name in raw_names)
    if not names:
        raise UnsafeCandidate("missing native SDK compile graph")
    lines = _make_lines(config) + [text]
    for name in names:
        lines.append(f"$(info KMODDAG|{name}|$(strip $({name})))")
    # Query native recipe variant choices as part of the same proof, not merely
    # edge count. Reachable recipes only affect the candidate build.
    variant_names = sorted(set(re.findall(r"(?m)^\$\(curdir\)(/[A-Za-z0-9_.+\-/]+/(?:variants|default-variant))\s*[:+?]?=", text)))
    for name in variant_names:
        full = "package" + name
        lines.append(f"$(info KMODVAR|{full}|$(strip $({full})))")
    raw: dict[str, list[str]] = {}
    variants: dict[str, list[str]] = {}
    for line in _make_query(sdk, lines):
        if not line.startswith(("KMODDAG|", "KMODVAR|")):
            if line == "make: Nothing to be done for 'query'.":
                continue
            raise UnsafeCandidate("unexpected output from native DAG query")
        tag, name, seq = line.split("|", 2)
        where = raw if tag == "KMODDAG" else variants
        if name in where:
            raise UnsafeCandidate("duplicate native DAG result")
        values = seq.split()
        regex = RECIPE if tag == "KMODDAG" else NAME
        if any(not regex.fullmatch(v) for v in values):
            raise UnsafeCandidate(f"unexpected native DAG expression {name}: {seq}")
        where[name] = sorted(set(values)) if tag == "KMODDAG" else values
    if set(raw) != set(names):
        raise UnsafeCandidate("incomplete native DAG output")
    graph: dict[str, list[str]] = {}
    pending = list(roots)
    while pending:
        name = pending.pop()
        if name in graph:
            continue
        if not RECIPE.fullmatch(name):
            raise UnsafeCandidate(f"unfamiliar DAG root {name}")
        if name not in raw and not (sdk / name.removesuffix("/compile").removesuffix("/host") / "Makefile").is_file():
            raise UnsafeCandidate(f"unknown native DAG target {name}")
        graph[name] = raw.get(name, [])
        pending += graph[name]
    # Include only variant values of recipes actually reachable.
    for recipe in sorted(graph.copy()):
        path = recipe.removesuffix("/compile").removesuffix("/host")
        for suffix in ("/variants", "/default-variant"):
            key = path + suffix
            if key in variants:
                graph[key] = variants[key]
    return graph


def kernel_identity(directory: Path) -> dict[str, str]:
    """Read the frozen SDK kernel config, ABI symbol map and module bytes."""
    fixed = [".config", "Module.symvers", "modules.builtin", "include/config/kernel.release",
             "include/generated/autoconf.h", "include/generated/utsrelease.h"]
    # SDKs may have headers or release metadata absent on this layout. Include
    # optional ABI artifacts when present; reject compressed layouts until
    # independently exercised, rather than silently omit module bytes.
    for name in (".vermagic", "modules.builtin.modinfo", "modules.order",
                 "include/linux/vermagic.h", "include/asm-generic/vermagic.h"):
        p = directory / name
        if p.exists() or p.is_symlink():
            fixed.append(name)
    for p in directory.glob("arch/*/include/asm/vermagic.h"):
        fixed.append(p.relative_to(directory).as_posix())
    if any(directory.rglob("*.ko.*")):
        raise UnsafeCandidate("unsupported compressed or alternate module layout")
    modules = sorted(p.relative_to(directory).as_posix() for p in directory.rglob("*.ko"))
    if not modules:
        raise UnsafeCandidate("no frozen SDK kernel modules found")
    result = {}
    for name in (*fixed, *modules):
        p = directory / name
        if p.is_symlink() or not p.is_file() or any(a.is_symlink() for a in p.parents if a != directory and directory in a.parents):
            raise UnsafeCandidate(f"invalid frozen kernel artifact {name}")
        h = hashlib.sha256()
        with p.open("rb") as f:
            while chunk := f.read(1024 * 1024):
                h.update(chunk)
        result[name] = h.hexdigest()
    return result


def prove(sdk: Path, baseline: Path, candidate: Path, base_metadata: Path,
          candidate_metadata: Path, base_deps: Path, candidate_deps: Path, roots: list[str],
          kernel_baseline: Path, kernel_candidate: Path, extra_make_roots: list[str] | None = None, base_hidden_config: Path | None = None) -> dict[str, object]:
    if kernel_baseline.is_symlink() or kernel_candidate.is_symlink() or kernel_baseline.samefile(kernel_candidate):
        raise UnsafeCandidate("kernel snapshot paths alias the same directory")
    initial_kernel = kernel_identity(kernel_baseline)
    final_kernel = kernel_identity(kernel_candidate)
    return prove_config(sdk, baseline, candidate, base_metadata, candidate_metadata,
                        base_deps, candidate_deps, roots, initial_kernel, final_kernel,
                        extra_make_roots, base_hidden_config)


def prove_config(sdk: Path, baseline: Path, candidate: Path, base_metadata: Path,
                 candidate_metadata: Path, base_deps: Path, candidate_deps: Path,
                 roots: list[str], initial_kernel: dict[str, str], final_kernel: dict[str, str],
                 extra_make_roots: list[str] | None = None, base_hidden_config: Path | None = None) -> dict[str, object]:
    """Compare actual frozen kernel identity snapshots taken before and after a transaction."""
    if not initial_kernel or initial_kernel != final_kernel:
        raise UnsafeCandidate("SDK kernel ABI/config/module bytes differ")
    b, c, selected_b, selected_c = check_config(baseline.read_text(), candidate.read_text(), roots)
    if base_metadata.read_bytes() != candidate_metadata.read_bytes():
        raise UnsafeCandidate("raw SDK package metadata differs")
    if base_deps.read_bytes() != candidate_deps.read_bytes():
        raise UnsafeCandidate("generated SDK dependency metadata differs")
    cm = packageinfo(candidate_metadata)
    if not set(roots) <= cm.keys():
        raise UnsafeCandidate("explicit package root missing generated metadata")
    if base_hidden_config is None:
        raise UnsafeCandidate("original SDK hidden config snapshot required")
    defaults = hidden_package_defaults(base_hidden_config.read_text())
    if any(defaults.get(n) != "m" for n in selected_b - selected_c):
        raise UnsafeCandidate("removed Kmod lacks original hidden module default")
    omitted = selected_c - cm.keys()
    unknown = {n for n in omitted if n.startswith("kmod-") or defaults.get(n) != c.get(PACKAGE + n)}
    if unknown:
        raise UnsafeCandidate(f"selected package missing metadata/default proof: {sorted(unknown)[:5]}")
    # Preserve baseline and candidate SDK dependency graph and active options
    # for selected packages. No equivalence claim for unselected Kmods.
    current_runtime = runtime_closure(sdk, c, cm)
    previous_runtime = runtime_closure(sdk, b, cm, selected_c)
    if previous_runtime != current_runtime:
        raise UnsafeCandidate("retained package runtime dependencies differ")
    make_roots = ["package/feeds/rustwrt/" + n + "/compile" for n in roots] + (extra_make_roots or [])
    previous_graph = make_dag(sdk, b, base_deps, make_roots)
    current_graph = make_dag(sdk, c, candidate_deps, make_roots)
    if previous_graph != current_graph:
        raise UnsafeCandidate("reachable native build DAG/variants differ")
    kb = sorted(n for n in selected_b if n.startswith("kmod-"))
    kc = sorted(n for n in selected_c if n.startswith("kmod-"))
    edges = {k: v for k, v in current_graph.items() if k.endswith("/compile")}
    return {"result": "configuration-proof-only", "baseline_kmods": len(kb), "candidate_kmods": len(kc),
            "candidate_kmod_sha256": hashlib.sha256(("\n".join(kc) + "\n").encode()).hexdigest(),
            "selected_non_kmods": len(selected_c) - len(kc), "active_runtime_packages": len(current_runtime), "hidden_sdk_defaults_without_metadata": len(omitted),
            "runtime_sha256": digest(current_runtime), "dag_nodes": len(edges),
            "dag_edges": sum(len(v) for v in edges.values()), "dag_sha256": digest(current_graph),
            "roots": roots, "extra_make_roots": extra_make_roots or [],
            "frozen_kernel_files": len(final_kernel), "kernel_identity_sha256": digest(final_kernel)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ("sdk", "baseline", "candidate", "base-metadata", "candidate-metadata", "base-deps", "candidate-deps", "base-hidden-config", "kernel-baseline", "kernel-candidate"):
        parser.add_argument("--" + field, required=True, type=Path)
    parser.add_argument("--root", action="append", required=True)
    parser.add_argument("--extra-make-root", action="append", default=[])
    args = parser.parse_args()
    try:
        result = prove(args.sdk, args.baseline, args.candidate, args.base_metadata,
                       args.candidate_metadata, args.base_deps, args.candidate_deps, args.root,
                       args.kernel_baseline, args.kernel_candidate, args.extra_make_root, args.base_hidden_config)
    except (UnsafeCandidate, OSError, subprocess.TimeoutExpired, UnicodeError) as exc:
        parser.exit(2, f"baseline fallback required: {exc}\n")
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
