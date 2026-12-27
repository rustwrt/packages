"""Concurrent source plans preserve exact ownership without pretending publication."""
from __future__ import annotations
import copy
import hashlib
import io
import json
import sys
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"ci"))
import build_ownership as ownership
import resolve_build_matrix as matrix
import discover_packages
import detect_changes

SDK={"sdk_id":"octeon","architecture":"mips64_octeonplus","sdk_url":"https://example.test/a",
     "sdk_sha256":"8"*64,"target":"octeon","subtarget":"generic"}
ARCH={"tracks":[
    {"id":"apk-25","series":"25.12","release":"25.12.6","manager":"apk","format":"apk",
     "sdk_mode":"standard","abi_family":"25.x","sdks":[SDK]},
    {"id":"ipk-25","series":"25.12","release":"25.12.6","manager":"opkg","format":"ipk",
     "sdk_mode":"kwrt-opkg","abi_family":"25.x","sdks":[SDK]}]}
SIZES={(SDK["sdk_sha256"],SDK["sdk_url"]):123}
PKGS={"packages":discover_packages.discover(ROOT)}
WARP=detect_changes.resolve(["net/warp/Makefile"],PKGS["packages"])
SPONSOR=detect_changes.resolve(["utils/sponsorblocktv/files/core/sponsorblocktv-core"],PKGS["packages"])
BOTH=detect_changes.resolve(["net/warp/Makefile","utils/sponsorblocktv/files/core/sponsorblocktv-core"],PKGS["packages"])


def plan(changed,**kwargs):
    return matrix.resolve(ROOT,PKGS,ARCH,None,changed,False,sdk_sizes=SIZES,**kwargs)


def altered(p,keyset):
    p=copy.deepcopy(p)
    for key in keyset:p["expected"][key]["fingerprint"]="f"*64
    for j in p["matrix"]["include"]:
        for e in j["entries"]:
            for pkg in e["packages"]:
                if pkg["state_key"] in keyset:pkg["fingerprint"]="f"*64
    return p


def owner(p, run=1, source="a"*40, recovery=None, status="in_progress", conclusion=None):
    p=copy.deepcopy(p)
    p["ownership"]={"schema":1,"run_id":run,"attempt":1,"source_sha":source,"event":"push"}
    if recovery:p["ownership"]["recovery_from"]=recovery
    return {"plan":p,"run_id":run,"source_sha":source,"artifact_id":run+10,
            "artifact_digest":"sha256:"+"b"*64,"status":status,"event":"push","conclusion":conclusion}


