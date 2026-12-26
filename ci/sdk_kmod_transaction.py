"""Experimental-only guarded Kconfig transaction in a disposable SDK.

Snapshots are read-only inputs. Failure is handled by throwing away the whole
attempt; the normal builder is run in a newly restored SDK, not in a partially
modified or compiled workspace.
"""
from __future__ import annotations

import hashlib
import re
import shutil
from pathlib import Path

from sdk_kmod_guard import (
    UnsafeCandidate, config_dict, digest, explicit_n_config, kernel_identity, make_dag,
    neutralize_hidden_kmod_defaults, prove_config,
)
from prepared_sdk_cache import sdk_tree_sha256

IGNORE_ORIGINAL = b"ifdef SDK\n  IGNORE_PACKAGES = linux\nendif"
IGNORE_CANDIDATE = b"ifdef SDK\n  IGNORE_PACKAGES =\nendif"
EXTRA_OPENSSL_ROOT = "package/feeds/base/openssl/compile"
# Only support the SDK's known one-target frozen kernel arrangement. No
# guessed target directory, no synthetic modules or altered ABI inputs.
SNAPSHOT_FILES = (".config", "Makefile", "Config-build.in", "include/toplevel.mk",
                  "tmp/.packageinfo", "tmp/.packagedeps", "tmp/.config-package.in",
                  "tmp/.packageauxvars", "tmp/.packageusergroup", "tmp/.config-target.in",
                  "tmp/.config-feeds.in")


class ExperimentRejected(RuntimeError):
    """The experimental attempt cannot be trusted; discard its workspace."""

    def __init__(self, reason: str, baseline: dict[str, str] | None = None,
                 kernel_sha256: str | None = None):
        super().__init__(reason)
        self.baseline = baseline
        self.kernel_sha256 = kernel_sha256


def file_hash(path: Path) -> str:
    data = path.read_bytes()
    if path.name == ".packageusergroup":
        # The native Perl generator iterates randomized hash keys. IPK's
        # resolve_file_mode_id matches the unique type/name and exact numeric
        # ID; ordering is not meaningful. Preserve exact records and reject
        # duplicate identities or unfamiliar layout before sorting.
        records = data.splitlines()
        identities = set()
        for line in records:
            m = re.fullmatch(rb"(user|group) ([A-Za-z0-9_.+\-]+) (-1|[0-9]+) (package/[A-Za-z0-9_.+\-/]+/Makefile)", line)
            if not m or (m[1], m[2]) in identities:
                raise UnsafeCandidate("unsupported native SDK user/group metadata")
            identities.add((m[1], m[2]))
        data = b"\n".join(sorted(records)) + (b"\n" if records else b"")
    return hashlib.sha256(data).hexdigest()


def baseline_signature(sdk: Path) -> dict[str, str]:
    return {name: file_hash(sdk / name) for name in SNAPSHOT_FILES}


def kernel_directory(sdk: Path) -> Path:
    paths = [p for p in sdk.glob("build_dir/target-*/linux-*/linux-*")
             if p.is_dir() and (p / ".config").is_file()]
    if len(paths) != 1 or paths[0].is_symlink():
        raise UnsafeCandidate("unsupported frozen SDK kernel layout")
    return paths[0]


