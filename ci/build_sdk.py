#!/usr/bin/env python3
"""Build one resolved SDK matrix entry entirely on a GitHub runner."""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import shutil
import subprocess
import tempfile
import urllib.request
from pathlib import Path

from common import load_json, safe_id, save_json, sha256_file
from package_formats import abi_dependencies, inspect_apk, inspect_ipk
from sdk_cache import cached_sdk_download, update_feeds
from prepared_sdk_cache import restore_extracted_sdk, store_extracted_sdk
from sdk_kmod_guard import UnsafeCandidate, config_dict, digest, kernel_identity
from sdk_kmod_transaction import (ExperimentRejected, KmodTransaction, EXTRA_OPENSSL_ROOT, baseline_signature, kernel_directory, kernel_recipe_proof)
from sdk_kmod_policy import BASELINE, GUARDED, qualified, validate_result_policy


def live(command: list[str], cwd: Path, env: dict[str, str] | None = None) -> None:
    print("+", " ".join(command), flush=True)
    subprocess.run(command, cwd=cwd, env=env, check=True)


def download(url: str, destination: Path, expected: str) -> None:
    """Fetch a verified SDK, retrying via the official archive on corruption.

    A checksum mismatch is a hard failure.  Never accept a different hash,
    even when the source is an official mirror.
    """
    attempts = [url, url]
    if url.startswith("https://downloads.openwrt.org/releases/"):
        archive = url.replace(
            "https://downloads.openwrt.org/", "https://archive.openwrt.org/", 1
        )
        attempts = [url, archive, url]

    failures = []
    for number, source in enumerate(attempts, start=1):
        sha256 = hashlib.sha256()
        received = 0
        destination.unlink(missing_ok=True)
        try:
            request = urllib.request.Request(
                source,
                headers={
                    "User-Agent": "rustwrt-packages-ci/1",
                    "Accept-Encoding": "identity",
                },
            )
            with urllib.request.urlopen(request, timeout=90) as response, destination.open("wb") as handle:
                status = getattr(response, "status", 200)
                if status != 200:
                    raise RuntimeError(f"unexpected HTTP status {status}")
                length = response.headers.get("Content-Length")
                media_type = response.headers.get("Content-Type", "unknown")
                while chunk := response.read(1024 * 1024):
                    received += len(chunk)
                    sha256.update(chunk)
                    handle.write(chunk)

            if length is not None and received != int(length):
                raise RuntimeError(f"incomplete SDK download: {received} of {length} bytes")
            actual = sha256.hexdigest()
            if actual != expected:
                raise RuntimeError(
                    f"SDK SHA256 mismatch: expected {expected}, received {actual}; "
                    f"bytes={received}, content-type={media_type}"
                )
            print(f"Verified SDK SHA256 ({received} bytes) from {source}", flush=True)
            return
        except Exception as error:
            destination.unlink(missing_ok=True)
            failures.append(f"{source}: {type(error).__name__}: {error}")
            if number < len(attempts):
                print(
                    f"::warning::SDK download attempt {number}/{len(attempts)} failed: "
                    f"{type(error).__name__}: {error}; retrying from another source",
                    flush=True,
                )
    raise RuntimeError("SDK download failed verification after retries: " + " | ".join(failures))


def extract_sdk(archive: Path, destination: Path) -> Path:
    destination.mkdir(parents=True, exist_ok=True)
    live(["tar", "--no-same-owner", "-xf", str(archive), "-C", str(destination)], destination)
    candidates = [path for path in destination.iterdir() if path.is_dir()]
    if len(candidates) != 1:
        raise RuntimeError(f"expected one SDK directory, found {len(candidates)}")
    return candidates[0]


def package_symbol(name: str) -> str:
    return "CONFIG_PACKAGE_" + name


def selected_versions(sdk: Path, names: list[str]) -> dict[str, str]:
    """Read exact versions evaluated by the SDK metadata scan, including dynamic recipes."""
    if not names:
        return {}
    wanted = set(names)
    versions: dict[str, str] = {}
    current = None
    for line in (sdk / "tmp/.packageinfo").read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("Package: "):
            current = line.removeprefix("Package: ").strip()
        elif line.startswith("Source-Makefile: "):
            current = None
        elif current in wanted and line.startswith("Version: "):
            version = line.removeprefix("Version: ").strip()
            if not version or current in versions:
                raise RuntimeError(f"ambiguous SDK metadata version for {current}")
            versions[current] = version
    if set(versions) != wanted:
        raise RuntimeError(f"missing SDK metadata versions: {sorted(wanted - set(versions))}")
    return versions


