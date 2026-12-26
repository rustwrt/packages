"""5-hour CI budget splits only independent package closures."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import build_budget
import resolve_build_matrix
import detect_changes
import discover_packages


def recipe(name, kind="universal", deps=()):
    return {"name": name, "kind": kind, "local_dependencies": list(deps)}


def entry(packages, ident="ipk-test"):
    return {"id": ident, "track": "ipk-25", "format": "ipk", "sdk_id": "x86-64",
            "architecture": "x86_64", "sdk_url": "https://example.test/sdk",
            "sdk_sha256": "1"*64, "packages": [
                {"name": p["name"], "state_key": "state:"+p["name"],
                 "published_architecture": "all" if p["kind"] == "universal" else "x86_64",
                 "fingerprint": p["name"]} for p in packages]}


class CiBudgetTests(unittest.TestCase):
    def test_below_budget_identity_unchanged(self):
        recipes = [recipe("warp"), recipe("luci-app-warp", deps=["warp"])]
        original = entry(recipes)
        entries, costs = build_budget.split_entries([original], {p["name"]: p for p in recipes})
        self.assertEqual(entries, [original])
        self.assertEqual(costs[original["id"]], 90)
        self.assertLessEqual(costs[original["id"]], 300)

    def test_split_mixed_native_and_all_preserves_selected_identity(self):
        recipes = [recipe("sponsorblocktv", "native"),
            recipe("luci-app-sponsorblocktv", deps=["sponsorblocktv"]),
            recipe("luci-i18n-sponsorblocktv-vi", deps=["luci-app-sponsorblocktv"]),
            recipe("warp"), recipe("luci-app-warp", deps=["warp"]),
            recipe("luci-i18n-warp-vi", deps=["luci-app-warp"])]
        by_name = {p["name"]: p for p in recipes}
        original = entry(recipes)
        parts, costs = build_budget.split_entries([original], by_name)
        self.assertEqual(len(parts), 2)
        self.assertEqual(sorted(costs.values()), [105, 290])
        self.assertEqual(sorted([p for part in parts for p in part["packages"]], key=lambda p:p["name"]),
                         sorted(original["packages"], key=lambda p:p["name"]))
        self.assertTrue(all(part["sdk_id"] == original["sdk_id"] for part in parts))
        self.assertEqual(len(set(p["id"] for p in parts)), 2)
        self.assertEqual(build_budget.split_entries([entry(list(reversed(recipes)))], by_name), (parts,costs))
        self.assertEqual(sorted(sorted(p["name"] for p in part["packages"]) for part in parts),
            [["luci-app-sponsorblocktv","luci-i18n-sponsorblocktv-vi","sponsorblocktv"],
             ["luci-app-warp","luci-i18n-warp-vi","warp"]])

    def test_unselected_prerequisite_and_transitive_overlap_stay_atomic(self):
        base = recipe("base", "native")
        a, b = recipe("a", deps=["base"]), recipe("b", deps=["base"])
        extra = recipe("other", "native")
        by_name = {p["name"]:p for p in [base,a,b,extra]}
        with self.assertRaisesRegex(RuntimeError, "indivisible dependency component"):
            build_budget.split_entries([entry([a,b,extra])], by_name)
        # A single dependent fits, but includes the unselected native prerequisite estimate.
        parts, costs = build_budget.split_entries([entry([a,extra])], by_name)
        self.assertEqual(sorted(costs.values()),[260,285])
        self.assertEqual({p["name"] for part in parts for p in part["packages"]},{"a","other"})

    def test_large_many_independent_packages_split_deterministically(self):
        recipes = [recipe(f"p{i}") for i in range(25)]
        parts,costs = build_budget.split_entries([entry(recipes)],{p["name"]:p for p in recipes})
        self.assertEqual(len(parts),3)
        self.assertEqual(sum(len(p["packages"]) for p in parts),25)
        self.assertTrue(all(v<=300 for v in costs.values()))

    def test_matching_sdk_pack_limit_obeys_budget(self):
        entries=[]
        for i in range(129):
            for fmt in ("apk","ipk"):
                e=entry([recipe("warp")],f"{fmt}-{i}")
                e["format"]=fmt;e["sdk_sha256"]=f"{i+1:064x}";e["sdk_url"]=f"https://example.test/{i}"
                entries.append(e)
        safe={e["id"]:100 for e in entries}
        matrix=resolve_build_matrix.shard_entries(entries,estimates=safe)
        self.assertEqual(len(matrix),129)
        self.assertTrue(all(j["estimated_minutes"]==200 for j in matrix))
        heavy={e["id"]:200 for e in entries}
        matrix=resolve_build_matrix.shard_entries(entries,estimates=heavy)
        self.assertEqual(len(matrix),258)
        self.assertTrue(all(j["estimated_minutes"]==200 for j in matrix))
        self.assertEqual({e["id"] for j in matrix for e in j["entries"]},{e["id"] for e in entries})
        # resolve() rejects the resulting >256 job matrix before dispatch (never drops entries).

    def test_repair_unsafe_pairs_when_more_than_256(self):
        # Four entries sharing one SDK: legacy adjacent pairs 200+200 and
        # 100+100 are unsafe/suboptimal; cross pairing makes both fit.
        entries = []
        for ident in ("a", "b", "c", "d"):
            entries.append(entry([recipe("warp")], ident))
        costs = {"a":200, "b":200, "c":100, "d":100}
        for i in range(254):
            e=entry([recipe("warp")],f"other-{i}")
            e["sdk_sha256"]=f"{i+2:064x}";e["sdk_url"]=f"https://example.test/other/{i}"
            entries.append(e);costs[e["id"]]=100
        matrix=resolve_build_matrix.shard_entries(entries, estimates=costs)
        self.assertEqual(len(matrix),256)
        pairs=[j for j in matrix if j["entry_count"]==2]
        self.assertEqual(len(pairs),2)
        self.assertTrue(all(j["estimated_minutes"]==300 for j in pairs))

    def test_resolve_explicitly_rejects_infeasible_256_job_limit(self):
        packages = [p for p in discover_packages.discover(ROOT) if p["name"] == "sponsorblocktv"]
        sdks = [{"architecture":f"arch_{i}","sdk_id":f"target_{i}",
                 "sdk_url":f"https://example.test/{i}","sdk_sha256":f"{i+1:064x}"}
                for i in range(129)]
        tracks=[{"id":fmt+"-25","series":"25.12","release":"25.12.6","manager":mgr,
                 "format":fmt,"sdks":sdks,"sdk_mode":"standard" if fmt=="apk" else "kwrt-opkg"}
                for fmt,mgr in (("apk","apk"),("ipk","opkg"))]
        with self.assertRaisesRegex(RuntimeError,"GitHub Actions limit is 256"):
            resolve_build_matrix.resolve(ROOT,{"packages":packages},{"tracks":tracks},
                None,{"packages":["sponsorblocktv"]},True,
                sdk_sizes={(s["sdk_sha256"],s["sdk_url"]):100 for s in sdks})

    def test_policy_is_not_global_fingerprint_input(self):
        files=["ci/build_budget.py","ci/resolve_build_matrix.py",
               ".github/workflows/build-packages.yml","tests/ci/test_build_budget.py"]
        changed=detect_changes.resolve(files,discover_packages.discover(ROOT))
        self.assertFalse(changed["global_change"]);self.assertEqual(changed["packages"],[])

    def test_workflow_hard_cap_and_failed_build_not_uploaded(self):
        w=(ROOT/".github/workflows/build-packages.yml").read_text()
        self.assertIn("    timeout-minutes: 300\n",w)
        self.assertIn("      - id: uploaded\n        if: success()\n",w)
        self.assertIn("if: success() && steps.uploaded.outcome == 'success'",w)


if __name__=="__main__":
    unittest.main()
