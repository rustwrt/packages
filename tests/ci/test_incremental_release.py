from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import incremental_release as publication
import retire_incremental


class IncrementalPublicationTests(unittest.TestCase):
    def setUp(self):
        self.expected = {}
        self.records = []
        for name, depends in (("sponsorblocktv", ""), ("luci-app-sponsorblocktv", "sponsorblocktv")):
            key = "apk-25|25.12.6|apk|x86_64|sdk|" + name
            self.expected[key] = {
                "package": name, "track": "apk-25", "firmware": "25.12.6",
                "manager": "apk", "architecture": "x86_64",
                "fingerprint": "fingerprint-" + name,
            }
            self.records.append({
                "state_key": key, "name": name, "format": "apk",
                "fingerprint": self.expected[key]["fingerprint"],
                "asset": name + ".apk", "size": 500,
                "sha256": name + "-digest",
                "control": {"Package": name, "Architecture": "x86_64",
                            "Depends": depends},
            })

    def test_dependencies_wait_for_completed_core(self):
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            plan = {"expected": self.expected}
            only_luci = {"records": [self.records[1]]}
            self.assertEqual(publication.ready_records(plan, only_luci, Path("."), {"entries": {}}), [])
            together = {"records": self.records}
            self.assertEqual(len(publication.ready_records(plan, together, Path("."), {"entries": {}})), 2)

    def test_already_published_core_unblocks_luci(self):
        key = self.records[0]["state_key"]
        state = {"entries": {key: {**self.expected[key], "status": "built",
                                    "assets": ["sponsorblocktv.apk"]}}}
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            selected = publication.ready_records(
                {"expected": self.expected}, {"records": [self.records[1]]},
                Path("."), state)
        self.assertEqual([record["name"] for record in selected], ["luci-app-sponsorblocktv"])

    def test_universal_ui_waits_for_all_native_architectures(self):
        expected = {}
        records = []
        for arch in ("arm", "x86"):
            key = "track|" + arch + "|engine"
            expected[key] = {"package": "engine", "track": "apk-25", "architecture": arch, "fingerprint": key}
            records.append({"state_key": key, "fingerprint": key, "name": "engine",
                            "control": {"Package": "engine"}, "asset": key + ".apk", "sha256": key})
        ui = "track|all|ui"
        expected[ui] = {"package": "ui", "track": "apk-25", "architecture": "all", "fingerprint": ui}
        records.append({"state_key": ui, "fingerprint": ui, "name": "ui",
                        "control": {"Depends": "engine"}, "asset": "ui.apk", "sha256": ui})
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            incomplete = publication.ready_records({"expected": expected},
                            {"records": [records[0], records[2]]}, Path("."), {"entries": {}})
            self.assertEqual([row["name"] for row in incomplete], ["engine"])
            complete = publication.ready_records({"expected": expected},
                            {"records": records}, Path("."), {"entries": {}})
            self.assertEqual(len(complete), 3)

    def test_never_accept_foreign_sdk_result(self):
        with mock.patch.object(publication, "verify_record", side_effect=lambda item, _: item):
            bogus = {**self.records[0], "fingerprint": "other"}
            with self.assertRaisesRegex(ValueError, "fingerprint"):
                publication.ready_records({"expected": self.expected},
                                          {"records": [bogus]}, Path("."), {"entries": {}})

    def test_previous_asset_digest_is_required(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "old.apk").write_bytes(b"old")
            manifest = {"packages": [{"name": "old.apk", "sha256": "0" * 64}]}
            with self.assertRaisesRegex(ValueError, "altered"):
                publication.validate_previous(manifest, {"entries": {}}, root)

    def test_legacy_index_files_are_protected(self):
        manifest = {"packages": [{"name": "old.apk", "sha256": "aaa"}],
                    "apk_indexes": [{"name": "legacy.adb", "packages": ["old.apk"]}]}
        names = publication.protected_assets(manifest, {"entries": {}})
        self.assertIn("old.apk", names)
        self.assertIn("legacy.adb", names)

    def test_retirement_denies_referenced_and_unknown_assets(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "manifest.json").write_text(json.dumps({
                "packages": [{"name": "still-used.ipk"}]}))
            (root / "state.json").write_text(json.dumps({"entries": {}}))
            for rejected in ("still-used.ipk", "../escape.ipk", "important.txt"):
                (root / "retire.json").write_text(json.dumps({"assets": [rejected]}))
                with self.assertRaises(ValueError):
                    retire_incremental.retire(root / "retire.json", root / "manifest.json",
                                             root / "state.json", "rustwrt/packages", False)

    def test_retirement_defaults_to_dry_run(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "manifest.json").write_text(json.dumps({"packages": []}))
            (root / "state.json").write_text(json.dumps({"entries": {}}))
            (root / "retire.json").write_text(json.dumps({"assets": ["old-package.ipk"]}))
            with mock.patch.object(retire_incremental.subprocess, "run") as run:
                names = retire_incremental.retire(root / "retire.json",
                    root / "manifest.json", root / "state.json", "rustwrt/packages", False)
                self.assertEqual(names, ["old-package.ipk"])
                run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