def collect_package(sdk: Path, name: str, extension: str, architecture: str,
                    version: str, before: dict[Path, tuple[int, int, int, int]],
                    tool: Path | None) -> tuple[Path, dict[str, object]]:
    """Select exactly one fresh artifact with the recipe's actual package identity."""
    matches = []
    for path in sdk.glob(f"bin/**/*.{extension}"):
        if not path.name.startswith((name + "_", name + "-")):
            continue
        if path in before and package_stamp(path) == before[path]:
            continue
        inspection = inspect_ipk(path) if extension == "ipk" else inspect_apk(path, tool)
        fields = inspection.get("fields", {})
        if fields.get("Package") != name:
            continue  # another legitimate package shares the filename prefix
        actual_arch = fields.get("Architecture")
        arch_ok = actual_arch in {"all", "noarch"} if architecture == "all" else actual_arch == architecture
        if fields.get("Version") != version or not arch_ok:
            raise RuntimeError(f"SDK output version/architecture mismatch for {name}: "
                               f"{fields.get('Version')}/{actual_arch} != {version}/{architecture}")
        matches.append((path, inspection))
    if len(matches) != 1:
        raise RuntimeError(f"expected one fresh {extension} for {name}, found {len(matches)}")
    return matches[0]


def apk_tool(sdk: Path) -> Path | None:
    candidates = list(sdk.glob("staging_dir/host*/bin/apk"))
    return candidates[0] if candidates else None


def set_config(config: Path, symbol: str, value: str) -> None:
    lines = config.read_text(encoding="utf-8", errors="replace").splitlines() if config.exists() else []
    assignment = re.compile(rf"^(?:{re.escape(symbol)}=|# {re.escape(symbol)} is not set$)")
    lines = [line for line in lines if not assignment.match(line)]
    # Kconfig tristate/bool symbols use a comment for disabled values.
    lines.append(f"# {symbol} is not set" if value == "n" else f"{symbol}={value}")
    config.write_text("\n".join(lines) + "\n", encoding="utf-8")


def set_sdk_package_manager_default(sdk: Path, use_apk: bool) -> None:
    """Set the SDK's *generated Kconfig* package manager default.

    OpenWrt SDKs freeze CONFIG_USE_APK in Config-build.in as an unprompted
    bool.  Updating .config alone is discarded by make defconfig because the
    symbol's original default is y.
    """
    config_build = sdk / "Config-build.in"
    if not config_build.is_file():
        raise RuntimeError(f"SDK is missing {config_build}; cannot select packaging mode")
    text = config_build.read_text(encoding="utf-8")
    pattern = re.compile(
        r"(?m)^(?P<indent>[ \t]*)config USE_APK\s*\n"
        r"(?P<body>(?:(?!^[ \t]*config [A-Za-z0-9_]+\s*$).*(?:\n|$))*)"
    )
    matched = list(pattern.finditer(text))
    if len(matched) != 1:
        raise RuntimeError(f"SDK Config-build.in has {len(matched)} USE_APK declarations; expected one")
    section = matched[0].group(0)
    if not re.search(r"(?m)^\s*bool\s*$", section):
        raise RuntimeError("SDK USE_APK is not the expected boolean Kconfig symbol")
    default_re = re.compile(r"(?m)^(?P<indent>[ \t]*)default [yn][ \t]*$")
    defaults = list(default_re.finditer(section))
    if len(defaults) != 1:
        raise RuntimeError(f"SDK USE_APK has {len(defaults)} defaults; expected one")
    new_section = default_re.sub(
        lambda m: f"{m.group('indent')}default {'y' if use_apk else 'n'}", section, count=1
    )
    config_build.write_text(text[:matched[0].start()] + new_section + text[matched[0].end():], encoding="utf-8")


def prepare_sdk_mode(sdk: Path, entry: dict[str, object]) -> None:
    mode = str(entry.get("sdk_mode", "standard"))
    if mode == "standard":
        return
    if mode != "kwrt-opkg":
        raise ValueError(f"unsupported SDK mode: {mode}")

    # Preserve the 25.x SDK compiler/toolchain/ABI. Do not mix 24.x binaries.
    # SDK USE_APK is unprompted in Config-build.in, so changing .config alone
    # cannot override the original default after make defconfig.
    set_sdk_package_manager_default(sdk, use_apk=False)
    set_config(sdk / ".config", "CONFIG_USE_APK", "n")
    # The SDK already ships scripts/ipkg-build for IPK creation; fail early if
    # its build dependencies are not present rather than silently emitting APK.
    if not (sdk / "scripts" / "ipkg-build").is_file():
        raise RuntimeError("SDK does not ship scripts/ipkg-build; IPK mode unavailable")


