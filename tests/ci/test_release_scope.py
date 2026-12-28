"""Scoped release is explicit, source-bound and preserves unrelated provenance."""
import copy
import hashlib
import json
import tempfile
import sys
import unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"ci"))
import detect_changes
import release_scope

PACKAGES={"packages":[
    {"name":"core","path":"net/core","local_dependencies":[]},
    {"name":"ui","path":"luci/ui","local_dependencies":["core"]},
    {"name":"unrelated","path":"net/unrelated","local_dependencies":[]},
]}


def specimen():
    previous={}
    expected={}
    targets=[]
    for name in ("core","ui","unrelated"):
        key=f"ipk-25|{name}"
        record={"package":name,"track":"ipk-25","firmware":"25.12.6","manager":"opkg",
                "format":"ipk","architecture":"all","sdk_sha256":"a"*64,"abi_family":"25.x",
                "fingerprint":"old-"+name}
        previous[key]={**record,"status":"built","assets":[name+".ipk"],"sha256":"old-bytes"}
        expected[key]=dict(record)
        if name!="unrelated":
            expected[key]["fingerprint"]="new-"+name
            targets.append({"state_key":key,"name":name,"fingerprint":"new-"+name,"published_architecture":"all"})
    plan={"changed":detect_changes.resolve_release("core",PACKAGES["packages"]),
          "full_rebuild":False,"expected":expected,"reused":{"ipk-25|unrelated":previous["ipk-25|unrelated"]},
          "matrix":{"include":[{"entries":[{"packages":targets}]}]}}
    return plan,{"build_state":{"entries":previous}}


