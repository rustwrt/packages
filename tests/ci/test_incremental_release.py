from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))

import incremental_release as publication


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


if __name__ == "__main__":
    unittest.main()