# Architectures OpenWrt's rust/host cannot target (RUST_ARCH_DEPENDS rejects
# them at defconfig). CI cross-builds SponsorBlockTV with a pinned nightly
# and -Z build-std, linking against the SDK toolchain/sysroot, then hands
# the binaries to the SDK packaging step via SPONSORBLOCKTV_PREBUILT_DIR.
EXTERNAL_RUST_TOOLCHAIN = "nightly-2026-12-16"
EXTERNAL_RUST_TARGETS = {
    # architecture: (cargo --target argument, target name for env vars)
    "armeb_xscale": ("ci/rust-targets/armeb-unknown-linux-musleabi.json", "armeb-unknown-linux-musleabi"),
    "mips64_mips64r2": ("mips64-openwrt-linux-musl", "mips64-openwrt-linux-musl"),
    "mips64_octeonplus": ("mips64-openwrt-linux-musl", "mips64-openwrt-linux-musl"),
    "mips64el_mips64r2": ("ci/rust-targets/mips64el-openwrt-linux-musl.json", "mips64el-openwrt-linux-musl"),
}


def external_rust_spec(architecture: str) -> tuple[str, str] | None:
    """Return the external-Rust target for a package architecture.

    The SponsorBlockTV Makefile switches to external Rust by ARCH
    (armeb/mips64/mips64el), so every architecture variant of those
    families needs a target here; an exact-name miss must not silently
    drop SPONSORBLOCKTV_PREBUILT_DIR and fail packaging. Variants share
    the family target and link against their own SDK sysroot.
    """
    spec = EXTERNAL_RUST_TARGETS.get(architecture)
    if spec is not None:
        return spec
    if architecture.startswith("armeb_"):
        return EXTERNAL_RUST_TARGETS["armeb_xscale"]
    if architecture.startswith("mips64el_"):
        return EXTERNAL_RUST_TARGETS["mips64el_mips64r2"]
    if architecture.startswith("mips64_"):
        return EXTERNAL_RUST_TARGETS["mips64_mips64r2"]
    return None


def prebuilt_cache_identity(entry, root: Path, sdk: Path, architecture: str, target_arg: str, target_name: str) -> tuple[Path, str]:
    """Bind native prebuilt bytes to exact Rust, SDK and resolved build configuration."""
    digest = hashlib.sha256()
    digest.update(architecture.encode())
    digest.update(EXTERNAL_RUST_TOOLCHAIN.encode())
    digest.update(str(entry.get("sdk_sha256", "")).encode())
    crate = root / "utils" / "sponsorblocktv" / "rust"
    for path in sorted(crate.rglob("*")):
        if path.is_file() and "target" not in path.relative_to(crate).parts:
            digest.update(str(path.relative_to(crate)).encode())
            digest.update(path.read_bytes())
    if target_arg.endswith(".json"):
        digest.update((root / target_arg).read_bytes())
    # Packaging format alone changes no Rust code. All other actual config
    # values, including Kmods, and evaluated metadata enter the key. This
    # safely permits exact paired APK/IPK reuse but never across a conflicting
    # option or different closure. Version 2 requires byte integrity metadata.
    symbols = config_dict((sdk / ".config").read_text())
    symbols.pop("CONFIG_USE_APK", None)
    digest.update(b"prebuilt-v2\0")
    # Bind built-in target mappings as well as JSON targets, and the exact
    # builder recipe (cargo args, linker/env flags, feature policy). A future
    # shared-builder edit must not silently reuse an older binary.
    for value in (target_arg, target_name):
        digest.update(value.encode() + b"\0")
    digest.update((root / "ci/build_sdk.py").read_bytes())
    digest.update(str(sorted(symbols.items())).encode())
    for name in ("tmp/.packageinfo", "tmp/.packagedeps"):
        digest.update((sdk / name).read_bytes())
    key = digest.hexdigest()
    cache_root = Path(os.environ.get("RUSTWRT_PREBUILT_CACHE_DIR", root / ".cache" / "rustwrt-prebuilt"))
    return cache_root / f"{architecture}-v2-{key}", key


def prebuilt_cache_identity_or_none(entry, root: Path, sdk: Path, architecture: str, target_arg: str, target_name: str):
    try:
        return prebuilt_cache_identity(entry, root, sdk, architecture, target_arg, target_name)
    except (OSError, ValueError, UnicodeError) as exc:
        # An unfamiliar baseline SDK config cannot authorize cache reuse, but
        # must not prevent the ordinary native Rust build.
        print(f"::notice::External Rust prebuilt cache unavailable: {type(exc).__name__}", flush=True)
        return None