class KmodTransaction:
    def __init__(self, sdk: Path, snapshot: Path, roots: list[str], extra_roots: list[str], *,
                 rollback: bool = False):
        self.sdk = sdk
        self.snapshot = snapshot
        self.roots = roots
        self.extra_roots = extra_roots
        self.baseline_signature = baseline_signature(sdk)
        self.kernel = kernel_directory(sdk)
        self.kernel_before = kernel_identity(self.kernel)
        for name in SNAPSHOT_FILES:
            source = sdk / name
            dest = snapshot / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(source.read_bytes())
            dest.chmod(0o400)
        self.mutated = False
        self.rollback_tree = None
        if rollback:
            # Save all generated metadata and original source/config, including
            # the previous .config.old if defconfig generates/replaces it.
            self.rollback_tree = snapshot / "rollback"
            self.rollback_tree.mkdir()
            shutil.copytree(sdk / "tmp", self.rollback_tree / "tmp", symlinks=True)
            self.tmp_digest = sdk_tree_sha256(sdk / "tmp")
            if sdk_tree_sha256(self.rollback_tree / "tmp") != self.tmp_digest:
                raise UnsafeCandidate("cannot snapshot generated SDK metadata")
            self.rollback_files = (".config", ".config.old", "Config-build.in", "Makefile", "include/toplevel.mk")
            for name in self.rollback_files:
                source = sdk / name
                if source.is_symlink():
                    raise UnsafeCandidate("unsupported SDK source/config symlink")
                if source.exists():
                    target = self.rollback_tree / name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(source, target)
        self.expected: dict[str, str] = {}
        self.proof: dict[str, object] | None = None

    def prepare(self, live) -> dict[str, object]:
        sdk = self.sdk
        source = self.snapshot / "Config-build.in"
        proposed, modules = neutralize_hidden_kmod_defaults(source.read_text())
        toplevel = (self.snapshot / "include/toplevel.mk").read_bytes()
        if toplevel.count(IGNORE_ORIGINAL) != 1 or toplevel.count(b"IGNORE_PACKAGES = linux") != 1:
            raise UnsafeCandidate("unsupported native SDK IGNORE_PACKAGES layout")
        initial = (self.snapshot / ".config").read_text()
        # Fixed y is never cleared; module selections introduced by real
        # Kconfig dependencies are reselected by the SDK itself.
        self.mutated = True
        (sdk / "Config-build.in").write_text(proposed)
        (sdk / ".config").write_text(explicit_n_config(initial, modules))
        expected_toplevel = toplevel.replace(IGNORE_ORIGINAL, IGNORE_CANDIDATE, 1)
        (sdk / "include/toplevel.mk").write_bytes(expected_toplevel)
        # Make regenerates the entire native package config using real rules.
        (sdk / "tmp/.config-package.in").unlink()
        live(["make", "defconfig"], sdk)
        if ((sdk / "Config-build.in").read_text() != proposed or
                (sdk / "include/toplevel.mk").read_bytes() != expected_toplevel):
            raise UnsafeCandidate("candidate SDK source changed during config generation")
        self.expected = baseline_signature(sdk)
        self.proof = self._prove()
        return self.proof

    def restore_before_compile(self) -> None:
        """Rollback only before any build; never reuse a mutated kernel."""
        if not self.mutated:
            return
        if self.rollback_tree is None or kernel_identity(self.kernel) != self.kernel_before:
            raise UnsafeCandidate("cannot prove safe SDK rollback")
        original_tmp = self.rollback_tree / "tmp"
        if sdk_tree_sha256(original_tmp) != self.tmp_digest:
            raise UnsafeCandidate("rollback snapshot changed")
        target_tmp = self.sdk / "tmp"
        if target_tmp.is_symlink() or not target_tmp.is_dir():
            raise UnsafeCandidate("unexpected generated SDK metadata layout")
        shutil.rmtree(target_tmp)
        shutil.copytree(original_tmp, target_tmp, symlinks=True)
        for name in self.rollback_files:
            target = self.sdk / name
            original = self.rollback_tree / name
            if target.is_symlink():
                raise UnsafeCandidate("unexpected mutated SDK source/config symlink")
            if original.is_file():
                shutil.copy2(original, target)
            elif target.exists():
                target.unlink()
        if (baseline_signature(self.sdk) != self.baseline_signature
                or sdk_tree_sha256(target_tmp) != self.tmp_digest
                or kernel_identity(self.kernel) != self.kernel_before):
            raise UnsafeCandidate("original SDK state not exactly restored")
        self.mutated = False

    def _prove(self) -> dict[str, object]:
        sdk, snapshot = self.sdk, self.snapshot
        return prove_config(
            sdk, snapshot / ".config", sdk / ".config", snapshot / "tmp/.packageinfo",
            sdk / "tmp/.packageinfo", snapshot / "tmp/.packagedeps", sdk / "tmp/.packagedeps",
            self.roots, self.kernel_before, kernel_identity(self.kernel),
            self.extra_roots, snapshot / "Config-build.in",
        )

    def verify(self, stage: str) -> None:
        # Run this after every Make call capable of regenerating config, and
        # before copying any output. Compare exact bytes, not a subset.
        if not self.expected or baseline_signature(self.sdk) != self.expected:
            raise UnsafeCandidate(f"candidate config/metadata changed at {stage}")
        if self._prove() != self.proof:
            raise UnsafeCandidate(f"candidate dependency/ABI proof changed at {stage}")


def kernel_recipe_proof(sdk: Path, roots: list[str], extra_roots: list[str]) -> tuple[bool, str]:
    """Cheap no-benefit gate based on the actual native Make graph."""
    config = config_dict((sdk / ".config").read_text())
    graph = make_dag(sdk, config, sdk / "tmp/.packagedeps",
                     ["package/feeds/rustwrt/" + name + "/compile" for name in roots] + extra_roots)
    return "package/kernel/linux/compile" in graph, digest(graph)
