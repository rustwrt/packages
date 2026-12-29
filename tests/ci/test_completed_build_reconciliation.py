import copy
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"ci"))
import reconcile_completed_build as mod
import detect_changes, discover_packages


class ReconcileCompletedBuild(unittest.TestCase):
    def setUp(self):
        self.repo="rustwrt/packages";self.run="123";self.sha="a"*40
        self.source={"id":123,"head_sha":self.sha,"head_branch":"main","event":"push",
                     "status":"completed","conclusion":"success","head_repository":{"full_name":self.repo},
                     "path":".github/workflows/build-packages.yml","run_attempt":1}
        self.plan={"ownership":{"schema":1,"run_id":123,"source_sha":self.sha,"event":"push","attempt":1},
                   "changed":{},"full_rebuild":False,"matrix":{"include":[{"id":"shard"}]}}
        self.action=Mock(return_value="dispatched")
        self.read_plan=Mock(return_value=self.plan)
        self.head=Mock(return_value=self.sha)

    def invoke(self):
        return mod.reconcile(self.repo,self.run,self.sha,read_run=lambda *_:self.source,
            read_plan=self.read_plan,head=self.head,action=self.action)

    def test_success_reconciles_then_requests_rotation(self):
        with patch.object(mod,"planned_targets",return_value={"target":{}}):
            self.assertEqual(self.invoke(),"dispatched")
        self.action.assert_called_once_with(self.repo,self.run,self.sha,"main","",
            expect_artifacts=True,rotate_stable=True)

    def test_empty_success_does_not_recreate(self):
        self.plan["matrix"]["include"]=[]
        self.assertEqual(self.invoke(),"empty")
        self.action.assert_not_called()

    def test_stale_main_never_dispatches(self):
        self.head.return_value="b"*40
        self.assertEqual(self.invoke(),"stale")
        self.read_plan.assert_not_called();self.action.assert_not_called()

    def test_main_changes_after_plan(self):
        self.head.side_effect=[self.sha,"b"*40]
        with patch.object(mod,"planned_targets",return_value={"target":{}}):
            self.assertEqual(self.invoke(),"stale")
        self.action.assert_not_called()

    def test_untrusted_or_failed_source_blocked(self):
        original=copy.deepcopy(self.source)
        for prop,val in (("event","workflow_dispatch"),("conclusion","failure"),("status","in_progress"),
                         ("head_branch","other"),("head_repository",{"full_name":"fork/packages"}),
                         ("head_sha","b"*40),("path",".github/workflows/other.yml"),("id",321)):
            self.source={**original,prop:val}
            with self.assertRaises(ValueError):self.invoke()
        self.action.assert_not_called()

    def test_plan_ownership_mismatch_or_manual_scope_blocked(self):
        original=copy.deepcopy(self.plan)
        for change in ({"ownership":None},{"ownership":{**original["ownership"],"attempt":2}},
                       {"changed":{"release_packages":["sponsorblocktv"]}}, {"full_rebuild":True}):
            self.plan={**original,**change}
            self.read_plan.return_value=self.plan
            with self.assertRaises(ValueError):self.invoke()
        self.action.assert_not_called()

    def test_duplicate_plan_blocks_dispatch(self):
        self.plan["matrix"]["include"]=[{"id":"same"},{"id":"same"}]
        with self.assertRaises(ValueError):self.invoke()
        self.action.assert_not_called()

    def test_policy_only_no_package_rebuild(self):
        packages=discover_packages.discover(ROOT)
        result=detect_changes.resolve([".github/workflows/build-packages.yml",".github/workflows/reconcile-build.yml",
                                        ".github/workflows/incremental-publish.yml","ci/direct_final.py",
                                        "ci/rotate_stable.py","ci/reconcile_completed_build.py",
                                        "tests/ci/test_direct_final.py","tests/ci/test_completed_build_reconciliation.py"],packages)
        self.assertEqual(result["packages"],[])

    def test_workflow_order(self):
        build=(ROOT/".github/workflows/build-packages.yml").read_text()
        rec=(ROOT/".github/workflows/reconcile-build.yml").read_text()
        self.assertIn("uses: ./.github/workflows/incremental-publish.yml",build)
        self.assertIn("direct_final: true",build)
        self.assertIn("rotate_stable: ${{ needs.build.result == 'success' }}",build)
        self.assertIn("workflow_dispatch:",rec)
        self.assertNotIn("workflow_run:",rec)
        self.assertIn("needs: [plan, build, recovery]",build)
        self.assertIn("if: always() && github.ref_name",build)
        self.assertIn("needs.build.result != 'cancelled'",build)
        self.assertIn("needs.build.result == 'failure'",build)
        self.assertIn("github.event_name == 'push' && (needs.preflight.result",build)
        self.assertNotIn("reconcile-final:",rec)
        self.assertIn("ci/build_ownership.py reconcile",rec)


if __name__=="__main__": unittest.main()
