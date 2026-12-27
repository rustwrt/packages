"""Smallest eligible SDK selection is explicit; native paths remain independent."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import resolve_build_matrix as planner
import discover_packages
import detect_changes


def sdk(arch, digit):
    return {"architecture": arch, "sdk_id": arch, "sdk_url": f"https://example.test/{arch}",
            "sdk_sha256": digit * 64}


def track(fmt, sdks, vendor="test"):
    return {"id": fmt + "-25", "release": "25.12.6", "manager": "apk" if fmt == "apk" else "opkg",
            "format": fmt, "series": "25.12", "vendor": vendor, "abi_family": "25.x",
            "sdk_mode": "standard" if fmt == "apk" else "kwrt-opkg", "sdks": sdks}


class UniversalSdkTests(unittest.TestCase):
    def test_lightest_across_track_groups_and_formats(self):
        heavy, light = sdk("aarch64_generic", "1"), sdk("mips64_octeonplus", "2")
        groups = [track("apk", [light]), track("ipk", [heavy, light]),
                  track("apk", [heavy], "custom")]
        sizes = {planner.sdk_identity(heavy): 220, planner.sdk_identity(light): 170}
        choices = planner.select_universal_sdks(groups, sizes)
        self.assertEqual({owner for owner, _ in choices.values()}, {0, 1})
        self.assertTrue(all(s == light for _, s in choices.values()))

    def test_ties_deterministic_and_order_independent(self):
        a, b = sdk("aarch64_generic", "1"), sdk("mips64_octeonplus", "2")
        sizes = {planner.sdk_identity(a): 100, planner.sdk_identity(b): 100}
        for choices in ([a, b], [b, a]):
            self.assertEqual(next(iter(planner.select_universal_sdks(
                [track("apk", choices)], sizes).values()))[1], a)

    def test_missing_size_fails_instead_of_lexical_fallback(self):
        a = sdk("mips64_octeonplus", "1")
        with self.assertRaisesRegex(ValueError, "missing positive SDK size"):
            planner.select_universal_sdks([track("apk", [a])], {})

    def test_incompatible_same_family_contract_fails(self):
        a = sdk("mips64_octeonplus", "1")
        good = track("ipk", [a])
        bad = {**good, "sdk_mode": "standard"}
        with self.assertRaisesRegex(ValueError, "inconsistent SDK modes"):
            planner.select_universal_sdks([good, bad], {planner.sdk_identity(a): 1})

    def test_cache_key_requires_exact_url_and_sha(self):
        import json
        cached = sdk("x86_64", "1")
        changed = {**cached, "sdk_url": "https://example.test/moved"}
        changed_sha = {**cached, "sdk_sha256": "2" * 64}
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary); (root / "ci").mkdir()
            (root / "ci/sdk_archive_sizes.json").write_text(json.dumps({
                "schema": 1, "records": [{**cached, "size_bytes": 99}]}))
            with patch.object(planner, "sdk_archive_size", side_effect=lambda s: 101) as fetch:
                actual = planner.collect_sdk_sizes(root, {"tracks": [track("apk", [cached, changed, changed_sha])]})
                self.assertEqual(actual[planner.sdk_identity(cached)], 99)
                self.assertEqual(actual[planner.sdk_identity(changed)], 101)
                self.assertEqual(actual[planner.sdk_identity(changed_sha)], 101)
                self.assertEqual(fetch.call_count, 2)

    def test_pinned_metadata_no_online_lookup(self):
        import json
        records = json.loads((ROOT / "ci/sdk_archive_sizes.json").read_text())["records"]
        with patch.object(planner, "sdk_archive_size", side_effect=AssertionError("unexpected HEAD")):
            actual = planner.collect_sdk_sizes(ROOT, {"tracks": [track("apk", records)]})
        self.assertEqual(len(actual), len(records))

    def test_head_uses_headers_only_and_never_silent_unknown(self):
        from unittest.mock import MagicMock
        a = {**sdk("x86_64", "1"), "sdk_url": "https://downloads.openwrt.org/sdk.tar.zst"}
        reply = MagicMock(); reply.status = 200; reply.geturl.return_value = a["sdk_url"]
        reply.headers = {"Content-Length": "123"}
        context = MagicMock(); context.__enter__.return_value = reply
        with patch.object(planner, "urlopen", return_value=context) as request:
            self.assertEqual(planner.sdk_archive_size(a), 123)
            self.assertEqual(request.call_args.args[0].method, "HEAD")
            reply.read.assert_not_called()
        reply.headers = {}
        with patch.object(planner, "urlopen", return_value=context) as request:
            with self.assertRaisesRegex(RuntimeError, "could not determine compressed SDK size"):
                planner.sdk_archive_size(a)
            self.assertEqual(request.call_count, 2)

    def test_native_entries_coalesce_only_matching_output_sdk(self):
        packages = [{**p, "kind":"native"} if p["name"]=="sponsorblocktv" else p for p in discover_packages.discover(ROOT)]
        a, b = sdk("aarch64_generic", "1"), sdk("mips64_octeonplus", "2")
        architecture_data = {"tracks": [track("apk", [a, b]), track("ipk", [a, b])]}
        result = planner.resolve(ROOT, {"packages": packages}, architecture_data, None,
            {"packages": [p["name"] for p in packages]}, True,
            sdk_sizes={planner.sdk_identity(a): 220, planner.sdk_identity(b): 170})
        # The two mixed representative groups are split by dependency closure.
        self.assertEqual(len(result["matrix"]["include"]), 5)
        outputs = {}
        seen = set()
        for shard in result["matrix"]["include"]:
            for entry in shard["entries"]:
                self.assertEqual(entry["sdk_mode"], "kwrt-opkg" if entry["format"] == "ipk" else "standard")
                output = outputs.setdefault((entry["format"], entry["architecture"]), set())
                for p in entry["packages"]:
                    self.assertNotIn(p["state_key"], seen)
                    seen.add(p["state_key"]); output.add(p["published_architecture"])
        for (_, sdk_arch), archs in outputs.items():
            self.assertEqual(archs, {sdk_arch} if sdk_arch == a["architecture"] else {"all", sdk_arch})

    def test_size_policy_only_is_not_global_change(self):
        files = ["ci/resolve_build_matrix.py", "ci/sdk_archive_sizes.json",
                 "tests/ci/test_ci.py", "tests/ci/test_sdk_selection.py"]
        changed = detect_changes.resolve(files, discover_packages.discover(ROOT))
        self.assertFalse(changed["global_change"])
        self.assertEqual(changed["packages"], [])


if __name__ == "__main__":
    unittest.main()