class OwnershipTests(unittest.TestCase):
    def test_sponsor_then_warp_independent_shared_sdk(self):
        sponsor=plan(SPONSOR);warp=plan(WARP)
        s,w=ownership.targets(sponsor),ownership.targets(warp)
        self.assertTrue(s and w)
        self.assertFalse(set(s)&set(w))
        self.assertFalse(ownership.fully_superseded(sponsor,warp))
        self.assertTrue(all(j["sdk_sha256"]==SDK["sdk_sha256"] for j in sponsor["matrix"]["include"]+warp["matrix"]["include"]))

    def test_same_warp_newer_exact_scope_and_mixed_not_cancelled(self):
        warp=plan(WARP);mixed=plan(BOTH)
        keys=set(ownership.targets(warp))
        newer=altered(warp,keys)
        self.assertTrue(ownership.fully_superseded(warp,newer))
        self.assertFalse(ownership.fully_superseded(mixed,newer))
        self.assertFalse(ownership.fully_superseded(warp,warp))
        self.assertFalse(ownership.fully_superseded(warp,altered(warp,sorted(keys)[:1])))

    def test_identical_active_overlap_is_not_cancelled_or_deferred(self):
        warp=plan(WARP);keys=set(ownership.targets(warp))
        next_plan=plan(WARP)
        self.assertEqual(set(ownership.targets(next_plan)),keys)
        self.assertNotIn("deferred",next_plan)
        self.assertFalse(ownership.fully_superseded(warp,next_plan))

    def test_mixed_and_rapid_three_pushes(self):
        old=plan(WARP);mixed=plan(BOTH)
        later=altered(old,set(ownership.targets(old)))
        self.assertFalse(ownership.fully_superseded(mixed,later))
        self.assertTrue(ownership.fully_superseded(old,later))
        self.assertEqual(set(ownership.targets(mixed)),set(ownership.targets(old))|set(ownership.targets(plan(SPONSOR))))

    def test_failed_cancelled_partial_exact_recovery_and_stale(self):
        warp=plan(WARP);scheduled=ownership.targets(warp)
        for result in ("failure","cancelled","timed_out"):
            origin=owner(warp,status="completed",conclusion=result)
            wanted=ownership.desired_recovery(origin)
            self.assertEqual(set(wanted),set(scheduled))
            retry=plan(WARP,recovery_targets=wanted)
            self.assertEqual(ownership.targets(retry),scheduled)
            partial={**wanted};partial.pop(next(iter(partial)))
            self.assertEqual(set(ownership.targets(plan(WARP,recovery_targets=partial))),set(partial))
            stale={key:"f"*64 for key in wanted}
            # Changed current fingerprint does not make an unresolved target recovered.
            self.assertEqual(ownership.targets(plan(WARP,recovery_targets=stale)),scheduled)
        self.assertEqual(ownership.desired_recovery(owner(warp,status="completed",conclusion="success")),{})
        self.assertEqual(ownership.desired_recovery(owner(warp,status="completed",conclusion="failure",recovery=2)),{})

    def test_stable_published_target_not_rebuilt(self):
        warp=plan(WARP);key=next(iter(ownership.targets(warp)))
        previous={"entries":{key:{**warp["expected"][key],"assets":["old.apk"],"status":"built"}}}
        current=matrix.resolve(
            ROOT,PKGS,ARCH,previous,WARP,False,sdk_sizes=SIZES)
        self.assertIn(key,current["reused"])
        self.assertNotIn(key,ownership.targets(current))

    def test_bad_plan_and_wrong_sdk_rejected(self):
        warp=plan(WARP)
        bad=copy.deepcopy(warp)
        bad["matrix"]["include"][0]["entries"][0]["packages"][0]["fingerprint"]="a"*64
        with self.assertRaises(ValueError):ownership.targets(bad)
        bad=copy.deepcopy(warp);key=next(iter(ownership.targets(warp)))
        bad["expected"][key]["sdk_sha256"]="c"*64
        with self.assertRaises(ValueError):ownership.targets(bad)