def verified_prebuilt(cache_dir: Path, key: str, binaries: tuple[str, ...]) -> bool:
    try:
        if cache_dir.is_symlink() or (cache_dir / "manifest.json").is_symlink():
            return False
        manifest = load_json(cache_dir / "manifest.json")
        if not isinstance(manifest, dict) or manifest.get("key") != key or set(manifest.get("files", {})) != set(binaries):
            return False
        return all((cache_dir / name).is_file() and not (cache_dir / name).is_symlink()
                   and (cache_dir / name).stat().st_size == manifest["files"][name]["size"]
                   and sha256_file(cache_dir / name) == manifest["files"][name]["sha256"]
                   for name in binaries)
    except (OSError, TypeError, ValueError, KeyError):
        return False


def external_rust_prebuilt(entry, root: Path, sdk: Path, temporary: Path, *,
                           isolated: bool = False, verify=None) -> Path | None:
    """Cross-build sponsorblocktv binaries for external-Rust architectures."""
    architecture = str(entry.get("architecture", ""))
    spec = external_rust_spec(architecture)
    if spec is None:
        return None
    target_arg, target_name = spec
    cache = prebuilt_cache_identity_or_none(entry, root, sdk, architecture, target_arg, target_name)
    cache_dir, cache_key = cache if cache else (temporary / "uncacheable-prebuilt", "")
    if isolated:
        cache_dir = temporary / "experimental-prebuilt-cache"
    binaries = ("sponsorblocktv-cast-bridge", "sponsorblocktv-engine")
    if cache and verified_prebuilt(cache_dir, cache_key, binaries):
        print(f"Reusing cached external-Rust prebuilt {cache_dir}", flush=True)
        prebuilt = temporary / "prebuilt"
        prebuilt.mkdir(parents=True, exist_ok=True)
        for binary in binaries:
            shutil.copy2(cache_dir / binary, prebuilt / binary)
        return prebuilt
    if target_arg.endswith(".json"):
        target_arg = str(root / target_arg)
    # OpenSSL headers/libs must exist in the SDK staging dir before cargo.
    live(["make", "package/feeds/base/openssl/compile", "-j4", "V=sc"], sdk)
    if verify is not None:
        verify("external OpenSSL prebuild")
    staging_candidates = sorted(sdk.glob("staging_dir/target-*/usr/include/openssl/ssl.h"))
    if not staging_candidates:
        raise RuntimeError("libopenssl headers not found in SDK staging dir")
    staging_usr = staging_candidates[0].parents[2]
    toolchain_bins = sorted(sdk.glob("staging_dir/toolchain-*/bin/*-openwrt-linux-*-gcc"))
    toolchain_bins = [b for b in toolchain_bins if "musl" in b.name]
    if not toolchain_bins:
        raise RuntimeError("SDK musl gcc not found")
    gcc = toolchain_bins[0]
    env = dict(os.environ)
    env["PATH"] = str(Path.home() / ".cargo" / "bin") + os.pathsep + env.get("PATH", "")
    # Ensure the pinned nightly with rust-src (build-std) is available.
    probe = subprocess.run(
        ["rustup", "run", EXTERNAL_RUST_TOOLCHAIN, "rustc", "--version"],
        capture_output=True, text=True, env=env,
    )
    if probe.returncode != 0:
        live(["rustup", "toolchain", "install", EXTERNAL_RUST_TOOLCHAIN,
              "--profile", "minimal", "--component", "rust-src"], root, env)
    env_key = target_name.upper().replace("-", "_")
    env[f"CARGO_TARGET_{env_key}_LINKER"] = str(gcc)
    env[f"CC_{target_name.replace('-', '_')}"] = str(gcc)
    env[f"AR_{target_name.replace('-', '_')}"] = str(gcc).rsplit("-gcc", 1)[0] + "-ar"
    env["OPENSSL_NO_VENDOR"] = "1"
    env["OPENSSL_STATIC"] = "0"
    env["OPENSSL_DIR"] = str(staging_usr)
    env["OPENSSL_INCLUDE_DIR"] = str(staging_usr / "include")
    env["OPENSSL_LIB_DIR"] = str(staging_usr / "lib")
    env["STAGING_DIR"] = str(sdk / "staging_dir")
    cargo_target_dir = temporary / "cargo-target"
    env["CARGO_TARGET_DIR"] = str(cargo_target_dir)
    crate = root / "utils" / "sponsorblocktv" / "rust"
    live([
        "cargo", f"+{EXTERNAL_RUST_TOOLCHAIN}", "build", "--release", "--locked",
        "--features", "discovery",
        "--bin", "sponsorblocktv-cast-bridge", "--bin", "sponsorblocktv-engine",
        "-Z", "build-std=std,panic_abort", "-Z", "json-target-spec",
        "--target", target_arg,
    ], crate, env)
    built_dir = cargo_target_dir / target_name / "release"
    prebuilt = temporary / "prebuilt"
    prebuilt.mkdir(parents=True, exist_ok=True)
    for binary in ("sponsorblocktv-cast-bridge", "sponsorblocktv-engine"):
        source = built_dir / binary
        if not source.is_file():
            raise RuntimeError(f"external Rust build produced no {binary}")
        shutil.copy2(source, prebuilt / binary)
    # Populate the shared prebuilt cache so the paired APK/IPK entry and
    # later runs reuse these binaries instead of rebuilding with cargo.
    if cache:
        cache_dir.mkdir(parents=True, exist_ok=True)
        for binary in binaries:
            shutil.copy2(prebuilt / binary, cache_dir / binary)
        save_json(cache_dir / "manifest.json", {"key": cache_key, "files": {
            binary: {"size": (cache_dir / binary).stat().st_size,
                     "sha256": sha256_file(cache_dir / binary)} for binary in binaries
        }})
    return prebuilt


