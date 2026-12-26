import copy
import datetime as dt
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import cleanup_actions_cache as c

NOW = dt.datetime(2026, 12, 26, tzinfo=dt.timezone.utc)
OLD = "2026-12-18T12:00:00Z"
NEW = "2026-12-25T12:00:00Z"
REF = "refs/heads/"
def record(i, branch, size, access=OLD, key=None, version="v1"):
    return {"id":i,"ref":REF+branch,"key":key or f"rustwrt-build-v2-Linux-sdk-apk-25-25.12.6-part{i}-1234567890-100",
            "version":version,"size_in_bytes":size,"created_at":OLD,"last_accessed_at":access}

class MockAPI:
    def __init__(self, rows, branches=("main","live"), active=None):
        self.rows={r["id"]:copy.deepcopy(r) for r in rows}
        self.branches=list(branches)
        self.active=active or {}
        self.deleted=[]
        self.calls=[]
        self.owner_branch="retired"
        self.owner_status="completed"
        self.usage_delta=0
        self.drift=False
        self.error=None
        self.stale=False
        self.own_path=".github/workflows/cleanup-actions-cache.yml"
        self.branch_match=False
    def fetch(self,path,deadline,limit):
        self.calls.append(path)
        if self.error and self.error in path:
            raise RuntimeError("simulated API error")
        endpoint=path.removeprefix("repos/rustwrt/packages")
        if not endpoint:
            data={"full_name":"rustwrt/packages","default_branch":"main"}
        elif endpoint.startswith("/branches?"):
            data=[{"name":name} for name in self.branches]
        elif endpoint.startswith("/git/matching-refs/heads/"):
            data=[{"ref":"refs/heads/retired-prefix"}] if self.branch_match else []
        elif endpoint=="/actions/cache/usage":
            data={"active_caches_count":len(self.rows),
                  "active_caches_size_in_bytes":sum(r["size_in_bytes"] for r in self.rows.values())+self.usage_delta}
        elif endpoint.startswith("/actions/caches?"):
            data={"total_count":len(self.rows),"actions_caches":list(self.rows.values())}
            if self.drift and sum("/actions/caches?" in p for p in self.calls)>1:
                data=copy.deepcopy(data);data["actions_caches"][0]["version"]="changed"
        elif endpoint=="/actions/runs/100":
            data={"id":100,"head_branch":self.owner_branch,"head_repository":{"full_name":"rustwrt/packages"},
                  "status":self.owner_status,"path":".github/workflows/build-packages.yml"}
        elif endpoint=="/actions/runs/999":
            data={"id":999,"head_branch":"main","head_repository":{"full_name":"rustwrt/packages"},
                  "status":"in_progress","event":"workflow_dispatch","path":self.own_path}
        elif endpoint.startswith("/actions/runs?status="):
            status=endpoint.split("status=")[1].split("&")[0]
            rows=[{"id":i,"status":status} for i in self.active.get(status,[])]
            data={"total_count":len(rows),"workflow_runs":rows}
        else:
            raise AssertionError(path)
        return json.dumps(data).encode()
    def delete(self,i):
        self.deleted.append(i)
        if not self.stale: self.rows.pop(i)
    def run(self,apply=False,ref=REF+"main"):
        github=c.Github(c.REPOSITORY,1e12,self.fetch,self.delete)
        return c.cleanup(github,999,ref,apply,now=NOW,capacity=100,emit=lambda msg:None)

class PlanTests(unittest.TestCase):
    def test_threshold_priority_and_protection(self):
        rows=[record(1,"main",70),record(2,"retired",12),record(3,"retired",10),
              record(4,"live",2,access=NEW),record(5,"live",4),
              {**record(6,"unknown",3),"ref":"refs/pull/2/merge"},
              record(7,"retired",1,key="other-cache")]
        used,plan=c.make_plan({r["id"]:r for r in rows},{"main","live"},"main",NOW,100)
        self.assertEqual(used,102)
        self.assertEqual([r["id"] for r in plan],[2,3])
        self.assertTrue(all(r["reason"]=="deleted-branch" for r in plan))
        used,selected=c.make_plan({1:record(1,"retired",89)},{"main"},"main",NOW,100)
        self.assertEqual((used,selected),(89,[]))
    def test_exact_duplicate_only_within_ref_and_version(self):
        key="rustwrt-build-v2-Linux-sdk-apk-25-25.12.6-abc-1234567890-100"
        rows=[record(1,"main",80,key=key),record(2,"live",4,key=key),
              record(3,"live",4,key=key,access=NEW),record(4,"live",4,key=key,version="v2")]
        _,plan=c.make_plan({r["id"]:r for r in rows},{"main","live"},"main",NOW,100)
        self.assertEqual(plan,[])  # all existing refs protected including exact duplicates
    def test_no_candidate_recent_deleted_or_existing_distinct(self):
        rows=[record(1,"retired",50,access=NEW),record(2,"live",50)]
        self.assertEqual(c.make_plan({r["id"]:r for r in rows},{"main","live"},"main",NOW,100),(100,[]))
    def test_no_candidate_main_and_unknown(self):
        rows=[record(1,"main",95),record(2,"retired",5,key="rustwrt-build-v2-Linux-abc-bad")]
        self.assertEqual(c.make_plan({r["id"]:r for r in rows},{"main"},"main",NOW,100),(100,[]))

