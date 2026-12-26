from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ci"))
import build_sdk
from sdk_kmod_guard import UnsafeCandidate
from sdk_kmod_transaction import KmodTransaction, ExperimentRejected, IGNORE_ORIGINAL, IGNORE_CANDIDATE, file_hash

from test_sdk_kmod_guard import NATIVE, BASE, CAND, META, DAG


class TransactionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.sdk = self.root / "sdk"
        self.sdk.mkdir()
        (self.sdk / "include").mkdir()
        (self.sdk / "tmp").mkdir()
        (self.sdk / "include/package-pack.mk").write_text(NATIVE)
        (self.sdk / "include/toplevel.mk").write_bytes(IGNORE_ORIGINAL)
        (self.sdk / ".config").write_text(BASE)
        (self.sdk / "Config-build.in").write_text(
            "config PACKAGE_kmod-unused\n\ttristate\n\tdefault m\n\n"
            "config PACKAGE_kmod-required\n\ttristate\n\tdefault m\n\n")
        (self.sdk / "tmp/.packageinfo").write_text(META)
        (self.sdk / "tmp/.packagedeps").write_text(DAG)
        (self.sdk / "tmp/.config-package.in").write_text("baseline")
        (self.sdk / "Makefile").write_text("fixture makefile")
        for name in (".packageauxvars", ".packageusergroup", ".config-target.in", ".config-feeds.in"):
            (self.sdk / "tmp" / name).write_text("" if name == ".packageusergroup" else "fixture")
        kernel = self.sdk / "build_dir/target-test/linux-test/linux-6"
        for name in (".config", "Module.symvers", "modules.builtin", "include/config/kernel.release",
                     "include/generated/autoconf.h", "include/generated/utsrelease.h", "drivers/f.ko"):
            p = kernel / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(f"fixture {name}")

    def prepare_make(self, cmd, cwd):
        self.assertEqual((cmd, cwd), (["make", "defconfig"], self.sdk))
        self.assertEqual((cwd / "include/toplevel.mk").read_bytes(), IGNORE_CANDIDATE)
        self.assertFalse((cwd / "tmp/.config-package.in").exists())
        (cwd / ".config").write_text(CAND)
        (cwd / "tmp/.config-package.in").write_text("native regenerated")

    def test_prepare_verify_and_detect_drift(self):
        tx = KmodTransaction(self.sdk, self.root / "snapshot", ["root"], [])
        proof = tx.prepare(self.prepare_make)
        self.assertEqual((proof["baseline_kmods"], proof["candidate_kmods"]), (3, 2))
        self.assertEqual((self.root / "snapshot/.config").read_text(), BASE)
        self.assertEqual((self.root / "snapshot/include/toplevel.mk").read_bytes(), IGNORE_ORIGINAL)
        tx.verify("after compile")
        (self.sdk / ".config").write_text(BASE)
        with self.assertRaisesRegex(UnsafeCandidate, "changed at after compile"):
            tx.verify("after compile")

    def test_native_usergroup_order_is_not_an_abi_change(self):
        path = self.sdk / "tmp/.packageusergroup"
        rows = ["user demo 42 package/foo/Makefile", "group demo 42 package/foo/Makefile"]
        path.write_text("\n".join(rows) + "\n")
        first = file_hash(path)
        path.write_text("\n".join(reversed(rows)) + "\n")
        self.assertEqual(file_hash(path), first)
        path.write_text("\n".join(rows + [rows[0]]) + "\n")
        with self.assertRaisesRegex(UnsafeCandidate, "user/group metadata"):
            file_hash(path)

    def test_prebuild_rollback_restores_complete_generated_metadata(self):
        (self.sdk / "tmp/hidden").write_text("original")
        (self.sdk / ".config.old").write_text("original old")
        tx = KmodTransaction(self.sdk, self.root / "snapshot", ["root"], [], rollback=True)
        def failed_make(command, cwd):
            (cwd / "tmp/.packageinfo").write_text("broken")
            (cwd / "tmp/extra").touch()
            (cwd / "tmp/hidden").write_text("changed")
            (cwd / ".config.old").write_text("changed")
            raise RuntimeError("native configuration failed")
        with self.assertRaisesRegex(RuntimeError, "configuration failed"):
            tx.prepare(failed_make)
        tx.restore_before_compile()
        self.assertEqual((self.sdk / ".config").read_text(), BASE)
        self.assertEqual((self.sdk / "include/toplevel.mk").read_bytes(), IGNORE_ORIGINAL)
        self.assertEqual((self.sdk / "tmp/hidden").read_text(), "original")
        self.assertEqual((self.sdk / ".config.old").read_text(), "original old")
        self.assertFalse((self.sdk / "tmp/extra").exists())

    def test_rollback_rejects_kernel_change(self):
        tx = KmodTransaction(self.sdk, self.root / "snapshot", ["root"], [], rollback=True)
        tx.prepare(self.prepare_make)
        (tx.kernel / "drivers/f.ko").write_text("different")
        with self.assertRaisesRegex(UnsafeCandidate, "cannot prove safe SDK rollback"):
            tx.restore_before_compile()

    def test_unsupported_layout_never_runs_make(self):
        (self.sdk / "include/toplevel.mk").write_bytes(b"other")
        tx = KmodTransaction(self.sdk, self.root / "snapshot", ["root"], [])
        with mock.patch.object(self, "prepare_make") as live:
            with self.assertRaisesRegex(UnsafeCandidate, "unsupported native SDK IGNORE_PACKAGES"):
                tx.prepare(live)
        live.assert_not_called()
        self.assertEqual((self.sdk / ".config").read_text(), BASE)

    def test_proof_detects_kernel_change_after_make(self):
        tx = KmodTransaction(self.sdk, self.root / "snapshot", ["root"], [])
        tx.prepare(self.prepare_make)
        (tx.kernel / "drivers/f.ko").write_text("different")
        with self.assertRaisesRegex(UnsafeCandidate, "kernel ABI/config/module bytes differ"):
            tx.verify("after build")

    def test_experiment_fallback_discards_partial_output(self):
        output = self.root / "output"
        signature = {"foo": "known"}
        attempts = []
        def attempt(entry, root, target, **options):
            attempts.append(options)
            packages = target / "packages"
            packages.mkdir(parents=True)
            if options.get("experiment"):
                (packages / "poisoned").touch()
                raise ExperimentRejected("unsafe metadata", signature)
            self.assertEqual(options["fallback_signature"], signature)
            (packages / "verified").touch()
            return {"built": [], "unsupported": []}
        with mock.patch.object(build_sdk, "_build_attempt", side_effect=attempt):
            result = build_sdk.build({}, self.root, output, experiment_kmod_closure=True)
        self.assertEqual(result["kmod_optimization"]["status"], "fallback")
        self.assertEqual(len(attempts), 2)
        self.assertEqual([p.name for p in (output / "packages").iterdir()], ["verified"])

    def test_ordinary_build_unchanged(self):
        with mock.patch.object(build_sdk, "_build_attempt", return_value={}) as attempt:
            build_sdk.build({}, self.root, self.root / "output")
        attempt.assert_called_once_with({}, self.root, self.root / "output")

    def test_baseline_failure_leaks_no_candidate_output(self):
        output = self.root / "output"
        def attempt(entry, root, target, **options):
            packages = target / "packages"
            packages.mkdir(parents=True)
            (packages / "partial").touch()
            if options.get("experiment"):
                raise ExperimentRejected("unsafe metadata")
            raise RuntimeError("baseline failed")
        with mock.patch.object(build_sdk, "_build_attempt", side_effect=attempt):
            with self.assertRaisesRegex(RuntimeError, "baseline failed"):
                build_sdk.build({}, self.root, output, experiment_kmod_closure=True)
        self.assertEqual(list(output.iterdir()), [])

    def test_success_never_falls_back(self):
        output = self.root / "output"
        def attempt(entry, root, target, **options):
            self.assertTrue(options["experiment"])
            (target / "packages").mkdir(parents=True)
            (target / "packages/verified").touch()
            return {"built": [], "unsupported": [], "kmod_optimization": {"status": "optimized"}}
        with mock.patch.object(build_sdk, "_build_attempt", side_effect=attempt) as call:
            result = build_sdk.build({}, self.root, output, experiment_kmod_closure=True)
        self.assertEqual(call.call_count, 1)
        self.assertEqual(result["kmod_optimization"]["status"], "optimized")
        self.assertTrue((output / "packages/verified").is_file())


if __name__ == "__main__":
    unittest.main()