def strip_unneeded_kernel_packages(config: Path, keep: set[str]) -> None:
    """Deselect SDK-default packages before building the selected ones.

    The SDK .config selects the target's default package set (~1000
    kmod-* modules, firewall4, libopenssl engine helpers, ...). None of
    that is needed to build RustWRT user packages, but the dependency
    graph still builds package/kernel/linux and crypto kmods, wasting
    runner time and emitting the ignored modules.builtin.modinfo
    Error 1. Removing every package selection except the selected
    packages and re-running defconfig lets Kconfig re-select only the
    dependencies a selected package truly needs; a package that really
    depends on a kernel module still gets it back.
    """
    kept = []
    for line in config.read_text(encoding="utf-8", errors="replace").splitlines():
        match = re.match(r"^CONFIG_PACKAGE_([^=]+)=[ym]$", line)
        if match and match.group(1) not in keep:
            continue
        if re.match(r"^CONFIG_DEFAULT_(?!TARGET_)[^=]+=y$", line):
            continue
        if re.match(r"^CONFIG_ALL(_KMODS|_NONSHARED)?=y$", line):
            continue
        kept.append(line)
    kept.extend(f"# CONFIG_{symbol} is not set" for symbol in ("ALL", "ALL_KMODS", "ALL_NONSHARED"))
    config.write_text("\n".join(kept) + "\n", encoding="utf-8")


# The SDK compiles runtime dependencies even when the planner is only
# collecting LuCI outputs. Their recipes ultimately depend on the daemon.
SPONSORBLOCKTV_BUILD_ROOTS = frozenset({
    "sponsorblocktv", "luci-app-sponsorblocktv", "luci-i18n-sponsorblocktv-vi",
})


AGGREGATE_TARGET = "rustwrt-ci-compile"


def compile_selected_packages(sdk: Path, names: list[str], entry: dict[str, object],
                              prebuilt: Path | None) -> None:
    """Compile selected recipes in the same inner SDK Make DAG.

    Multiple outer Make goals invoke separate recursive Make processes in
    OpenWrt's toplevel.mk. Add one goal to the disposable extracted SDK's
    OPENWRT_BUILD branch instead, retaining normal prerequisite/config checks.
    Never edit the pristine SDK cache or disable dependency scheduling.
    """
    if not names:
        return
    if any(not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.+\-]*", name) for name in names):
        raise ValueError("invalid package name for SDK compile target")
    if len(set(names)) != len(names):
        raise ValueError("duplicate selected package build target")
    targets = [f"package/feeds/rustwrt/{name}/compile" for name in names]
    makefile = sdk / "Makefile"
    original = makefile.read_bytes()
    # The SDK's inner branch imports package/Makefile exactly once.
    marker = b"  include package/Makefile\n"
    if original.count(marker) != 1 or AGGREGATE_TARGET.encode() in original:
        raise RuntimeError("unsupported SDK Makefile layout for aggregate compile")
    branch = original.find(b"\nelse\n  include rules.mk\n")
    if branch < 0 or original.find(marker) < branch:
        raise RuntimeError("SDK package include is outside expected inner build branch")
    injected = (
        f"\n.PHONY: {AGGREGATE_TARGET}\n"
        f"{AGGREGATE_TARGET}: {' '.join(targets)}\n"
    ).encode("ascii")
    command = ["make", AGGREGATE_TARGET, "-j4", "V=sc"]
    source_cache = os.environ.get("RUSTWRT_SOURCE_CACHE_DIR")
    if source_cache:
        Path(source_cache).mkdir(parents=True, exist_ok=True)
        command.append(f"DL_DIR={source_cache}")
    if not SPONSORBLOCKTV_BUILD_ROOTS.isdisjoint(names):
        command.append("SPONSORBLOCKTV_NATIVE_ABI=" + safe_id(str(entry["sdk_id"])))
        if prebuilt is not None:
            command.append(f"SPONSORBLOCKTV_PREBUILT_DIR={prebuilt}")
    try:
        makefile.write_bytes(original.replace(marker, marker + injected, 1))
        live(command, sdk)
    finally:
        makefile.write_bytes(original)


