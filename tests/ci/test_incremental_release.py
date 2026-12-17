from __future__ import annotations

import sys
import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))

import incremental_release as publication
import site_release


class IncrementalSelectionTests(unittest.TestCase):
    def setUp(self):
        self.expected = {}
        self.records = []
        for name, depends in (
            ("sponsorblocktv", ""),
            ("luci-app-sponsorblocktv", "sponsorblocktv"),
        ):
            key = "apk-25|25.12.6|apk|x86_64|sdk|" + name
            self.expected[key] = {
                "package": name,
                "track": "apk-25",
                "firmware": "25.12.6",
                "manager": "apk",
                "architecture": "x86_64",
                "fingerprint": "fingerprint-" + name,
            }
            self.records.append({
                "state_key": key,
                "name": name,
                "format": "apk",
                "fingerprint": self.expected[key]["fingerprint"],
                "asset": name + ".apk",
                "size": 500,
                "sha256": name + "-digest",
                "control": {
                    "Package": name,
                    "Architecture": "x86_64",
                    "Depends": depends,
                },
            })

    def test_dependencies_wait_for_completed_core(self):
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            only_luci = {"records": [self.records[1]]}
            self.assertEqual(
                publication.ready_records(
                    {"expected": self.expected}, only_luci, Path("."), {"entries": {}}
                ),
                [],
            )
            together = {"records": self.records}
            self.assertEqual(
                len(publication.ready_records(
                    {"expected": self.expected}, together, Path("."), {"entries": {}}
                )),
                2,
            )

    def test_already_published_core_unblocks_luci(self):
        key = self.records[0]["state_key"]
        state = {
            "entries": {
                key: {
                    **self.expected[key],
                    "status": "built",
                    "assets": ["sponsorblocktv.apk"],
                }
            }
        }
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            selected = publication.ready_records(
                {"expected": self.expected},
                {"records": [self.records[1]]},
                Path("."),
                state,
            )
        self.assertEqual(
            [record["name"] for record in selected],
            ["luci-app-sponsorblocktv"],
        )

    def test_foreign_sdk_result_is_rejected(self):
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            bogus = {**self.records[0], "fingerprint": "other"}
            with self.assertRaisesRegex(ValueError, "fingerprint"):
                publication.ready_records(
                    {"expected": self.expected},
                    {"records": [bogus]},
                    Path("."),
                    {"entries": {}},
                )

    def test_ipk_universal_ui_and_i18n_publish_with_complete_core(self):
        # Regression: luci-app/i18n are universal (all/noarch) and must be
        # released on the ipk track too once every native core architecture
        # on that track is ready; an incomplete core set holds them back
        # instead of publishing a dependency-incomplete ipk set.
        expected = {}
        records = []
        for arch in ("arm", "x86"):
            key = "ipk-25|" + arch + "|sponsorblocktv"
            expected[key] = {"package": "sponsorblocktv", "track": "ipk-25",
                             "architecture": arch, "fingerprint": key}
            records.append({"state_key": key, "fingerprint": key,
                            "name": "sponsorblocktv", "format": "ipk",
                            "control": {"Package": "sponsorblocktv"},
                            "asset": key + ".ipk", "sha256": key})
        for name, depends in (("luci-app-sponsorblocktv", "sponsorblocktv"),
                              ("luci-i18n-sponsorblocktv-vi", "luci-app-sponsorblocktv")):
            key = "ipk-25|all|" + name
            expected[key] = {"package": name, "track": "ipk-25",
                             "architecture": "all", "fingerprint": key}
            records.append({"state_key": key, "fingerprint": key, "name": name,
                            "format": "ipk",
                            "control": {"Package": name, "Depends": depends},
                            "asset": name + ".ipk", "sha256": key})
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            incomplete = publication.ready_records(
                {"expected": expected},
                {"records": [records[0], records[2], records[3]]},
                Path("."), {"entries": {}})
            self.assertEqual([row["name"] for row in incomplete], ["sponsorblocktv"])
            complete = publication.ready_records(
                {"expected": expected}, {"records": records},
                Path("."), {"entries": {}})
            self.assertEqual(
                sorted(row["name"] for row in complete),
                ["luci-app-sponsorblocktv", "luci-i18n-sponsorblocktv-vi",
                 "sponsorblocktv", "sponsorblocktv"])


