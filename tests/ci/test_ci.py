from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))

import detect_changes  # noqa: E402
import discover_architectures  # noqa: E402
import discover_packages  # noqa: E402
import package_formats  # noqa: E402
import resolve_build_matrix  # noqa: E402


class PackageDiscoveryTests(unittest.TestCase):
    def test_repository_classification(self) -> None:
        packages = {item["name"]: item for item in discover_packages.discover(ROOT)}
        self.assertEqual(packages["warp"]["kind"], "universal")
        self.assertEqual(packages["luci-app-sponsorblocktv"]["kind"], "universal")
        self.assertEqual(packages["sponsorblocktv"]["kind"], "native")
        self.assertIn("sponsorblocktv", packages["luci-app-sponsorblocktv"]["local_dependencies"])

    def test_reverse_dependencies_are_affected(self) -> None:
        packages = discover_packages.discover(ROOT)
        result = detect_changes.resolve(["utils/sponsorblocktv/rust/src/main.rs"], packages)
        self.assertIn("sponsorblocktv", result["packages"])
        self.assertIn("luci-app-sponsorblocktv", result["packages"])
        self.assertIn("luci-i18n-sponsorblocktv-vi", result["packages"])
        self.assertNotIn("warp", result["packages"])


class ArchitectureTests(unittest.TestCase):
    def test_latest_patch_release_is_selected(self) -> None:
        index = '<a href="25.12.5/">25.12.5</a><a href="25.12.6/">25.12.6</a>'
        with mock.patch.object(discover_architectures, "fetch_text", return_value=index):
            self.assertEqual(discover_architectures.latest_release("https://example.test/releases", "25.12"), "25.12.6")

    def test_checksum_parser(self) -> None:
        digest = "a" * 64
        self.assertEqual(discover_architectures.checksum_for(f"{digest} *sdk.tar.zst\n", "sdk.tar.zst"), digest)


class PackageFormatTests(unittest.TestCase):
    def test_apk_metadata_is_normalized(self) -> None:
        fields = package_formats.normalize_apk_metadata({
            "packages": [{
                "name": "warp",
                "version": "0.1.0-r2",
                "arch": "noarch",
                "depends": ["ucode", "curl"],
            }]
        })
        self.assertEqual(fields["Package"], "warp")
        self.assertEqual(fields["Architecture"], "noarch")
        self.assertEqual(fields["Depends"], "ucode, curl")

    def test_apk_payload_paths_are_read_from_adb_metadata(self) -> None:
        files = package_formats.apk_payload_files({
            "paths": [{
                "name": "usr/sbin",
                "files": [{"name": "sponsorblocktv-engine", "hash": "ab"}],
            }]
        })
        self.assertEqual(files, ["usr/sbin/sponsorblocktv-engine"])


class MatrixTests(unittest.TestCase):
    def setUp(self) -> None:
        self.packages = {"schema": 1, "packages": discover_packages.discover(ROOT)}
        self.architectures = {
            "schema": 1,
            "tracks": [{
                "id": "test-25-apk", "vendor": "test", "series": "25.12", "release": "25.12.6",
                "manager": "apk", "format": "apk", "sdks": [{
                    "sdk_id": "x86-generic", "architecture": "x86_64", "target": "x86", "subtarget": "generic",
                    "sdk_url": "https://example.test/sdk.tar.zst", "sdk_sha256": "b" * 64,
                }],
            }],
        }
        self.changes = {"packages": [item["name"] for item in self.packages["packages"]], "files": [], "global_change": True}

    def test_first_plan_builds_and_second_plan_reuses(self) -> None:
        first = resolve_build_matrix.resolve(ROOT, self.packages, self.architectures, None, self.changes, False)
        self.assertTrue(first["matrix"]["include"])
        previous = {"entries": {
            key: {**value, "status": "built", "assets": [key.replace("|", "-") + ".apk"]}
            for key, value in first["expected"].items()
        }}
        second = resolve_build_matrix.resolve(ROOT, self.packages, self.architectures, previous, {"packages": [], "files": []}, False)
        self.assertEqual(second["matrix"]["include"], [])
        self.assertEqual(set(second["reused"]), set(first["expected"]))

    def test_unsupported_state_is_reused(self) -> None:
        first = resolve_build_matrix.resolve(ROOT, self.packages, self.architectures, None, self.changes, False)
        previous = {"entries": {
            key: {**value, "status": "unsupported", "assets": [], "reason": "test"}
            for key, value in first["expected"].items()
        }}
        second = resolve_build_matrix.resolve(ROOT, self.packages, self.architectures, previous, {"packages": [], "files": []}, False)
        self.assertEqual(second["matrix"]["include"], [])


if __name__ == "__main__":
    unittest.main()
