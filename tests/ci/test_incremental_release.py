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


if __name__ == "__main__":
    unittest.main()