class LiveAssetImmutabilityTests(unittest.TestCase):
    def test_same_name_rebuild_keeps_live_bytes(self):
        name = "luci-app-warp_0.1.0-r2_all_openwrt-25.12.ipk"
        old = b"live-bytes"
        new = b"rebuilt-bytes!"
        old_sha = hashlib.sha256(old).hexdigest()
        key = "ipk-25|25.12.6|opkg|all|universal|luci-app-warp"
        control = {"Package": "luci-app-warp", "Version": "0.1.0-r2",
                   "Architecture": "all", "Depends": ""}
        entry = {"package": "luci-app-warp", "format": "ipk",
                 "firmware": "25.12.6", "architecture": "all",
                 "track": "ipk-25", "manager": "opkg", "status": "built",
                 "assets": [name], "sha256": old_sha, "size": len(old),
                 "control": control, "fingerprint": "old"}
        previous = {"build_id": "old", "packages": [{
            "name": name, "package": "luci-app-warp", "version": "0.1.0-r2",
            "format": "ipk", "arch": "all",
            "firmware": {"version": "25.12.6"},
            "sha256": old_sha, "size": len(old)}],
            "build_state": {"entries": {key: entry}}}
        plan = {"expected": {key: {**entry, "fingerprint": "new"}}}
        record = {"state_key": key, "asset": "orig.ipk",
                  "sha256": hashlib.sha256(new).hexdigest(), "size": len(new),
                  "control": control, "original_filename": "orig.ipk",
                  "abi_key": "all"}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "old").mkdir(); (root / "new").mkdir()
            (root / "old" / name).write_bytes(old)
            (root / "new" / "orig.ipk").write_bytes(new)
            with mock.patch.object(site_release, "ready_records",
                                   return_value=[record]):
                manifest, _ = site_release.produce(
                    previous, root / "old", {}, root / "new", plan,
                    root / "out", "new-build")
            rows = {row["name"]: row for row in manifest["packages"]}
            self.assertEqual(rows[name]["sha256"], old_sha)
            self.assertEqual((root / "out" / name).read_bytes(), old)

class UniversalDuplicateTests(unittest.TestCase):
    def _case(self, records):
        key = "ipk-25|all|luci-app-x"
        expected = {key: {"package": "luci-app-x", "track": "ipk-25",
                          "architecture": "all", "fingerprint": "planned"}}
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            return publication.ready_records({"expected": expected}, {"records": records}, Path("."), {"entries": {}})

    def test_duplicate_alone_waits_instead_of_failing(self):
        dup = {"state_key": "ipk-25|all|luci-app-x", "fingerprint": "other-shard",
               "name": "luci-app-x", "format": "ipk", "control": {"Package": "luci-app-x"},
               "asset": "x.ipk", "sha256": "a" * 64}
        self.assertEqual(self._case([dup]), [])

    def test_duplicate_same_fingerprint_different_sha_is_deterministic(self):
        base = {"state_key": "ipk-25|all|luci-app-x", "fingerprint": "planned",
                "name": "luci-app-x", "format": "ipk", "control": {"Package": "luci-app-x"},
                "asset": "x.ipk"}
        got = self._case([{**base, "sha256": "b" * 64}, {**base, "sha256": "a" * 64}])
        self.assertEqual([r["sha256"] for r in got], ["a" * 64])


class PublisherWorkflowTests(unittest.TestCase):
    def test_publisher_not_pinned_to_source_revision(self):
        text = (ROOT / ".github/workflows/incremental-publish.yml").read_text()
        self.assertNotIn("ref: ${{ inputs.source_sha }}", text)
        self.assertIn("merge-base --is-ancestor", text)
        build = (ROOT / ".github/workflows/build-packages.yml").read_text()
        self.assertIn("publish-final:", build)
        self.assertIn("max-parallel: 19", build)


if __name__ == "__main__":
    unittest.main()