def package_stamp(path: Path) -> tuple[int, int, int, int]:
    stat = path.stat()
    return stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


def _build_attempt(entry: dict[str, object], root: Path, output: Path, *,
                   experiment: bool = False, isolated: bool = False,
                   fallback_signature: dict[str, str] | None = None,
                   baseline_diagnostic: bool = False,
                   fallback_kernel_sha: str | None = None) -> dict[str, object]:
    output.mkdir(parents=True, exist_ok=True)
    packages_output = output / "packages"
    packages_output.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="rustwrt-sdk-") as temporary_name:
        temporary = Path(temporary_name)
        expected_sdk_sha = str(entry["sdk_sha256"])
        sdk = restore_extracted_sdk(expected_sdk_sha, temporary / "extract")
        if sdk is None:
            archive = temporary / "sdk.tar"
            cached_sdk_download(str(entry["sdk_url"]), archive, expected_sdk_sha, download)
            sdk = extract_sdk(archive, temporary / "extract")
            # Only pristine SDK contents are cached, before changing any
            # Kconfig, feed or build files. APK and IPK never share staging.
            store_extracted_sdk(expected_sdk_sha, sdk)

        feeds = sdk / "feeds.conf.default"
        with feeds.open("a", encoding="utf-8") as handle:
            handle.write(f"\nsrc-link rustwrt {root}\n")
        update_feeds(sdk, live)
        # -a installs thousands of unrelated recipes and can produce Kconfig
        # cycles (for example nginx modules). Install only selected RustWRT
        # packages and their recursive feed dependencies.
        selected = sorted({str(package["name"]) for package in entry["packages"]})
        for name in selected:
            live(["./scripts/feeds", "install", "-p", "rustwrt", name], sdk)
        # SponsorBlockTV explicitly includes the rust host makefile from
        # feeds/packages/lang/rust; ensure its source package is installed.
        external_rust = external_rust_spec(str(entry.get("architecture", ""))) is not None
        needs_sponsorblocktv = not SPONSORBLOCKTV_BUILD_ROOTS.isdisjoint(selected)
        if needs_sponsorblocktv and not external_rust:
            live(["./scripts/feeds", "install", "-p", "packages", "rust"], sdk)
        if needs_sponsorblocktv and external_rust:
            # External-Rust prebuild needs target OpenSSL in staging first.
            live(["./scripts/feeds", "install", "-p", "packages", "openssl"], sdk)

        # scripts/feeds install refreshes .config with make defconfig.
        # Set CONFIG_USE_APK only after all feed installations to prevent
        # their Kconfig refresh from restoring SDK default (APK=y).
        prepare_sdk_mode(sdk, entry)
        config = sdk / ".config"
        with config.open("a", encoding="utf-8") as handle:
            for package in entry["packages"]:
                handle.write(f"{package_symbol(str(package['name']))}=m\n")
        live(["make", "defconfig"], sdk)
        strip_unneeded_kernel_packages(config, set(selected))
        ccache_dir = os.environ.get("RUSTWRT_CCACHE_DIR")
        if ccache_dir:
            Path(ccache_dir).mkdir(parents=True, exist_ok=True)
            set_config(config, "CONFIG_CCACHE", "y")
            set_config(config, "CONFIG_CCACHE_DIR", f'"{ccache_dir}"')
        live(["make", "defconfig"], sdk)
        transaction = None
        production_info = None
        policy = entry.get("kmod_policy")
        if policy is not None and (experiment or baseline_diagnostic):
            raise ValueError("cannot use experimental flags with a production policy")
        if policy not in (None, BASELINE, GUARDED):
            raise ValueError("unknown planned Kmod policy")
        if policy == BASELINE:
            production_info = {"policy": BASELINE, "status": "baseline"}
        if policy == GUARDED:
            if not qualified(entry):
                raise ValueError("unqualified planned Kmod policy")
            extra_roots = [EXTRA_OPENSSL_ROOT] if needs_sponsorblocktv and external_rust else []
            try:
                reaches_kernel, dag_sha = kernel_recipe_proof(sdk, selected, extra_roots)
                if not reaches_kernel:
                    production_info = {"policy": GUARDED, "status": "no-kernel", "dag_sha256": dag_sha}
                else:
                    transaction = KmodTransaction(sdk, temporary / "kmod-baseline", selected, extra_roots,
                                                  rollback=True)
                    proof = transaction.prepare(
                        lambda command, cwd: live(["timeout", "--kill-after=5s", "90s", *command], cwd)
                    )
                    production_info = {"policy": GUARDED, "status": "optimized", "proof": proof,
                                       "baseline_signature": transaction.baseline_signature}
                    print(f"Native Kmod closure: {proof['baseline_kmods']} -> {proof['candidate_kmods']}", flush=True)
            except (UnsafeCandidate, OSError, RuntimeError, subprocess.SubprocessError, UnicodeError) as exc:
                # No compile has run. Restore the entire original generated
                # metadata and source/config, and verify frozen kernel bytes.
                # If rollback cannot be proven, do not build in this workspace.
                rollback_status = "restored" if transaction is not None and transaction.mutated else "not-mutated"
                if transaction is not None:
                    transaction.restore_before_compile()
                transaction = None
                production_info = {"policy": GUARDED, "status": "fallback", "rollback_status": rollback_status,
                                   "reason": f"{type(exc).__name__}: {exc}"[:500]}
                print(f"::notice::Kmod guard uses normal baseline: {production_info['reason']}", flush=True)
        original_signature = None
        baseline_evidence = None
        if baseline_diagnostic:
            baseline_evidence = {"status": "baseline", "baseline_signature": baseline_signature(sdk),
                                 "kernel_identity_sha256": digest(kernel_identity(kernel_directory(sdk)))}
        if fallback_kernel_sha is not None and digest(kernel_identity(kernel_directory(sdk))) != fallback_kernel_sha:
            raise RuntimeError("fresh fallback SDK kernel ABI differs from pre-experiment kernel")
        if fallback_signature is not None and baseline_signature(sdk) != fallback_signature:
            raise RuntimeError("fresh fallback SDK baseline does not match pre-experiment configuration")
        try:
            if experiment:
                original_signature = baseline_signature(sdk)
                transaction = KmodTransaction(
                    sdk, temporary / "kmod-baseline", selected,
                    [EXTRA_OPENSSL_ROOT] if needs_sponsorblocktv and external_rust else [],
                )
                proof = transaction.prepare(live)
                print(f"Experimental native Kmod closure: {proof['baseline_kmods']} -> {proof['candidate_kmods']}", flush=True)
            config_text = config.read_text(encoding="utf-8", errors="replace")
            actual_format = "apk" if re.search(r"^CONFIG_USE_APK=y$", config_text, re.M) else "ipk"
            if actual_format != entry["format"]:
                raise RuntimeError(f"SDK package format is {actual_format}, expected {entry['format']}")
            supported = []
            unsupported = []
            # Cross-build external-Rust binaries once per entry. The prebuilt
            # dir is passed to the aggregate package command below, not only to
            # sponsorblocktv itself: a dependent package (luci-app) can pull
            # sponsorblocktv into the shared make invocation, which must not
            # compile it without SPONSORBLOCKTV_PREBUILT_DIR.
            prebuilt = None
            if needs_sponsorblocktv and external_rust:
                prebuilt = (external_rust_prebuilt(entry, root, sdk, temporary, isolated=isolated,
                                                      verify=transaction.verify if transaction else None)
                            if isolated or transaction else external_rust_prebuilt(entry, root, sdk, temporary))
                if prebuilt is None:
                    raise RuntimeError(
                        f"external Rust prebuilt unavailable for {entry.get('architecture')}"
                    )
            for package in entry["packages"]:
                name = str(package["name"])
                if f"{package_symbol(name)}=m" not in config_text and f"{package_symbol(name)}=y" not in config_text:
                    unsupported.append({
                        **package,
                        "reason": "package-selection-rejected-by-sdk",
                        "evidence": f"{package_symbol(name)} was removed by make defconfig",
                    })
                    continue
                supported.append(package)

            # Outputs must be written by this build, not inherited from an SDK
            # archive or the external-Rust prerequisite build.
            extension = str(entry["format"])
            before = {path: package_stamp(path) for path in sdk.glob(f"bin/**/*.{extension}")}
            supported_names = [str(package["name"]) for package in supported]
            versions = selected_versions(sdk, supported_names)
            compile_selected_packages(sdk, supported_names, entry, prebuilt)
            if transaction:
                transaction.verify("aggregate package build")
            if fallback_kernel_sha is not None and digest(kernel_identity(kernel_directory(sdk))) != fallback_kernel_sha:
                raise RuntimeError("fallback kernel ABI drifted during build")
            if baseline_evidence:
                if (baseline_signature(sdk) != baseline_evidence["baseline_signature"] or
                    digest(kernel_identity(kernel_directory(sdk))) != baseline_evidence["kernel_identity_sha256"]):
                    raise RuntimeError("independent baseline config/ABI drifted during build")

            built = []
            tool = apk_tool(sdk)
            for package in supported:
                name = str(package["name"])
                published_architecture = str(package["published_architecture"])
                source, inspection = collect_package(
                    sdk, name, extension, published_architecture, versions[name], before, tool,
                )
                prefix_parts = [
                    safe_id(str(entry["track"])),
                    safe_id(str(entry["firmware"])),
                    safe_id(published_architecture),
                ]
                if entry["format"] == "ipk":
                    # OPKG records an arbitrary Filename, so retain SDK/fingerprint
                    # identity for ABI-split packages with otherwise equal names.
                    prefix_parts.extend((
                        safe_id(str(entry["sdk_id"])),
                        str(package["fingerprint"])[:12],
                    ))
                prefix = "--".join(prefix_parts)
                asset_name = prefix + "--" + source.name
                destination = packages_output / asset_name
                if destination.exists():
                    raise RuntimeError(f"duplicate SDK output asset: {asset_name}")
                fields = inspection["fields"]
                shutil.copy2(source, destination)
                dependencies = abi_dependencies(fields) if entry["format"] == "ipk" else []
                built.append({
                    **package,
                    "asset": asset_name,
                    "original_filename": source.name,
                    "size": destination.stat().st_size,
                    "sha256": sha256_file(destination),
                    "control": fields,
                    "payload_files": inspection.get("files", []),
                    "abi_dependencies": dependencies,
                    "abi_key": safe_id("-".join(dependencies) or str(entry["sdk_id"])),
                })

            if production_info is not None:
                for record in built + unsupported:
                    record["build_optimization"] = production_info
            result = {
                "schema": 1,
                "entry": {key: value for key, value in entry.items() if key != "packages"},
                "built": built,
                "unsupported": unsupported,
                **({"kmod_optimization": {"status": "optimized", "proof": transaction.proof,
                                         "baseline_signature": original_signature}}
                   if experiment and transaction else {"kmod_optimization": baseline_evidence} if baseline_evidence else {}),
                **({"kmod_optimization": production_info} if production_info else {}),
            }
            if policy is not None and not validate_result_policy(entry, result):
                raise RuntimeError("invalid planned Kmod policy evidence")
            return result
        except (UnsafeCandidate, OSError, RuntimeError, subprocess.SubprocessError, UnicodeError) as exc:
            if experiment:
                raise ExperimentRejected(f"{type(exc).__name__}: {exc}", original_signature,
                                         digest(transaction.kernel_before) if transaction else None) from exc
            raise


