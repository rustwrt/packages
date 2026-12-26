"""Regression tests for one inner SDK dependency graph."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import build_sdk


class AggregateBuildTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.sdk = Path(self.tmp.name)
        self.makefile = self.sdk / "Makefile"
        self.original = b"""ifneq ($(OPENWRT_BUILD),1)
override OPENWRT_BUILD=1
export OPENWRT_BUILD
%:
\t@$(MAKE) --no-print-directory $@
else
  include rules.mk
  include package/Makefile
endif
"""
        self.makefile.write_bytes(self.original)
        (self.sdk / "rules.mk").touch()
        (self.sdk / "package").mkdir()
        (self.sdk / "package/Makefile").write_text(""".PHONY: shared package/feeds/rustwrt/a/compile package/feeds/rustwrt/b/compile
shared:
\t@echo dependency >> count
package/feeds/rustwrt/a/compile: shared
\t@echo a >> outputs
package/feeds/rustwrt/b/compile: shared
\t@echo b >> outputs
""")

    @unittest.skipUnless(shutil.which("make"), "requires GNU make")
    def test_one_inner_dag(self):
        build_sdk.compile_selected_packages(self.sdk, ["a", "b"], {}, None)
        self.assertEqual((self.sdk / "count").read_text().splitlines(), ["dependency"])
        self.assertCountEqual((self.sdk / "outputs").read_text().splitlines(), ["a", "b"])
        self.assertEqual(self.makefile.read_bytes(), self.original)

    @unittest.skipUnless(shutil.which("make"), "requires GNU make")
    def test_failure_aborts_and_restores(self):
        with (self.sdk / "package/Makefile").open("a") as f:
            f.write("package/feeds/rustwrt/fail/compile:\n\t@false\n")
        with self.assertRaises(subprocess.CalledProcessError):
            build_sdk.compile_selected_packages(self.sdk, ["a", "fail"], {}, None)
        self.assertEqual(self.makefile.read_bytes(), self.original)

    def test_options_and_exact_goals(self):
        def live(command, cwd):
            self.assertEqual(cwd, self.sdk)
            self.assertEqual(command[:4], ["make", build_sdk.AGGREGATE_TARGET, "-j4", "V=sc"])
            self.assertIn("SPONSORBLOCKTV_NATIVE_ABI=demo", command)
            self.assertIn(f"SPONSORBLOCKTV_PREBUILT_DIR={self.sdk / 'prebuilt'}", command)
            self.assertIn(f"DL_DIR={self.sdk / 'downloads'}", command)
            self.assertNotIn("NO_DEPS=1", command)
            line = next(line for line in self.makefile.read_text().splitlines() if line.startswith(build_sdk.AGGREGATE_TARGET + ":"))
            self.assertEqual(line.split(), [build_sdk.AGGREGATE_TARGET + ":", "package/feeds/rustwrt/warp/compile", "package/feeds/rustwrt/luci-app-sponsorblocktv/compile"])
        with mock.patch.dict(os.environ, {"RUSTWRT_SOURCE_CACHE_DIR": str(self.sdk / "downloads")}), mock.patch.object(build_sdk, "live", side_effect=live) as make:
            build_sdk.compile_selected_packages(self.sdk, ["warp", "luci-app-sponsorblocktv"], {"sdk_id": "demo"}, self.sdk / "prebuilt")
        self.assertEqual(make.call_count, 1)
        self.assertEqual(self.makefile.read_bytes(), self.original)

    def test_empty_and_unsafe_targets(self):
        with mock.patch.object(build_sdk, "live") as make:
            build_sdk.compile_selected_packages(self.sdk, [], {}, None)
            for names in (["a", "a"], ["bad\nrule"], ["../escape"]):
                with self.assertRaises(ValueError):
                    build_sdk.compile_selected_packages(self.sdk, names, {}, None)
        make.assert_not_called()
        self.assertEqual(self.makefile.read_bytes(), self.original)

    def test_exact_version_metadata(self):
        (self.sdk / "tmp").mkdir()
        metadata = self.sdk / "tmp/.packageinfo"
        metadata.write_text("Source-Makefile: test\nPackage: a\nVersion: 0.2.2-r2\nPackage: b\nVersion: 3-r1\n")
        self.assertEqual(build_sdk.selected_versions(self.sdk, ["a", "b"]), {"a": "0.2.2-r2", "b": "3-r1"})
        with self.assertRaises(RuntimeError):
            build_sdk.selected_versions(self.sdk, ["absent"])
        with metadata.open("a") as f:
            f.write("Package: a\nVersion: 9-r1\n")
        with self.assertRaises(RuntimeError):
            build_sdk.selected_versions(self.sdk, ["a"])

    def test_collect_fresh_unique_and_exact(self):
        directory = self.sdk / "bin/packages"
        directory.mkdir(parents=True)
        stale = directory / "a-0.2.2-r2.apk"
        stale.write_bytes(b"old")
        before = {stale: build_sdk.package_stamp(stale)}
        fresh = directory / "a-0.2.2-r2-fresh.apk"
        fresh.write_bytes(b"new")
        collision = directory / "a-other-9.apk"
        collision.write_bytes(b"other")
        def inspect(path, _):
            return {"fields": {"Package": "a-other" if path == collision else "a",
                               "Version": "0.2.2-r2", "Architecture": "noarch"}}
        with mock.patch.object(build_sdk, "inspect_apk", side_effect=inspect):
            path, _ = build_sdk.collect_package(self.sdk, "a", "apk", "all", "0.2.2-r2", before, None)
            self.assertEqual(path, fresh)
            with self.assertRaises(RuntimeError):
                build_sdk.collect_package(self.sdk, "a", "apk", "all", "0.2.2-r1", before, None)
            with self.assertRaises(RuntimeError):
                build_sdk.collect_package(self.sdk, "a", "apk", "x86_64", "0.2.2-r2", before, None)
            with self.assertRaises(RuntimeError):
                build_sdk.collect_package(self.sdk, "a", "apk", "all", "0.2.2-r2", {}, None)
            fresh.unlink()
            with self.assertRaises(RuntimeError):
                build_sdk.collect_package(self.sdk, "a", "apk", "all", "0.2.2-r2", before, None)

    def test_unexpected_layout_never_executes(self):
        for content in (b"all:\n", self.original + b"  include package/Makefile\n"):
            self.makefile.write_bytes(content)
            with mock.patch.object(build_sdk, "live") as make, self.assertRaises(RuntimeError):
                build_sdk.compile_selected_packages(self.sdk, ["a"], {}, None)
            make.assert_not_called()
            self.assertEqual(self.makefile.read_bytes(), content)


if __name__ == "__main__":
    unittest.main()