class ExecutionTests(unittest.TestCase):
    def mock(self,active=None):
        return MockAPI([record(1,"main",80),record(2,"retired",10),record(3,"retired",10)],active=active)
    def test_dry_run_then_exact_deletes_and_proof(self):
        m=self.mock()
        self.assertEqual([r["id"] for r in m.run()["candidates"]],[2,3])
        self.assertEqual(m.deleted,[])
        m.run(True)
        self.assertEqual(m.deleted,[2,3])
        self.assertEqual(list(m.rows),[1])
        self.assertEqual(sum("/actions/cache/usage" in p for p in m.calls),2)
    def test_every_active_status_skip_and_own_only_allowed(self):
        for status in c.ACTIVE_STATES:
            m=self.mock({status:[999,1000]})
            self.assertTrue(m.run(True)["active_other_workflows"])
            self.assertEqual(m.deleted,[])
        m=self.mock({"in_progress":[999]});m.run(True)
        self.assertEqual(m.deleted,[2,3])
    def test_active_with_usage_drift_skips_before_reconciliation(self):
        m=self.mock({"in_progress":[1000]});m.usage_delta=1
        report=m.run(True)
        self.assertEqual(report["status"],"skipped_active")
        self.assertEqual(report["planned_bytes"],0)
        self.assertEqual(report["candidates"],[])
        self.assertEqual(m.deleted,[])
        self.assertFalse(any("actions/cache/usage" in p or "actions/caches?" in p for p in m.calls))
        m=self.mock();m.usage_delta=1
        with self.assertRaises(ValueError):m.run(True)
        self.assertEqual(m.deleted,[])
    def test_drift_and_api_error_never_delete(self):
        m=self.mock();m.drift=True
        with self.assertRaises(ValueError):m.run(True)
        self.assertEqual(m.deleted,[])
        for endpoint in ("actions/caches?","actions/cache/usage","actions/runs?","actions/runs/100","branches?","git/matching-refs/heads/"):
            m=self.mock();m.error=endpoint
            with self.assertRaises(RuntimeError):m.run(True)
            self.assertEqual(m.deleted,[])
    def test_wrong_branch_run_and_usage(self):
        m=self.mock()
        with self.assertRaises(ValueError):m.run(True,REF+"retired")
        m.owner_branch="different"
        self.assertEqual(m.run(True)["candidates"],[])
        self.assertEqual(m.deleted,[])
        m=self.mock();m.owner_status="in_progress"
        self.assertEqual(m.run(True)["candidates"],[])
        m=self.mock();m.usage_delta=1
        with self.assertRaises(ValueError):m.run(True)
        self.assertEqual(m.deleted,[])
    def test_owner_spoof_and_branch_prefix_match_protected(self):
        m=self.mock();m.own_path=".github/workflows/build-packages.yml"
        with self.assertRaises(ValueError):m.run(True)
        self.assertEqual(m.deleted,[])
        m=self.mock();m.branch_match=True
        self.assertEqual(m.run(True)["candidates"],[])
        self.assertEqual(m.deleted,[])
    def test_delete_not_confirmed_no_more_deletes(self):
        m=self.mock();m.stale=True
        with self.assertRaises(ValueError):m.run(True)
        self.assertEqual(m.deleted,[2])
    def test_active_run_race_before_delete(self):
        m=self.mock()
        original=m.fetch
        def fetch(path,deadline,limit):
            count=sum("status=queued" in p for p in m.calls)
            if count and "status=queued" in path:m.active={"queued":[1000]}
            return original(path,deadline,limit)
        m.fetch=fetch
        m.run(True)
        self.assertEqual(m.deleted,[])
    def test_workflow_scope_and_schedule(self):
        text=(ROOT/".github/workflows/cleanup-actions-cache.yml").read_text()
        self.assertIn("actions: write",text);self.assertIn("contents: read",text)
        self.assertIn("default: false",text);self.assertIn("github.event.repository.default_branch",text)
        self.assertIn("github.event_name == 'schedule'",text)
        self.assertIn("cancel-in-progress: false",text)
        self.assertIn("persist-credentials: false",text)
        self.assertNotIn("pull_request",text)
        build=(ROOT/".github/workflows/build-packages.yml").read_text()
        self.assertIn("'!.github/workflows/cleanup-actions-cache.yml'",build)
        self.assertIn("'!ci/cleanup_actions_cache.py'",build)
        # GitHub path filter ordering: the exact negative paths are after
        # positive globs, but a mixed commit still matches package paths.
        from fnmatch import fnmatchcase
        paths=[line.strip()[3:-1] for line in build.splitlines()
               if line.startswith("      - '")]
        def matches(files):
            for file in files:
                included=False
                for pattern in paths:
                    if fnmatchcase(file,pattern.lstrip("!")):
                        included=not pattern.startswith("!")
                if included:return True
            return False
        self.assertFalse(matches([".github/workflows/cleanup-actions-cache.yml","ci/cleanup_actions_cache.py"]))
        self.assertTrue(matches(["ci/cleanup_actions_cache.py","net/warp/Makefile"]))
        from resolve_build_matrix import BUILD_PIPELINE_INPUTS
        self.assertNotIn("ci/cleanup_actions_cache.py",BUILD_PIPELINE_INPUTS)

if __name__=="__main__":unittest.main()
