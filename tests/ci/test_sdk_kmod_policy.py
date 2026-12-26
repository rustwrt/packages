"""Production Kmod policy and cache/publisher proof contract."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ci"))
from sdk_kmod_policy import (BASELINE, GUARDED, OCTEON_SHA, GUARD_RESERVE_MINUTES,
                             annotate_policy, qualified, validate_result_policy, SIGNATURE_FIELDS, QUALIFIED_SDK)
from build_cache import identity


def entry(**overrides):
    return {**QUALIFIED_SDK, "format": "apk", "sdk_mode": "standard",
            "track": "apk-25", "manager": "apk", "vendor": "openwrt",
            "packages": [{"name": "warp", "state_key": "k", "fingerprint": "x",
                          "published_architecture": "all"}], **overrides}


class PolicyTests(unittest.TestCase):
    def test_exact_qualification_and_budget(self):
        approved = entry()
        unknown = entry(sdk_sha256="b"*64)
        wrong_mode = entry(format="ipk", sdk_mode="standard")
        wrong_root = entry(packages=[{"name": "future-package"}])
        self.assertTrue(qualified(approved))
        self.assertFalse(any(qualified(e) for e in (unknown, wrong_mode, wrong_root)))
        for field in ("sdk_url", "sdk_id", "target", "subtarget", "manager", "track",
                      "vendor", "abi_family", "series"):
            self.assertFalse(qualified(entry(**{field: "wrong"})), field)
        shards = [{"estimated_minutes": 280, "entries": [approved, unknown]},
                  {"estimated_minutes": 294, "entries": [entry()]}]
        annotate_policy(shards, 300)
        self.assertEqual(approved["kmod_policy"], GUARDED)
        self.assertEqual(unknown["kmod_policy"], BASELINE)
        self.assertEqual(shards[0]["estimated_minutes"], 280+GUARD_RESERVE_MINUTES)
        self.assertEqual(shards[1]["entries"][0]["kmod_policy"], BASELINE)
        self.assertEqual(shards[1]["estimated_minutes"], 294)

    def test_preflight_budget_prevents_second_workspace_overrun(self):
        shard = {"estimated_minutes": 290, "entries": [entry(), entry()]}
        annotate_policy([shard], 300)
        self.assertEqual([e["kmod_policy"] for e in shard["entries"]], [GUARDED, BASELINE])
        self.assertLessEqual(shard["estimated_minutes"], 300)

    def test_cache_identity_distinguishes_policy(self):
        self.assertNotEqual(identity(entry(kmod_policy=BASELINE)), identity(entry(kmod_policy=GUARDED)))
        self.assertNotEqual(identity(entry()), identity(entry(kmod_policy=BASELINE)))

    def test_result_proof_match_and_fallback_are_explicit(self):
        plan = entry(kmod_policy=GUARDED)
        proof = {"baseline_kmods": 1081, "candidate_kmods": 80, "roots": ["warp"],
                 "result": "configuration-proof-only", "frozen_kernel_files": 1139, "extra_make_roots": [],
                 "selected_non_kmods": 278, "active_runtime_packages": 193,
                 "hidden_sdk_defaults_without_metadata": 165, "dag_nodes": 48, "dag_edges": 138,
                 **{field: "a"*64 for field in ("kernel_identity_sha256", "runtime_sha256",
                                                "dag_sha256", "candidate_kmod_sha256")}}
        info = {"policy": GUARDED, "status": "optimized", "proof": proof,
                "baseline_signature": {field: "b"*64 for field in SIGNATURE_FIELDS}}
        result = {"entry": plan, "kmod_optimization": info, "built": [{"build_optimization": info}]}
        self.assertTrue(validate_result_policy(plan, result))
        result["built"][0] = {}
        self.assertFalse(validate_result_policy(plan, result))
        result["built"][0] = {"build_optimization": info}
        proof["roots"] = ["not-warp"]
        self.assertFalse(validate_result_policy(plan, result))
        fallback = {"policy": GUARDED, "status": "fallback", "reason": "proof unavailable", "rollback_status": "restored"}
        result["kmod_optimization"] = fallback
        result["built"][0] = {"build_optimization": fallback}
        self.assertTrue(validate_result_policy(plan, result))
        self.assertFalse(validate_result_policy(entry(), result))
        self.assertFalse(validate_result_policy(entry(kmod_policy=BASELINE), result))
        for malformed in ({**fallback, "reason": 1}, {**fallback, "proof": proof},
                          {**fallback, "rollback_status": []}, {**info, "proof": []},
                          {"policy": GUARDED, "status": "no-kernel", "dag_sha256": "a"*64, "proof": proof}):
            result["kmod_optimization"] = malformed
            result["built"][0] = {"build_optimization": malformed}
            self.assertFalse(validate_result_policy(plan, result))
        baseline_plan = entry(kmod_policy=BASELINE)
        baseline = {"policy": BASELINE, "status": "baseline", "proof": proof}
        self.assertFalse(validate_result_policy(baseline_plan, {"entry": baseline_plan, "kmod_optimization": baseline}))

    def test_legacy_plan_rejects_experimental_results(self):
        plan = entry()
        self.assertTrue(validate_result_policy(plan, {"entry": plan}))
        self.assertFalse(validate_result_policy(plan, {"entry": plan, "kmod_optimization": {"status": "optimized"}}))
        self.assertFalse(validate_result_policy(plan, {"entry": plan, "built": [{"build_optimization": {"status": "optimized"}}]}))

class TransitionTests(unittest.TestCase):
    def test_policy_bundle_is_atomic(self):
        import subprocess
        from unittest import mock
        import detect_changes
        paths = list(detect_changes.POLICY_ONLY_TRANSITION)
        pairs = detect_changes.POLICY_ONLY_TRANSITION
        def complete(args, **kwargs):
            ref, path = args[-1].split(":", 1)
            value = pairs[path][0 if ref == "old" else 1]
            return subprocess.CompletedProcess(args, 0 if value else 1,
                                               value + "\n" if value else "")
        with mock.patch.object(detect_changes.subprocess, "run", side_effect=complete):
            scoped = detect_changes.scoped_changes(Path("."), "old", "new", paths)
            self.assertEqual(scoped, {path: frozenset() for path in paths})
            self.assertFalse(detect_changes.resolve(paths, [], scoped=scoped)["global_change"])
            partial = [p for p in paths if p != "ci/sdk_kmod_policy.py"]
            self.assertTrue(detect_changes.resolve(partial, [], scoped=detect_changes.scoped_changes(Path("."), "old", "new", partial))["global_change"])
        def mismatch(args, **kwargs):
            result = complete(args, **kwargs)
            if args[-1] == "new:ci/build_sdk.py":
                return subprocess.CompletedProcess(args, 0, "different")
            return result
        with mock.patch.object(detect_changes.subprocess, "run", side_effect=mismatch):
            self.assertTrue(detect_changes.resolve(paths, [], scoped=detect_changes.scoped_changes(Path("."), "old", "new", paths))["global_change"])

    def test_unknown_sdk_config_only_disables_cache(self):
        import build_sdk
        from unittest import mock
        with mock.patch.object(build_sdk, "prebuilt_cache_identity", side_effect=ValueError("unsupported config")):
            self.assertIsNone(build_sdk.prebuilt_cache_identity_or_none({}, Path("."), Path("."), "arch", "target", "target-name"))

    def test_prebuilt_identity_binds_target_and_recipe(self):
        import build_sdk
        import tempfile
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "ci").mkdir()
            (root / "ci/build_sdk.py").write_text("recipe-v1")
            sdk = root / "sdk"
            (sdk / "tmp").mkdir(parents=True)
            (sdk / ".config").write_text("CONFIG_USE_APK=y\nCONFIG_FEATURE=y\n")
            (sdk / "tmp/.packageinfo").write_text("metadata")
            (sdk / "tmp/.packagedeps").write_text("dependencies")
            def key(arg="builtin", target="target-name"):
                return build_sdk.prebuilt_cache_identity(entry(), root, sdk, "arch", arg, target)[1]
            original = key()
            self.assertNotEqual(original, key("other"))
            self.assertNotEqual(original, key(target="other"))
            (sdk / ".config").write_text("# CONFIG_USE_APK is not set\nCONFIG_FEATURE=y\n")
            self.assertEqual(original, key())
            (sdk / ".config").write_text("# CONFIG_USE_APK is not set\nCONFIG_FEATURE=n\n")
            self.assertNotEqual(original, key())
            (sdk / ".config").write_text("CONFIG_USE_APK=y\nCONFIG_FEATURE=y\n")
            (root / "ci/build_sdk.py").write_text("recipe-v2")
            self.assertNotEqual(original, key())

    def test_prebuilt_requires_exact_binary_manifest(self):
        import tempfile
        import build_sdk
        from common import save_json, sha256_file
        with tempfile.TemporaryDirectory() as temp:
            cache = Path(temp)
            binary = cache / "engine"
            binary.write_bytes(b"actual")
            self.assertFalse(build_sdk.verified_prebuilt(cache, "key", ("engine",)))
            save_json(cache / "manifest.json", {"key": "key", "files": {
                "engine": {"size": binary.stat().st_size, "sha256": sha256_file(binary)}}})
            self.assertTrue(build_sdk.verified_prebuilt(cache, "key", ("engine",)))
            self.assertFalse(build_sdk.verified_prebuilt(cache, "other", ("engine",)))
            binary.write_bytes(b"broken")
            self.assertFalse(build_sdk.verified_prebuilt(cache, "key", ("engine",)))


if __name__ == "__main__":
    unittest.main()