class ReleaseScopeTests(unittest.TestCase):
    def test_release_scope_expands_reverse_dependents(self):
        result=detect_changes.resolve_release("core, core",PACKAGES["packages"])
        self.assertEqual(result["release_packages"],["core"])
        self.assertEqual(result["packages"],["core","ui"])
        self.assertFalse(result["global_change"])
        self.assertNotIn("explicit_packages",result)

    def test_authorized_release_and_normal_source(self):
        plan,stable=specimen()
        release_scope.verify_release_scope(plan,PACKAGES,"workflow_dispatch","core",stable)
        normal=copy.deepcopy(plan);normal["changed"]={"packages":["core"],"global_change":True}
        release_scope.verify_release_scope(normal,PACKAGES,"push","",stable)

    def test_build_only_source_always_rejected(self):
        plan,stable=specimen()
        plan["changed"]=detect_changes.resolve_explicit("core",PACKAGES["packages"])
        for auth in ("","core"):
            with self.assertRaisesRegex(ValueError,"build-only validation"):
                release_scope.verify_release_scope(plan,PACKAGES,"workflow_dispatch",auth,stable)

    def test_missing_mismatched_unknown_scope_or_source_rejected(self):
        plan,stable=specimen()
        for event,auth in (("workflow_dispatch",""),("push","core"),("workflow_dispatch","ui"),
                           ("workflow_dispatch","unknown"),("workflow_dispatch","core,unrelated")):
            with self.subTest(event=event,auth=auth),self.assertRaises(ValueError):
                release_scope.verify_release_scope(plan,PACKAGES,event,auth,stable)
        normal=copy.deepcopy(plan);normal["changed"]={"packages":["core"],"global_change":False}
        with self.assertRaisesRegex(ValueError,"standard source"):
            release_scope.verify_release_scope(normal,PACKAGES,"workflow_dispatch","core",stable)

    def test_out_of_scope_or_missing_target_rejected(self):
        plan,stable=specimen()
        plan["matrix"]["include"][0]["entries"][0]["packages"].append(
            {"state_key":"ipk-25|unrelated","name":"unrelated","fingerprint":"old-unrelated","published_architecture":"all"})
        with self.assertRaisesRegex(ValueError,"out-of-scope"):
            release_scope.verify_release_scope(plan,PACKAGES,"workflow_dispatch","core",stable)
        plan,stable=specimen();plan["matrix"]["include"][0]["entries"][0]["packages"].pop()
        with self.assertRaisesRegex(ValueError,"does not cover"):
            release_scope.verify_release_scope(plan,PACKAGES,"workflow_dispatch","core",stable)

    def test_unrelated_stable_provenance_cannot_drift(self):
        plan,stable=specimen()
        bad=copy.deepcopy(stable);bad["build_state"]["entries"]["ipk-25|unrelated"]["sha256"]="different"
        with self.assertRaisesRegex(ValueError,"provenance changed"):
            release_scope.verify_release_scope(plan,PACKAGES,"workflow_dispatch","core",bad)
        plan["expected"]["ipk-25|unrelated"]["fingerprint"]="new-unrelated"
        with self.assertRaisesRegex(ValueError,"provenance changed"):
            release_scope.verify_release_scope(plan,PACKAGES,"workflow_dispatch","core",stable)

    def test_complete_scoped_outputs_only_ready_and_partial_waits(self):
        plan,stable=specimen()
        records=[{**p,"format":"ipk"} for p in plan["matrix"]["include"][0]["entries"][0]["packages"]]
        self.assertTrue(release_scope.verify_release_scope(plan,PACKAGES,"workflow_dispatch","core",stable,{"records":records}))
        self.assertFalse(release_scope.verify_release_scope(plan,PACKAGES,"workflow_dispatch","core",stable,{"records":records[:1]}))
        normal=copy.deepcopy(plan);normal["changed"]={"packages":["core"],"global_change":True}
        self.assertTrue(release_scope.verify_release_scope(normal,PACKAGES,"push","",stable,{"records":records[:1]}))

    def test_scope_rejects_extra_duplicate_and_wrong_format_assembled_records(self):
        plan,stable=specimen()
        records=[{**p,"format":"ipk"} for p in plan["matrix"]["include"][0]["entries"][0]["packages"]]
        for bad in (records+[records[0]], records+[{**records[0],"state_key":"ipk-25|unrelated"}],
                    [{**records[0],"format":"apk"},records[1]]):
            with self.assertRaises(ValueError):
                release_scope.verify_release_scope(plan,PACKAGES,"workflow_dispatch","core",stable,{"records":bad})

    def test_post_compose_preserves_unrelated_actual_bytes_and_state(self):
        with tempfile.TemporaryDirectory() as temp:
            base=Path(temp);prior=base/"prior";staged=base/"staged"
            prior.mkdir();staged.mkdir()
            payload=b"old-unrelated"
            row={"name":"unrelated.ipk","package":"unrelated","size":len(payload),
                 "sha256":hashlib.sha256(payload).hexdigest()}
            state={"key":{"package":"unrelated","status":"built","assets":["unrelated.ipk"],
                          "fingerprint":"old","sha256":row["sha256"]}}
            manifest={"packages":[row],"build_state":{"entries":state}}
            for d in (prior,staged):
                (d/"package-feed.json").write_text(json.dumps(manifest))
                (d/"unrelated.ipk").write_bytes(payload)
            a,b=prior/"package-feed.json",staged/"package-feed.json"
            release_scope.verify_unrelated_snapshot(a,b,{"core","ui"})
            for d in (prior,staged):
                (d/"unrelated.ipk").unlink()
                with self.assertRaisesRegex(ValueError,"missing/damaged"):
                    release_scope.verify_unrelated_snapshot(a,b,{"core","ui"})
                (d/"unrelated.ipk").write_bytes(b"damaged")
                with self.assertRaisesRegex(ValueError,"missing/damaged"):
                    release_scope.verify_unrelated_snapshot(a,b,{"core","ui"})
                (d/"unrelated.ipk").write_bytes(payload)
            for changed in (
                {"packages":[],"build_state":{"entries":state}},
                {"packages":[{**row,"name":"renamed.ipk"}],"build_state":{"entries":state}},
                {"packages":[row],"build_state":{"entries":{"key":{**state["key"],"fingerprint":"changed"}}}},
                {"packages":[row,{**row,"name":"extra.ipk"}],"build_state":{"entries":state}},
            ):
                b.write_text(json.dumps(changed))
                with self.assertRaisesRegex(ValueError,"composed release changed"):
                    release_scope.verify_unrelated_snapshot(a,b,{"core","ui"})

    def test_post_compose_selected_requires_every_new_fingerprint_and_digest(self):
        plan,stable=specimen()
        records=[{**p,"format":"ipk","sha256":"new-sha-"+p["name"],"size":5}
                 for p in plan["matrix"]["include"][0]["entries"][0]["packages"]]
        staged=copy.deepcopy(stable)
        for rec in records:
            key=rec["state_key"]
            staged["build_state"]["entries"][key]={**plan["expected"][key],"status":"built",
                "sha256":rec["sha256"],"size":rec["size"],"assets":[rec["name"]+"-new.ipk"]}
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/"package-feed.json"
            path.write_text(json.dumps(staged))
            release_scope.verify_selected_snapshot(plan,path,{"records":records})
            for bad in (
                {"fingerprint":"old-core"},{"sha256":"wrong"},{"status":"unsupported"},
            ):
                damaged=copy.deepcopy(staged)
                damaged["build_state"]["entries"]["ipk-25|core"].update(bad)
                path.write_text(json.dumps(damaged))
                with self.assertRaisesRegex(ValueError,"omitted or changed"):
                    release_scope.verify_selected_snapshot(plan,path,{"records":records})

    def test_global_builder_default_still_all_packages(self):
        ordinary=detect_changes.resolve(["ci/build_sdk.py"],PACKAGES["packages"])
        self.assertTrue(ordinary["global_change"])
        self.assertEqual(ordinary["packages"],["core","ui","unrelated"])
        explicit=detect_changes.resolve_release("core",PACKAGES["packages"])
        self.assertFalse(explicit["global_change"])
        self.assertEqual(explicit["packages"],["core","ui"])

    def test_unsafe_marker_full_or_global_rejected(self):
        plan,stable=specimen()
        full=copy.deepcopy(plan);full["full_rebuild"]=True
        global_=copy.deepcopy(plan);global_["changed"]["global_change"]=True
        for invalid in (full,global_):
            with self.assertRaisesRegex(ValueError,"does not match"):
                release_scope.verify_release_scope(invalid,PACKAGES,"workflow_dispatch","core",stable)
        for raw in ("","core,","unknown","core;ls"):
            with self.assertRaises(ValueError):detect_changes.resolve_release(raw,PACKAGES["packages"])

    def test_workflow_auto_only_authorized_release_and_existing_safety(self):
        build=(ROOT/".github/workflows/build-packages.yml").read_text(encoding="utf-8")
        publisher=(ROOT/".github/workflows/incremental-publish.yml").read_text(encoding="utf-8")
        self.assertIn("build_packages and release_packages are mutually exclusive",build)
        self.assertIn("Explicit release scope cannot be combined with full_rebuild or cleanup",build)
        self.assertIn("Explicit package selection is build-only",build)
        self.assertEqual(build.count('--release-packages="$RELEASE_PACKAGES"'),2)
        self.assertIn("release_packages: ${{ inputs.release_packages || '' }}",build)
        self.assertEqual(build.count("inputs.publish_stable == true && inputs.build_packages == ''"),2)
        self.assertIn("Shard had no built APK/IPK; skipping incremental release",build)
        self.assertIn("publish-final:",build)
        self.assertIn('--authorized-packages="$RELEASE_PACKAGES"',publisher)
        self.assertIn("--stable-manifest",publisher)
        self.assertIn("--staged-manifest",publisher)
        self.assertLess(publisher.index("Verify composed scoped release"),publisher.index("Test manifest rollback before publishing"))
        self.assertIn("--expected-manifest-sha",publisher)
        self.assertIn("cancel-in-progress: false",publisher)


if __name__=="__main__":
    unittest.main()
