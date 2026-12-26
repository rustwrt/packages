from __future__ import annotations

import io
import json
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ci"))
import kmod_canary as c


class CanaryTests(unittest.TestCase):
    def test_exact_sdk_and_six_packages(self):
        for mode in ("apk", "ipk"):
            entry = c.make_entry(mode)
            self.assertEqual(entry["sdk_sha256"], c.SDK_SHA)
            self.assertEqual(entry["sdk_url"], c.SDK_URL)
            self.assertEqual(entry["format"], mode)
            self.assertEqual(len(entry["packages"]), 6)
            self.assertEqual({r["name"]: r["published_architecture"] for r in entry["packages"]}, c.ROOTS)

    def make_tar(self, files):
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode="w:gz") as tar:
            for name, body, mode, mtime in files:
                info = tarfile.TarInfo(name)
                info.size, info.mode, info.mtime = len(body), mode, mtime
                tar.addfile(info, io.BytesIO(body))
        return stream.getvalue()

    def test_payload_and_script_change_differ_but_tar_time_ignored(self):
        one = self.make_tar([("./postinst", b"one", 0o755, 1)])
        same = self.make_tar([("postinst", b"one", 0o755, 9)])
        contents = self.make_tar([("postinst", b"two", 0o755, 1)])
        modes = self.make_tar([("postinst", b"one", 0o644, 1)])
        self.assertEqual(c.tar_manifest(one), c.tar_manifest(same))
        self.assertNotEqual(c.tar_manifest(one), c.tar_manifest(contents))
        self.assertNotEqual(c.tar_manifest(one), c.tar_manifest(modes))

    def test_archive_duplicate_and_traversal_rejected(self):
        for rows in [
            [("a", b"1", 0o644, 0), ("./a", b"2", 0o644, 0)],
            [("../a", b"1", 0o644, 0)],
            [("/a", b"1", 0o644, 0)],
        ]:
            with self.assertRaises(ValueError):
                c.tar_manifest(self.make_tar(rows))

    def fixture(self, mode, arm):
        opt = {"status": arm, "baseline_signature": {name: "a" for name in c.SNAPSHOTS},
               "kernel_identity_sha256": "k"}
        if arm == "optimized":
            opt["proof"] = {"result": "configuration-proof-only", "candidate_kmods": 80,
                            "baseline_kmods": 1081, "kernel_identity_sha256": "k",
                            "roots": list(c.ROOTS), "extra_make_roots": ["package/feeds/base/openssl/compile"]}
        fields = {"state_key": "s", "fingerprint": "f", "published_architecture": "all",
                  "control": {}, "payload_files": [], "abi_dependencies": [], "sha256": arm}
        return {"optimization": opt, "timing": {"build_seconds": 100 if arm == "baseline" else 50,
                 "sdk_download_seconds": 5, "cpu_count": 4, "runner_platform": "Linux"},
                 "packages": {name: {"semantic": {"code": name}, "semantic_sha256": "s", "record": fields.copy()}
                              for name in c.ROOTS}}

    def comparison(self, modifier=None, fallback=False):
        def fake(folder, mode, arm, apk):
            if fallback and arm == "optimized":
                raise ValueError("fallback status")
            data = self.fixture(mode, arm)
            if modifier and arm == "optimized":
                modifier(data)
            return data
        with tempfile.TemporaryDirectory() as tmp, patch.object(c, "verify_arm", side_effect=fake):
            output = Path(tmp) / "summary.json"
            if modifier or fallback:
                with self.assertRaises(ValueError):
                    c.compare(Path(tmp), output, None)
            else:
                c.compare(Path(tmp), output, None)
            return json.loads(output.read_text())

    def test_compare_native_proof_and_semantics(self):
        self.assertEqual(self.comparison()["result"], "PASS")

    def test_compare_rejects_fallback(self):
        self.assertEqual(self.comparison(fallback=True)["result"], "FAIL")

    def test_compare_rejects_independent_signature_drift(self):
        self.assertEqual(self.comparison(lambda x: x["optimization"]["baseline_signature"].update({".config": "changed"}))["result"], "FAIL")

    def test_compare_rejects_kernel_identity_drift(self):
        self.assertEqual(self.comparison(lambda x: x["optimization"]["proof"].update({"kernel_identity_sha256": "changed"}))["result"], "FAIL")

    def test_compare_rejects_package_semantic_drift(self):
        self.assertEqual(self.comparison(lambda x: x["packages"]["warp"].update({"semantic": {"code": "changed"}}))["result"], "FAIL")