class APITests(unittest.TestCase):
    def fake_fetch(self, p, legacy=False, broken=False):
        run_id=1;source="a"*40
        value=owner(p)["plan"]
        if legacy:value.pop("ownership")
        b=io.BytesIO()
        with zipfile.ZipFile(b,"w") as archive:archive.writestr("plan.json",json.dumps(value))
        raw=b.getvalue();digest=hashlib.sha256(raw).hexdigest()
        def fetch(path, deadline, limit):
            if path.endswith("actions/runs/1"):
                return json.dumps({"id":1,"path":ownership.WORKFLOW,"head_branch":"main",
                                   "head_repository":{"full_name":ownership.REPO},"head_sha":source,
                                   "event":"push","status":"in_progress","run_attempt":1}).encode()
            if "/artifacts?" in path:
                return json.dumps({"total_count":1,"artifacts":[{"name":"build-plan-1","expired":False,
                    "id":11,"digest":"sha256:"+(("0"*64) if broken else digest),"size_in_bytes":len(raw)}]}).encode()
            if path.endswith("/11/zip"):return raw
            raise AssertionError(path)
        return fetch

    def test_verified_plan_zip_digest_and_legacy_skip(self):
        p=plan(WARP)
        actual=ownership.Github(ownership.REPO,self.fake_fetch(p)).plan(1)
        self.assertEqual(ownership.targets(actual["plan"]),ownership.targets(p))
        self.assertIsNone(ownership.Github(ownership.REPO,self.fake_fetch(p,legacy=True)).plan(1))
        with self.assertRaises(ValueError):ownership.Github(ownership.REPO,self.fake_fetch(p,broken=True)).plan(1)

    def test_supersede_exact_revalidated_old_only(self):
        old=plan(WARP);new=altered(old,set(ownership.targets(old)))
        a=owner(old);b=owner(new,run=2,source="b"*40)
        class Fake:
            def __init__(self):self.cancelled=[]
            def plan(self,run):return {1:a,2:b}[run]
            def head(self):return b["source_sha"]
            def active_plans(self,*args):return [a]
            def cancel(self,run):self.cancelled.append(run)
        g=Fake()
        self.assertEqual(ownership.supersede(g,2,b["source_sha"],ROOT,b["artifact_id"],b["artifact_digest"].removeprefix("sha256:")),[1])
        self.assertEqual(g.cancelled,[1])
        g=Fake();a["plan"]=plan(BOTH)
        self.assertEqual(ownership.supersede(g,2,b["source_sha"],ROOT),[])
        self.assertEqual(g.cancelled,[])

    def test_recovery_once_and_bounded_failure(self):
        p=plan(WARP);a=owner(p,status="completed",conclusion="failure")
        class Fake:
            def __init__(self):self.dispatched=[]
            def plan(self,_):return a
            def recovery_exists(self,_):return bool(self.dispatched)
            def dispatch_recovery(self,run):self.dispatched.append(run)
        g=Fake()
        self.assertTrue(ownership.reconcile(g,1))
        self.assertFalse(ownership.reconcile(g,1))
        self.assertEqual(g.dispatched,[1])
        a["plan"]["ownership"]["recovery_from"]=2
        with self.assertRaises(ValueError):ownership.reconcile(g,1)

    def test_cancelled_old_current_successor_vs_uncertain_fallback(self):
        old=plan(WARP);a=owner(old,status="completed",conclusion="cancelled")
        newer=altered(old,set(ownership.targets(old)))
        b=owner(newer,run=2,source="b"*40)
        class Fake:
            def __init__(self):self.dispatched=[];self.successors=[b]
            def plan(self,_):return a
            def recovery_exists(self,_):return bool(self.dispatched)
            def dispatch_recovery(self,run):self.dispatched.append(run)
            def head(self):return b["source_sha"]
            def active_plans(self,*args):return self.successors
        g=Fake()
        with patch.object(ownership,"ancestor",return_value=True):
            self.assertFalse(ownership.reconcile(g,1,ROOT))
            self.assertEqual(g.dispatched,[])
            g.successors=[]
            self.assertTrue(ownership.reconcile(g,1,ROOT))
            self.assertEqual(g.dispatched,[1])

    def test_recovery_without_plan_requires_verified_intent(self):
        class Fake:
            def __init__(self):self.dispatched=[];self.intent_value=None
            def plan(self,_):return None
            def run(self,_):return {"event":"push"}
            def intent(self,_):return self.intent_value
            def recovery_exists(self,_):return bool(self.dispatched)
            def dispatch_recovery(self,run):self.dispatched.append(run)
        g=Fake()
        with self.assertRaises(ValueError):ownership.reconcile(g,1)
        self.assertEqual(g.dispatched,[])
        g.intent_value={"status":"completed","conclusion":"failure"}
        self.assertTrue(ownership.reconcile(g,1))
        self.assertFalse(ownership.reconcile(g,1))
        self.assertEqual(g.dispatched,[1])

    def test_workflow_independent_matrix_recovery_and_300(self):
        text=(ROOT/".github/workflows/build-packages.yml").read_text()
        self.assertNotIn("group: rustwrt-package-build",text)
        self.assertIn("group: rustwrt-build-planner",text)
        self.assertIn("queue: max",text)
        self.assertIn("max-parallel: 19",text);self.assertIn("timeout-minutes: 300",text)
        self.assertIn("Cancel only fully superseded automatic source work",text)
        recovery=(ROOT/".github/workflows/reconcile-build.yml").read_text()
        self.assertIn("workflow_run:",recovery);self.assertIn("types: [completed]",recovery)
        self.assertIn('github.event.workflow_run.conclusion != \'success\'',recovery)
        self.assertNotIn("pull_request",recovery)
        self.assertNotIn("ci/build_ownership.py",matrix.BUILD_PIPELINE_INPUTS)


if __name__=="__main__": unittest.main()
