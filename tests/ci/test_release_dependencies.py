from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
from release_dependencies import compare_versions, dependencies_satisfied, dependency_failures, version_satisfied


def state(name, fmt="apk", arch="all", sdk="universal", abi="25.12"):
    return {"package": name, "track": fmt + "-25", "format": fmt, "manager": "apk" if fmt == "apk" else "opkg",
            "firmware": "25.12.6", "architecture": arch, "abi_family": abi, "sdk_sha256": sdk,
            "fingerprint": name + "-" + fmt + "-" + arch + "-" + sdk}


def verified(entry, version="0.2.2-r2", depends=""):
    return {**entry, "status": "built", "control": {"Package": entry["package"], "Version": version,
            "Architecture": "noarch" if entry["format"] == "apk" and entry["architecture"] == "all" else entry["architecture"],
            "Depends": depends}}


class VersionTests(unittest.TestCase):
    def test_common_native_order(self):
        for fmt in ("apk", "ipk"):
            for a, b, want in (
                ("0.2.2-r1", "0.2.2-r2", -1), ("0.2.2-r10", "0.2.2-r2", 1),
                ("1.2.9-r1", "1.2.10-r1", -1), ("1.2-r1", "1.2.0-r1", -1),
                ("1.2-r1", "1.2-r1", 0), ("1.2", "1.2-r0", -1),
            ):
                self.assertEqual(compare_versions(a, b, fmt), want, (fmt, a, b))
    def test_native_specific_versions(self):
        self.assertLess(compare_versions("1.2_rc1-r1", "1.2-r1", "apk"), 0)
        self.assertGreater(compare_versions("1.2_p1-r1", "1.2-r1", "apk"), 0)
        self.assertLess(compare_versions("1.01-r1", "1.1-r1", "apk"), 0)
        self.assertLess(compare_versions("2026.07.09~a1-r3", "2026.07.09~b2-r3", "apk"), 0)
        self.assertLess(compare_versions("1.2~rc1-r1", "1.2-r1", "ipk"), 0)
        self.assertGreater(compare_versions("1:1.0-r1", "0:99.0-r1", "ipk"), 0)
        self.assertEqual(compare_versions("1.01-r1", "1.1-r1", "ipk"), 0)
        self.assertLess(compare_versions("2026.07.09~a1-r3", "2026.07.09~b2-r3", "ipk"), 0)
    def test_predicates(self):
        self.assertFalse(version_satisfied("0.2.2-r1", ">=", "0.2.2-r2", "apk"))
        self.assertTrue(version_satisfied("0.2.2-r2", ">=", "0.2.2-r2", "ipk"))
        self.assertFalse(version_satisfied("1.0-r1", ">", "1.0-r1", "apk"))
        self.assertTrue(version_satisfied("1.0-r1", ">", "1.0-r1", "ipk"))
        self.assertFalse(version_satisfied("unknown", ">=", "0.2.2-r2", "apk"))
        self.assertFalse(version_satisfied("1.0-r1", "~", "1.0", "apk"))
    @unittest.skipUnless(os.environ.get("RUSTWRT_TEST_APK") or shutil.which("apk"), "requires native apk tool")
    def test_real_apk_version_reference(self):
        apk = os.environ.get("RUSTWRT_TEST_APK") or shutil.which("apk")
        pairs = [("0.2.2-r1", "0.2.2-r2"), ("0.2.2-r10", "0.2.2-r2"),
                 ("1.2-r1", "1.2.0-r1"), ("1.2", "1.2-r0"), ("1.2_rc1-r1", "1.2-r1"),
                 ("1.2_p1-r1", "1.2-r1"), ("1.01-r1", "1.1-r1"),
                 ("2026.07.09~a1-r3", "2026.07.09~b2-r3"), ("1.2-r1", "1.2-r1")]
        for a, b in pairs:
            actual = subprocess.check_output([apk, "version", "-t", a, b], text=True).strip()
            self.assertEqual(compare_versions(a, b, "apk"), {"<": -1, "=": 0, ">": 1}[actual], (a, b))
    @unittest.skipUnless(os.environ.get("RUSTWRT_TEST_OPKG") or shutil.which("opkg"), "requires native opkg tool")
    def test_real_opkg_version_reference(self):
        opkg = os.environ.get("RUSTWRT_TEST_OPKG") or shutil.which("opkg")
        pairs = [("0.2.2-r1", "0.2.2-r2"), ("0.2.2-r10", "0.2.2-r2"),
                 ("1.2-r1", "1.2.0-r1"), ("1.2", "1.2-r0"), ("1.2~rc1-r1", "1.2-r1"),
                 ("1:1.0-r1", "0:99.0-r1"), ("1.01-r1", "1.1-r1")]
        for a, b in pairs:
            expected = compare_versions(a, b, "ipk")
            for op, want in (("<<", expected < 0), ("=", expected == 0), (">>", expected > 0)):
                result = subprocess.run([opkg, "compare-versions", a, op, b], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                self.assertEqual(result.returncode == 0, want, (a, b, op))


class DependencyTests(unittest.TestCase):
    def test_actual_warp_r2_dependencies_both_formats(self):
        for fmt, dep in (("apk", "libc, warp>=0.2.2-r2, wireguard-tools"),
                         ("ipk", "warp (>=0.2.2-r2), libc, warp, wireguard-tools")):
            w, l, i = [state(n, fmt) for n in ("warp", "luci-app-warp", "luci-i18n-warp-vi")]
            expected = {"w": w, "l": l, "i": i}
            luci, i18n = verified(l, depends=dep), verified(i, depends="libc, luci-app-warp, luci-i18n-base-vi")
            self.assertFalse(dependencies_satisfied(l, luci, {"w": verified(w, "0.2.2-r1")}, expected))
            self.assertTrue(dependencies_satisfied(l, luci, {"w": verified(w)}, expected))
            self.assertFalse(dependencies_satisfied(i, i18n, {"w": verified(w)}, expected))
            self.assertTrue(dependencies_satisfied(i, i18n, {"l": luci}, expected))
            self.assertTrue(dependencies_satisfied(i, i18n, {"l": verified(l, "0.2.2-r3")}, expected))
    def test_or_coverage_for_universal_consumer(self):
        u = state("ui")
        ax = state("a", arch="x86_64", sdk="x")
        ba = state("b", arch="aarch64", sdk="a")
        expected = {"u": u, "ax": ax, "ba": ba}
        record = verified(u, depends="a>=0.2.2-r2 | b")
        self.assertFalse(dependencies_satisfied(u, record, {"ax": verified(ax)}, expected))
        self.assertTrue(dependencies_satisfied(u, record, {"ax": verified(ax), "ba": verified(ba)}, expected))
        self.assertFalse(dependencies_satisfied(u, record, {"ax": verified(ax, "0.2.2-r1"), "ba": verified(ba)}, expected))
    def test_native_exact_sdk_and_architecture(self):
        owner = state("ui", arch="x86_64", sdk="x", abi="A")
        dep = state("a", arch="x86_64", sdk="x", abi="A")
        wrong_sdk = state("a", arch="x86_64", sdk="y", abi="A")
        wrong_arch = state("a", arch="aarch64", sdk="x", abi="A")
        expected = {"owner": owner, "dep": dep, "wrong_sdk": wrong_sdk, "wrong_arch": wrong_arch}
        record = verified(owner, depends="a")
        self.assertFalse(dependencies_satisfied(owner, record, {"wrong_sdk": verified(wrong_sdk), "wrong_arch": verified(wrong_arch)}, expected))
        self.assertTrue(dependencies_satisfied(owner, record, {"dep": verified(dep)}, expected))
    def test_universal_provider_fallback_and_wrong_format(self):
        owner = state("ui", arch="x86_64", sdk="x")
        dep = state("a")
        wrong = state("a", "ipk")
        expected = {"owner": owner, "dep": dep, "wrong": wrong}
        self.assertFalse(dependencies_satisfied(owner, verified(owner, depends="a"), {"wrong": verified(wrong)}, expected))
        self.assertTrue(dependencies_satisfied(owner, verified(owner, depends="a"), {"dep": verified(dep)}, expected))
    def test_invalid_ready_provenance_and_version(self):
        owner, dep = state("ui"), state("a")
        expected = {"owner": owner, "dep": dep}
        record = verified(owner, depends="a>=0.2.2-r2")
        for changes in ({"fingerprint": "old"}, {"firmware": "25.12.5"}, {"status": "unsupported"},
                        {"control": {}}, {"control": {"Package": "a", "Version": "0.2.2-r2", "Architecture": "x86_64"}}):
            self.assertFalse(dependencies_satisfied(owner, record, {"dep": {**verified(dep), **changes}}, expected))
    def test_external_and_unsupported_syntax_fail_closed(self):
        owner, dep = state("ui"), state("a")
        expected = {"owner": owner, "dep": dep}
        self.assertTrue(dependencies_satisfied(owner, verified(owner, depends="libc, !a, so:libc.so"), {}, expected))
        self.assertFalse(dependencies_satisfied(owner, verified(owner, depends="a~1.0"), {"dep": verified(dep)}, expected))
        self.assertFalse(dependencies_satisfied(owner, verified(owner, depends="a | upstream"), {}, expected))
        self.assertIn("unsupported", dependency_failures(owner, verified(owner, depends="a=>0.2.2"), {"dep": verified(dep)}, expected)[0])
        self.assertFalse(dependencies_satisfied(owner, {}, {}, expected))
        self.assertFalse(dependencies_satisfied(owner, {"control": {}}, {}, expected))
        self.assertIn("unsupported", dependency_failures(owner, verified(owner, depends="a>=banana"), {"dep": verified(dep)}, expected)[0])


if __name__ == "__main__":
    unittest.main()