def build(entry: dict[str, object], root: Path, output: Path, *,
          experiment_kmod_closure: bool = False, experiment_kmod_baseline: bool = False) -> dict[str, object]:
    """Normal production build unless explicitly invoked by isolated canary.

    The experiment never uses completed-entry cache and stages every output
    in a separate directory. Any rejected candidate discards its entire SDK
    and artifacts, rebuilding from pristine with original config.
    """
    if experiment_kmod_closure and experiment_kmod_baseline:
        raise ValueError("choose one experimental build mode")
    if experiment_kmod_baseline:
        return _build_attempt(entry, root, output, isolated=True, baseline_diagnostic=True)
    if not experiment_kmod_closure:
        return _build_attempt(entry, root, output)
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        raise RuntimeError("experimental build needs an empty output directory")
    with tempfile.TemporaryDirectory(prefix="rustwrt-kmod-experiment-", dir=output.parent) as temp_name:
        temporary = Path(temp_name)
        selected_output = temporary / "candidate"
        try:
            result = _build_attempt(entry, root, selected_output, experiment=True, isolated=True)
        except ExperimentRejected as rejected:
            print(f"::warning::Kmod experiment rejected; using clean baseline: {rejected}", flush=True)
            selected_output = temporary / "fallback"
            result = _build_attempt(entry, root, selected_output, isolated=True,
                                    fallback_signature=rejected.baseline, fallback_kernel_sha=rejected.kernel_sha256)
            result["kmod_optimization"] = {"status": "fallback", "reason": str(rejected),
                                           "baseline_signature": rejected.baseline,
                                           "kernel_identity_sha256": rejected.kernel_sha256}
        # Do not expose any partially built or rejected candidate outputs.
        (selected_output / "packages").rename(output / "packages")
        return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--entry", type=Path, required=True)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--output", type=Path, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--experiment-kmod-closure", action="store_true",
                        help="isolated diagnostic build only; never used by normal CI")
    mode.add_argument("--experiment-kmod-baseline", action="store_true",
                      help="independent baseline and proof evidence for isolated diagnostic")
    args = parser.parse_args()
    result = build(load_json(args.entry), args.root.resolve(), args.output.resolve(),
                   experiment_kmod_closure=args.experiment_kmod_closure,
                   experiment_kmod_baseline=args.experiment_kmod_baseline)
    save_json(args.output / "result.json", result)
    print(f"Built {len(result['built'])} packages; unsupported {len(result['unsupported'])}")


if __name__ == "__main__":
    main()
