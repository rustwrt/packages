"""Prewarm is optional cache orchestration; no package/config identity change."""
import copy
import hashlib
import io
import json
import os
import tarfile
import tempfile
import unittest
import sys
from pathlib import Path
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"ci"))
import prewarm_sdk as warm
from resolve_build_matrix import annotate_pristine_peers, build_pipeline_fingerprint
from prepared_sdk_cache import restore_extracted_sdk


class PeerTests(unittest.TestCase):
    def test_exact_peer_group_deterministic_no_identity_or_config_change(self):
        def job(name, sha, url, cost, fmt):
            return {"id":name,"display_name":name,"estimated_minutes":cost,"sdk_sha256":sha,
                    "entries":[{"id":name+"-entry","sdk_sha256":sha,"sdk_url":url,
                    "format":fmt,"sdk_mode":fmt,"packages":[{"state_key":name,"fingerprint":"fp-"+name}]}]}
        sha="a"*64
        jobs=[job("B",sha,"https://example.test/sdk",70,"apk"),
              job("A",sha,"https://example.test/sdk",80,"ipk"),
              job("C",sha,"https://example.test/sdk",295,"apk"),
              job("D",sha,"https://example.test/other",80,"apk"),
              job("E","b"*64,"https://example.test/sdk",80,"ipk")]
        baseline=copy.deepcopy(jobs)
        annotate_pristine_peers(jobs)
        roles={j["id"]:(j["pristine_role"],j["pristine_peer_count"],j["pristine_leader_name"]) for j in jobs}
        self.assertEqual(roles,{"A":("leader",3,"A"),"B":("follower",3,"A"),
                                "C":("direct",3,""),"D":("direct",1,""),"E":("direct",1,"")})
        self.assertEqual({j["id"]:j["pristine_wait_seconds"] for j in jobs},{"A":0,"B":600,"C":0,"D":0,"E":0})
        for job in jobs:
            for key in ("pristine_role","pristine_peer_count","pristine_leader_name","pristine_wait_seconds"):
                job.pop(key)
        self.assertEqual(jobs,baseline)
        jobs.reverse();annotate_pristine_peers(jobs)
        self.assertEqual(next(j for j in jobs if j["id"]=="A")["pristine_role"],"leader")

    def test_wait_budget_near_cap(self):
        def job(name, estimate):
            return {"id":name,"display_name":name,"estimated_minutes":estimate,"sdk_sha256":"a"*64,
                    "entries":[{"sdk_sha256":"a"*64,"sdk_url":"u"}]}
        jobs=[job("A",285),job("B",287),job("C",288),job("D",292),job("E",293),job("F",300)]
        annotate_pristine_peers(jobs)
        self.assertEqual([(j["pristine_role"],j["pristine_wait_seconds"]) for j in jobs],
            [("leader",0),("follower",600),("follower",540),("follower",300),("direct",0),("direct",0)])
        for j in jobs:
            if j["pristine_role"]=="follower":
                self.assertLessEqual(j["estimated_minutes"] + j["pristine_wait_seconds"]/60 + 3,300)

    def test_mixed_sdk_shard_rejected(self):
        with self.assertRaises(ValueError):
            annotate_pristine_peers([{"sdk_sha256":"a"*64,"entries":[
                {"sdk_sha256":"a"*64,"sdk_url":"u"},{"sdk_sha256":"a"*64,"sdk_url":"v"}]}])


