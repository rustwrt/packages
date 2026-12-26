#!/usr/bin/env python3
"""Display labels reflect outputs while leaving build identities untouched."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import discover_packages
import detect_changes
import resolve_build_matrix


def entry(fmt, series, *archs):
    return {"format": fmt, "series": series, "sdk_id": "malta-be64",
            "architecture": "mips64_mips64r2",
            "packages": [{"published_architecture": arch, "state_key": f"{fmt}|{series}|{arch}|{i}"}
                         for i, arch in enumerate(archs)]}


class BuildDisplayLabelTests(unittest.TestCase):
    def test_universal(self):
        for fmt in ("ipk", "apk"):
            self.assertEqual(resolve_build_matrix.build_display_name(
                [entry(fmt, "25.12", "all", "all")]),
                f"Build {fmt.upper()} 25.12 (all)")

    def test_duplicate_labels_use_stable_shard_ids_only(self):
        from copy import deepcopy
        matrix = [
            {"id": "sdk-z", "entries": [entry("ipk", "25.12", "all")]},
            {"id": "sdk-single", "entries": [entry("apk", "25.12", "all")]},
            {"id": "sdk-a", "entries": [entry("ipk", "25.12", "all")]},
        ]
        original = deepcopy(matrix)
        resolve_build_matrix.assign_display_names(matrix)
        self.assertEqual([s["display_name"] for s in matrix],
            ["Build IPK 25.12 (all) · 1 package [2/2]", "Build APK 25.12 (all) · 1 package",
             "Build IPK 25.12 (all) · 1 package [1/2]"])
        self.assertEqual(len({s["display_name"] for s in matrix}), len(matrix))
        for shard in matrix:
            shard.pop("display_name")
        self.assertEqual(matrix, original)
        matrix.reverse()
        resolve_build_matrix.assign_display_names(matrix)
        self.assertEqual(matrix[0]["display_name"], "Build IPK 25.12 (all) · 1 package [1/2]")

    def test_count_unique_selected_outputs_across_formats_and_duplicate_titles(self):
        from copy import deepcopy
        apk = entry("apk", "25.12", *["all"] * 5)
        ipk = entry("ipk", "25.12", *["all"] * 5)
        # A repeated state key never inflates the display count.
        ipk["packages"].append(dict(ipk["packages"][0]))
        matrix = [{"id": "both", "entries": [apk, ipk]},
                  {"id": "z", "entries": [entry("apk", "25.12", "all")]},
                  {"id": "a", "entries": [entry("apk", "25.12", "all", "all", "all")]}]
        baseline = deepcopy(matrix)
        resolve_build_matrix.assign_display_names(matrix)
        self.assertEqual([s["display_name"] for s in matrix], [
            "Build APK 25.12 (all) + IPK 25.12 (all) · 10 packages",
            "Build APK 25.12 (all) · 1 package [2/2]",
            "Build APK 25.12 (all) · 3 packages [1/2]",
        ])
        for shard in matrix:
            shard.pop("display_name")
        self.assertEqual(matrix, baseline)

    def test_native(self):
        self.assertEqual(resolve_build_matrix.build_display_name(
            [entry("ipk", "25.12", "aarch64_generic")]),
            "Build IPK 25.12 (aarch64_generic)")

    def test_mixed_sorted_deduplicated(self):
        self.assertEqual(resolve_build_matrix.build_display_name(
            [entry("apk", "25.12", "x86_64", "all", "aarch64_generic", "all")]),
            "Build APK 25.12 (all+aarch64_generic+x86_64)")

    def test_packed_formats_keep_arch_association(self):
        self.assertEqual(resolve_build_matrix.build_display_name(
            [entry("ipk", "25.12", "x86_64"), entry("apk", "25.12", "all", "x86_64")]),
            "Build APK 25.12 (all+x86_64) + IPK 25.12 (x86_64)")

    def test_packed_same_format_and_different_series(self):
        self.assertEqual(resolve_build_matrix.build_display_name([
            entry("ipk", "25.12", "x86_64"),
            entry("ipk", "25.12", "all"),
            entry("ipk", "26.01", "aarch64_generic")]),
            "Build IPK 25.12 (all+x86_64) + IPK 26.01 (aarch64_generic)")

    def test_label_only_changes_do_not_trigger_package_builds(self):
        actual = discover_packages.discover(ROOT)
        changed = detect_changes.resolve([
            "ci/resolve_build_matrix.py", ".github/workflows/build-packages.yml",
            "tests/ci/test_build_labels.py"], actual)
        self.assertFalse(changed["global_change"])
        self.assertEqual(changed["packages"], [])

    def test_resolve_shards_have_display_only_field(self):
        packages = discover_packages.discover(ROOT)
        universal = next(p for p in packages if p["name"] == "warp")
        track = {"id": "apk-25", "vendor": "test", "series": "25.12", "release": "25.12.6",
                 "manager": "apk", "format": "apk", "sdks": [{"sdk_id": "malta-be64",
                 "architecture": "mips64_mips64r2", "sdk_url": "https://example.test/sdk.tar.zst",
                 "sdk_sha256": "1" * 64}]}
        result = resolve_build_matrix.resolve(ROOT, {"packages": [universal]},
            {"tracks": [track]}, None, {"packages": ["warp"]}, False,
            sdk_sizes={("1" * 64, "https://example.test/sdk.tar.zst"): 100})
        self.assertEqual(len(result["matrix"]["include"]), 1)
        shard = result["matrix"]["include"][0]
        self.assertEqual(shard["display_name"], "Build APK 25.12 (all) · 1 package")
        self.assertEqual(shard["entries"][0]["architecture"], "mips64_mips64r2")
        self.assertEqual(shard["entries"][0]["packages"][0]["published_architecture"], "all")


if __name__ == "__main__":
    unittest.main()
