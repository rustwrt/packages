"""Optional exact coverage proof never replaces authoritative publisher."""
import hashlib
import json
import sys
import unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"ci"))
import final_catchup as final


class CatchupTests(unittest.TestCase):
    def setUp(self):
        self.repo="rustwrt/packages";self.run="123";self.sha="a"*40
        self.artifact={"id":456,"name":"package-a","digest":"sha256:"+"b"*64,"expired":False,
                       "workflow_run":{"id":123,"head_sha":self.sha}}
        self.inventory={self.artifact["name"]:self.artifact}
        self.record={"sha256":"c"*64,"size":321,"fingerprint":"fp","name":"warp",
                     "format":"ipk","published_architecture":"all"}
        self.plan={"expected":{"k":{"fingerprint":"fp"}},"reused":{},"changed":{}}
        self.rows=[{"name":"warp.ipk","package":"warp","format":"ipk","sha256":"c"*64,"size":321}]
        self.state={"status":"built","package":"warp","format":"ipk","architecture":"all",
                    "sha256":"c"*64,"size":321,"fingerprint":"fp","assets":["warp.ipk"]}
        self.manifest={"packages":self.rows,"build_state":{"entries":{"k":self.state}}}
        self.assets={"warp.ipk":{"size":321,"digest":"sha256:"+"c"*64}}
        self.args=(self.repo,self.run,self.sha,"main","")
        self.calls=[]

    def run_action(self, evidence=None, stable=None, inventory=None):
        return final.final_action(*self.args,inventory=inventory or (lambda *_:self.inventory),
            evidence=evidence or (lambda *_:(self.plan,{"k":self.record},["a"],self.inventory)),
            stable=stable or (lambda *_:(self.manifest,self.assets)),
            visible=lambda *v:self.calls.append(("visible",v)),
            send=lambda *v,**kw:self.calls.append(("dispatch",v,kw)))

    def test_empty_inventory_and_verified_all_unsupported_skip(self):
        self.assertEqual(self.run_action(inventory=lambda *_:{}),"empty")
        self.assertEqual(self.run_action(evidence=lambda *_:(self.plan,{},["a"],self.inventory)),"empty")
        self.assertEqual(self.calls,[])

    def test_successful_build_empty_inventory_retries_then_fails_or_recovers(self):
        values = iter(({}, {}))
        with self.assertRaisesRegex(RuntimeError, "successful build has no visible"):
            final.final_action(*self.args, inventory=lambda *_:next(values),
                               expect_artifacts=True, pause=lambda _:None)
        values = iter(({}, self.inventory))
        outcome=final.final_action(*self.args, inventory=lambda *_:next(values),
            evidence=lambda *_:self.fail("optional proof must not exhaust retry budget"),
            visible=lambda *v:self.calls.append(("visible",v)),
            send=lambda *v,**kw:self.calls.append(("dispatch",v,kw)),
            expect_artifacts=True,pause=lambda _:None)
        self.assertEqual(outcome,"dispatched")
        self.assertEqual([c[0] for c in self.calls],["visible","dispatch"])

    def test_exact_stable_fingerprint_bytes_skip_no_duplicate(self):
        self.assertEqual(self.run_action(),"covered")
        self.assertEqual(self.calls,[])

    def test_name_only_or_stale_fingerprint_or_digest_never_skip(self):
        for location, field, value in ((self.state,"fingerprint","old"),(self.assets["warp.ipk"],"digest",""),
                                       (self.rows[0],"size",322),(self.state,"architecture","x86_64")):
            with self.subTest(field=field,value=value):
                prior=location[field];location[field]=value;self.calls.clear()
                self.assertEqual(self.run_action(),"dispatched")
                self.assertEqual([x[0] for x in self.calls],["visible","dispatch"])
                self.assertTrue(self.calls[-1][-1]["catch_up"])
                location[field]=prior

    def test_scoped_partial_cannot_prove_full_update(self):
        self.plan["changed"]={"release_packages":["warp"]}
        self.plan["expected"]["other"]={"fingerprint":"other"}
        self.assertEqual(self.run_action(),"dispatched")

    def test_uncertainty_and_changed_inventory_dispatch(self):
        for evidence in (lambda *_:None,lambda *_:(self.plan,{"k":self.record},["a"],{})):
            with self.subTest():
                self.calls.clear()
                self.assertEqual(self.run_action(evidence=evidence),"dispatched")
        def fail(*args):raise ValueError("bounded proof unavailable")
        self.assertEqual(self.run_action(stable=fail),"dispatched")
        with self.assertRaises(ValueError):self.run_action(inventory=fail)

    def test_inventory_pages_strict_and_bounded(self):
        def fetch(path,deadline,limit):
            if path.endswith("&page=1"):
                return json.dumps({"artifacts":[self.artifact]+[
                    {"name":"plan","expired":False}]*99}).encode()
            return b'{"artifacts":[]}'
        self.assertEqual(final.list_packages(self.repo,self.run,self.sha,fetch),self.inventory)
        calls=[]
        def overflow(path,deadline,limit):
            calls.append(path)
            return json.dumps({"artifacts":[{"name":"plan","expired":False}]*100}).encode()
        with self.assertRaises(ValueError):final.list_packages(self.repo,self.run,self.sha,overflow)
        self.assertEqual(len(calls),3)
        def wrong(path,deadline,limit):
            return json.dumps({"artifacts":[{**self.artifact,"workflow_run":{"id":999,"head_sha":self.sha}}]}).encode()
        with self.assertRaises(ValueError):final.list_packages(self.repo,self.run,self.sha,wrong)

    def test_stable_manifest_binary_digest_is_required(self):
        raw=json.dumps(self.manifest).encode()
        meta={"id":987,"name":"package-feed.json","size":len(raw),
              "digest":"sha256:"+hashlib.sha256(raw).hexdigest()}
        def fetch(path,deadline,limit):
            if "/tags/stable" in path:return b'{"id":1,"tag_name":"stable"}'
            return json.dumps([meta]).encode()
        self.assertEqual(final.stable_snapshot(self.repo,fetch,lambda *_:raw)[0],self.manifest)
        with self.assertRaises(ValueError):final.stable_snapshot(self.repo,fetch,lambda *_:b"tampered")

    def test_workflow_is_a_guarded_fallback_not_mutation(self):
        build=(ROOT/".github/workflows/build-packages.yml").read_text()
        publisher=(ROOT/".github/workflows/incremental-publish.yml").read_text()
        self.assertIn("publish-final:",build)
        self.assertIn("ci/final_catchup.py",build)
        self.assertIn('--build-result "$BUILD_RESULT"',build)
        self.assertIn("needs.build.result != 'cancelled'",build)
        self.assertEqual(build.count("inputs.publish_stable == true && inputs.build_packages == ''"),2)
        self.assertIn("catch_up:",publisher);self.assertIn("(catch-up)",publisher)
        self.assertIn("cancel-in-progress: false",publisher)


if __name__=="__main__":
    unittest.main()