class WaitTests(unittest.TestCase):
    def setUp(self):
        self.repo="rustwrt/packages";self.ref="refs/heads/main";self.run="123"
        self.key="rustwrt-pristine-v2-Linux-"+("a"*64)+"-"+("b"*64)+"-"+self.run
        self.args=(self.repo,self.ref,self.key,self.run,"Leader")
        self.cache={"key":self.key,"ref":self.ref}
        self.calls=[];self.pauses=[];self.now=100.0
    def fixture(self, rows, status="in_progress"):
        remaining=iter(rows)
        def fetch(endpoint, deadline, limit):
            self.calls.append(endpoint)
            if "/actions/caches?" in endpoint:
                return json.dumps({"actions_caches":next(remaining,[])}).encode()
            return json.dumps({"jobs":[{"name":"Leader","status":status}]}).encode()
        return fetch
    def pause(self, seconds):
        self.pauses.append(seconds)
        self.now += seconds
    def wait(self, rows, status="in_progress", seconds=600):
        return warm.wait_for_cache(*self.args,wait_seconds=seconds,
            fetch=self.fixture(rows,status),pause=self.pause,monotonic=lambda:self.now)
    def test_exact_hint_skips_wait_old_prefix_not_enough(self):
        self.assertTrue(self.wait([[self.cache]]))
        self.assertEqual(len(self.calls),1);self.assertEqual(self.pauses,[])
        self.calls.clear()
        self.assertFalse(self.wait([[{**self.cache,"key":self.key[:-3]+"122"}]],"completed"))
        self.assertEqual(self.pauses,[])
    def test_late_leader_success_and_eviction_fallback(self):
        self.assertTrue(self.wait([[],[],[self.cache]]))
        self.assertEqual(self.pauses,[10,10])
        self.pauses.clear()
        self.assertFalse(self.wait([[{**self.cache,"ref":"refs/heads/other"}]],"completed"))
        self.assertEqual(self.pauses,[])
    def test_leader_completed_after_save_race(self):
        self.assertTrue(self.wait([[],[self.cache]],"completed"))
        self.assertEqual(self.pauses,[])
    def test_no_running_leader_or_api_failure_fast_fallback(self):
        for status in ("queued","completed","cancelled"):
            self.assertFalse(self.wait([[]],status))
        def fail(*args,**kwargs):raise ValueError("API error")
        self.assertFalse(warm.wait_for_cache(*self.args,fetch=fail,
            pause=self.pause,monotonic=lambda:self.now))
        self.assertEqual(self.pauses,[])
    def test_bounded_wait_when_leader_never_saves(self):
        for seconds in (300,600):
            self.pauses.clear();self.calls.clear()
            self.assertFalse(self.wait([],seconds=seconds))
            self.assertEqual(sum(self.pauses),seconds)
            self.assertLessEqual(len(self.calls),seconds//10+seconds//30)
    def test_cache_visible_after_previous_75_sec_limit(self):
        self.assertTrue(self.wait([[]]*31+[[self.cache]],seconds=600))
        self.assertEqual(sum(self.pauses),310)
    def test_invalid_wait_no_api(self):
        for seconds in (0,299,601):
            self.assertFalse(self.wait([],seconds=seconds))
        self.assertEqual(self.calls,[])


class PrepareTests(unittest.TestCase):
    def test_verified_pristine_only_and_cold_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            archive=root/"fixture.tar"
            with tarfile.open(archive,"w") as t:
                data=b"official SDK file";item=tarfile.TarInfo("sdk-fixture/Makefile");item.size=len(data)
                t.addfile(item,io.BytesIO(data))
            sha=hashlib.sha256(archive.read_bytes()).hexdigest()
            shard={"sdk_sha256":sha,"entries":[{"sdk_sha256":sha,"sdk_url":"https://example.test/sdk"}]}
            calls=[]
            def fetch(url,dest,expected):
                self.assertEqual(expected,sha);dest.write_bytes(archive.read_bytes());calls.append(url)
            env={"RUSTWRT_SDK_CACHE_DIR":str(root/"archive-cache"),
                 "RUSTWRT_EXTRACTED_SDK_CACHE_DIR":str(root/"pristine")}
            with patch.dict(os.environ,env), patch.object(warm,"download",side_effect=fetch):
                self.assertTrue(warm.prepare(shard))
                cached=root/"pristine"/sha/"sdk"/"Makefile"
                self.assertEqual(cached.read_bytes(),data)
                self.assertFalse((cached.parent/".config").exists())
                self.assertFalse((cached.parent/"feeds").exists())
                restored=restore_extracted_sdk(sha,root/"build")
                self.assertEqual((restored/"Makefile").read_bytes(),data)
                (restored/"Makefile").write_text("workspace mutation")
                self.assertEqual(cached.read_bytes(),data)
                cached.write_text("damaged")
                self.assertTrue(warm.prepare(shard))
                self.assertEqual(cached.read_bytes(),data)
                self.assertEqual(len(calls),1)  # archive cache avoids repeated network
                with patch.object(warm,"MAX_CACHE_BYTES",1):
                    self.assertFalse(warm.prepare(shard))


class WorkflowTests(unittest.TestCase):
    def test_no_global_barrier_hot_unique_direct_and_input_key_unchanged(self):
        text=(ROOT/".github/workflows/build-packages.yml").read_text()
        self.assertIn("matrix.pristine_role == 'follower' && steps.pristine-sdk.outputs.cache-matched-key == ''",text)
        self.assertIn("matrix.pristine_role == 'leader' && steps.pristine-sdk.outputs.cache-matched-key == ''",text)
        self.assertIn("WAIT_SECONDS: ${{ matrix.pristine_wait_seconds }}",text)
        self.assertIn('--wait-seconds "$WAIT_SECONDS"',text)
        retry=text.split("      - name: Retry pristine restore")[1].split("      - name: Restore completed build cache")[0]
        self.assertNotIn("restore-keys:",retry)
        self.assertIn("max-parallel: 19",text);self.assertIn("timeout-minutes: 300",text)
        self.assertIn("steps.early-pristine-proof.outputs.cache-hit != 'true'",text)
        self.assertNotIn("steps.early-pristine-save.outcome != 'success'",text)
        proof=text.split("      - name: Verify exact early pristine cache exists")[1].split("      - name: Build shard")[0]
        self.assertIn("lookup-only: true",proof)
        self.assertNotIn("restore-keys:",proof)
        self.assertIn("timeout-minutes: 1",proof)
        self.assertIn("if: steps.prewarm-pristine.outputs.ready == 'true'",proof)
        # Save action can return warning-green even with no actual cache;
        # only exact cache-hit lookup must suppress the late fallback.
        early=text.split("      - name: Save verified pristine SDK early for cold peers")[1].split("      - name: Build shard")[0]
        self.assertIn("sdk-extracted",early)
        self.assertNotIn("rustwrt-input",early)
        self.assertNotIn("rustwrt-cache/compiled",early)
        self.assertNotIn("rustwrt-cache/feeds",early)
        self.assertNotIn("rustwrt-cache/sources",early)
        self.assertIn("continue-on-error: true",early)
        self.assertIn("ci/prewarm_sdk.py prepare",text)
        self.assertIn("ci/publisher_trigger.py dispatch",text)
        self.assertIn("publish-final:",text)


if __name__=="__main__":
    unittest.main()
