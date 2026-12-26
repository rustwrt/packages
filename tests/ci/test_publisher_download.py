"""Publisher selects immutable artifact IDs and handles v8's single flatten rule."""
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import publisher_download as download


def specimen():
    shards, expected = [], {}
    for name in ("a", "b"):
        key = "ipk|" + name
        target = {"state_key": key, "name": name, "fingerprint": "fp-" + name,
                  "published_architecture": "all"}
        entry = {"id": "entry-" + name, "sdk_sha256": "b" * 64, "sdk_id": "sdk",
                 "sdk_url": "https://downloads.openwrt.org/sdk",
                 "format": "ipk", "track": "ipk-25", "architecture": "x86_64",
                 "firmware": "25.12.6", "sdk_mode": "kwrt-opkg",
                 "abi_family": "25.x", "manager": "opkg", "packages": [target]}
        shards.append({"id": name, "entries": [entry]})
        expected[key] = {"fingerprint": target["fingerprint"]}
    return {"matrix": {"include": shards}, "expected": expected, "reused": {}}


def metadata(name, aid):
    return {"name": name, "id": aid, "digest": "sha256:" + "c" * 64, "expired": False,
            "workflow_run": {"id": 123, "head_sha": "a" * 40}}


def write_shard(root, plan, name, unsupported=False):
    shard = download.planned_shards(plan)[name]
    entry = shard["entries"][0]
    directory = root / name
    sdk = directory / ("001-" + entry["id"])
    sdk.mkdir(parents=True)
    records = {"built": [], "unsupported": []}
    target = dict(entry["packages"][0])
    if unsupported:
        records["unsupported"].append(target)
    else:
        asset = target["name"] + ".ipk"
        packages = sdk / "packages"
        packages.mkdir()
        data = b"package payload"
        (packages / asset).write_bytes(data)
        records["built"].append({**target, "asset": asset, "size": len(data),
                                 "sha256": hashlib.sha256(data).hexdigest()})
    result = {"schema": 1, "entry": {k: v for k, v in entry.items() if k != "packages"}, **records}
    (sdk / "result.json").write_text(json.dumps(result))
    summary = {"schema": 1, "id": shard["id"],
               "entries": [{"id": entry["id"], "built": len(records["built"]), "unsupported": len(records["unsupported"])}]}
    (directory / "shard-result.json").write_text(json.dumps(summary))
    return sdk


