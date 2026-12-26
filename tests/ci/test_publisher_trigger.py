"""Read-only simulation of exact shard correlation and bounded dispatch."""
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import publisher_trigger as trigger


class TriggerTests(unittest.TestCase):
    def setUp(self):
        self.repo="rustwrt/packages";self.run="123";self.sha="a"*40
        self.artifact="456";self.digest="b"*64;self.name="package-shard-x"
        self.meta={"id":456,"name":self.name,"digest":"sha256:"+self.digest,"expired":False,
                   "workflow_run":{"id":123,"head_sha":self.sha}}
        self.args=(self.repo,self.run,self.sha,self.artifact,self.digest,self.name)

    def fetch(self, endpoint, deadline, limit):
        if "/actions/artifacts/" in endpoint:
            return json.dumps(self.meta).encode()
        self.assertIn("name=package-shard-x",endpoint)
        return json.dumps({"total_count":1,"artifacts":[self.meta]}).encode()

    def test_exact_upload_visible_and_digest_prefix_normalized(self):
        self.assertEqual(trigger.wait_visible(*self.args,fetch=self.fetch,sleep=lambda _:None),self.name)
        args=(*self.args[:4],"sha256:"+self.digest,"")
        self.assertEqual(trigger.wait_visible(*args,fetch=self.fetch,sleep=lambda _:None),self.name)

    def test_visibility_transient_then_exact(self):
        calls=[]
        def fetch(endpoint,deadline,limit):
            calls.append(endpoint)
            if len(calls)==1:
                raise ValueError("API not ready")
            return self.fetch(endpoint,deadline,limit)
        self.assertEqual(trigger.wait_visible(*self.args,fetch=fetch,sleep=lambda _:None),self.name)
        self.assertEqual(len(calls),3)

    def test_wrong_or_missing_artifact_never_authorizes(self):
        for changes in ({"digest":"sha256:"+"c"*64},{"id":999},{"name":"package-other"},
                        {"expired":True},{"workflow_run":{"id":999,"head_sha":self.sha}},
                        {"workflow_run":{"id":123,"head_sha":"c"*40}}):
            with self.subTest(changes=changes):
                old=self.meta;self.meta={**old,**changes}
                with self.assertRaises(RuntimeError):
                    trigger.wait_visible(*self.args,fetch=self.fetch,sleep=lambda _:None)
                self.meta=old
        calls=[]
        def absent(endpoint,deadline,limit):
            calls.append(endpoint)
            if "/actions/artifacts/" in endpoint:return json.dumps(self.meta).encode()
            return b'{"total_count":0,"artifacts":[]}'
        with self.assertRaises(RuntimeError):
            trigger.wait_visible(*self.args,fetch=absent,sleep=lambda _:None)
        self.assertEqual(len(calls),trigger.ATTEMPTS*2)

    def test_duplicate_inventory_rejected(self):
        def fetch(endpoint,deadline,limit):
            if "/actions/artifacts/" in endpoint:return json.dumps(self.meta).encode()
            return json.dumps({"total_count":2,"artifacts":[self.meta,self.meta]}).encode()
        with self.assertRaises(RuntimeError):
            trigger.wait_visible(*self.args,fetch=fetch,sleep=lambda _:None)

    def test_trigger_is_exact_planned_shard(self):
        plan={"matrix":{"include":[{"id":"shard-x"},{"id":"shard-y"}]}}
        trigger.verify_plan_shard(plan,self.name)
        with self.assertRaises(ValueError):trigger.verify_plan_shard(plan,"package-other")
        plan["matrix"]["include"].append({"id":"shard-x"})
        with self.assertRaises(ValueError):trigger.verify_plan_shard(plan,self.name)

    def test_dispatch_bounded_same_correlation_and_no_extra_authorization(self):
        calls=[]
        def invoke(command,deadline,limit):
            calls.append(command)
            if len(calls)<3:raise ValueError("temporary network failure")
            return b"https://github.com/rustwrt/packages/actions/runs/789\n"
        args=(self.repo,"main",self.run,self.sha,self.artifact,self.digest,"6","1","2","")
        trigger.dispatch(*args,invoke=invoke,sleep=lambda _:None)
        self.assertEqual(len(calls),3)
        self.assertEqual(calls[0],calls[1]);self.assertEqual(calls[1],calls[2])
        self.assertIn("trigger_artifact_id=456",calls[0])
        self.assertIn("trigger_artifact_digest=sha256:"+self.digest,calls[0])
        self.assertIn("release_packages=",calls[0])
        self.assertIn("source_sha="+self.sha,calls[0])
        calls.clear()
        def fail(command,deadline,limit):
            calls.append(command);raise TimeoutError("no acknowledgement")
        with self.assertRaises(RuntimeError):
            trigger.dispatch(*args,invoke=fail,sleep=lambda _:None)
        self.assertEqual(len(calls),3)

    def test_workflow_keeps_same_success_gate_without_final(self):
        b=(ROOT/".github/workflows/build-packages.yml").read_text()
        p=(ROOT/".github/workflows/incremental-publish.yml").read_text()
        self.assertIn("publish-final:",b)
        self.assertIn("steps.uploaded.outputs.artifact-id",b)
        self.assertIn("steps.uploaded.outputs.artifact-digest",b)
        self.assertIn("steps.uploaded.outcome == 'success'",b)
        self.assertIn("inputs.publish_stable == true && inputs.build_packages == ''",b)
        self.assertIn("ci/publisher_trigger.py dispatch",b)
        self.assertIn("ci/publisher_trigger.py verify",p)
        self.assertIn('--plan "$RUNNER_TEMP/plan/plan.json"',p)
        self.assertIn("Verify triggering shard was downloaded",p)
        self.assertIn("cancel-in-progress: false",p)
        self.assertIn("release_ready.outputs.ready == 'true'",p)


if __name__=="__main__":
    unittest.main()