class PublisherDownloadTests(unittest.TestCase):
    def setUp(self):
        self.plan = specimen()
        self.a = {"package-a": metadata("package-a", 456)}
        self.both = {**self.a, "package-b": metadata("package-b", 789)}
        self.arguments = (self.plan, "rustwrt/packages", "123", "a" * 40)

    def freeze(self, artifacts, trigger=("", "", "")):
        return download.freeze_inventory(*self.arguments, *trigger, inventory=lambda *_: artifacts)

    def test_single_and_multi_destinations(self):
        self.assertEqual(self.freeze(self.a, ("package-a", "456", "c" * 64)), self.a)
        self.assertEqual(download.destination_suffix(self.a), "/package-a")
        self.assertEqual(self.freeze(self.both), self.both)
        self.assertEqual(download.destination_suffix(self.both), "")
        self.assertEqual(self.freeze({}), {})
        self.assertEqual(download.destination_suffix({}), "")

    def test_trigger_absent_changed_or_unplanned_rejected(self):
        for artifacts, trigger in (
            ({}, ("package-a", "456", "c" * 64)),
            (self.a, ("package-a", "999", "c" * 64)),
            (self.a, ("package-a", "456", "d" * 64)),
            (self.a, ("package-a", "", "c" * 64)),
            ({"package-unknown": metadata("package-unknown", 456)}, ("", "", "")),
            ({**self.a, "package-b": metadata("package-b", 456)}, ("", "", "")),
            ({"package-a": {**self.a["package-a"], "workflow_run": {"id": 4, "head_sha": "a" * 40}}}, ("", "", "")),
        ):
            with self.subTest(trigger=trigger), self.assertRaises(ValueError):
                self.freeze(artifacts, trigger)

    def test_exact_single_and_multiple_layout(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            write_shard(root, self.plan, "package-a")
            download.verify_layout(root, self.plan, self.a)
            write_shard(root, self.plan, "package-b", unsupported=True)
            download.verify_layout(root, self.plan, self.both)

    def test_verified_cached_result_with_older_part_id_is_valid(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            sdk = write_shard(root, self.plan, "package-a")
            result = sdk / "result.json"
            data = json.loads(result.read_text())
            data["entry"]["id"] = "entry-a-part-01"  # old budget grouping
            result.write_text(json.dumps(data))
            # Exact SDK URL/metadata and target fingerprints/bytes are still
            # required; current folder and shard summary bind the new ID.
            download.verify_layout(root, self.plan, self.a)

    def test_flattened_missing_or_mixed_download_fails_closed(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            sdk = write_shard(root, self.plan, "package-a")
            # v8 silently flattening one of a multi-ID result cannot be
            # mistaken for completion. One ID downloads into its named path.
            with self.assertRaisesRegex(ValueError, "folders"):
                download.verify_layout(root, self.plan, self.both)
            (root / "package-a/shard-result.json").rename(root / "shard-result.json")
            with self.assertRaisesRegex(ValueError, "folders"):
                download.verify_layout(root, self.plan, self.a)
            (root / "shard-result.json").rename(root / "package-a/shard-result.json")
            (sdk / "nested").mkdir()
            with self.assertRaisesRegex(ValueError, "unexpected"):
                download.verify_layout(root, self.plan, self.a)

    def test_tampering_summary_sdk_targets_and_asset_bytes_rejected(self):
        for defect in ("summary", "meta", "fingerprint", "bytes", "extra", "summary-count", "asset-path"):
            with self.subTest(defect=defect), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                sdk = write_shard(root, self.plan, "package-a")
                result = sdk / "result.json"
                data = json.loads(result.read_text())
                summary = sdk.parent / "shard-result.json"
                summ = json.loads(summary.read_text())
                if defect == "summary":
                    summ["id"] = "b"
                    summary.write_text(json.dumps(summ))
                elif defect == "summary-count":
                    summ["entries"][0]["built"] = 0
                    summary.write_text(json.dumps(summ))
                elif defect == "meta":
                    data["entry"]["sdk_url"] = "https://downloads.openwrt.org/other-sdk"
                    result.write_text(json.dumps(data))
                elif defect == "fingerprint":
                    data["built"][0]["fingerprint"] = "wrong"
                    result.write_text(json.dumps(data))
                elif defect == "asset-path":
                    data["built"][0]["asset"] = "../a.ipk"
                    result.write_text(json.dumps(data))
                elif defect == "bytes":
                    (sdk / "packages/a.ipk").write_bytes(b"tampered")
                else:
                    (sdk / "packages/extra.ipk").write_bytes(b"extra")
                with self.assertRaises(ValueError):
                    download.verify_layout(root, self.plan, self.a)

    @unittest.skipIf(sys.platform == "win32", "symlink privilege may be required")
    def test_symlinked_artifact_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "external"
            source.mkdir()
            write_shard(source, self.plan, "package-a")
            downloaded = root / "builds"
            downloaded.mkdir()
            (downloaded / "package-a").symlink_to(source / "package-a", target_is_directory=True)
            with self.assertRaises(ValueError):
                download.verify_layout(downloaded, self.plan, self.a)

    def test_workflow_pins_id_snapshot_and_canonical_layout_before_assembly(self):
        workflow = (ROOT / ".github/workflows/incremental-publish.yml").read_text()
        self.assertIn("ci/publisher_trigger.py verify", workflow)
        self.assertIn("ci/publisher_download.py inventory", workflow)
        self.assertIn("artifact-ids: ${{ steps.inventory.outputs.artifact_ids }}", workflow)
        self.assertIn("builds${{ steps.inventory.outputs.download_suffix }}", workflow)
        self.assertIn("digest-mismatch: error", workflow)
        self.assertNotIn("pattern: package-*", workflow)
        self.assertLess(workflow.index("ci/publisher_download.py verify"), workflow.index("ci/assemble_abi.py"))
        self.assertIn("Verify publisher descends from source revision", workflow)
        self.assertIn("Verify scoped release completeness and unaffected stable provenance", workflow)


if __name__ == "__main__":
    unittest.main()
