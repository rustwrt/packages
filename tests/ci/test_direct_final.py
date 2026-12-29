"""Direct-final admission requires the current source and completed build jobs."""
import copy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import direct_final


class DirectFinalTests(unittest.TestCase):
    def setUp(self):
        self.repo = "rustwrt/packages"
        self.run_id = "123"
        self.sha = "a" * 40
        self.env = {
            "GITHUB_REPOSITORY": self.repo, "GITHUB_RUN_ID": self.run_id,
            "GITHUB_SHA": self.sha, "GITHUB_REF_NAME": "main",
            "GITHUB_JOB": "publish", "GITHUB_EVENT_NAME": "push",
        }
        self.run = {
            "id": 123, "head_sha": self.sha, "head_branch": "main",
            "event": "push", "status": "in_progress", "conclusion": None,
            "head_repository": {"full_name": self.repo},
            "path": ".github/workflows/build-packages.yml",
        }
        self.plan = {"ownership": {"schema": 1}, "matrix": {"include": [
            {"id": "apk", "display_name": "Build APK (all)"},
            {"id": "ipk", "display_name": "Build IPK (all)"},
        ]}}
        self.jobs = [{"name": name, "status": "completed", "conclusion": "success"}
                     for name in ("preflight", "plan", "Build APK (all)", "Build IPK (all)")]
        self.jobs.append({"name": "Final / Publish stable", "status": "in_progress", "conclusion": None})

    def verify(self):
        def read(repo, path, *_):
            if "/jobs?" in path:
                return {"jobs": copy.deepcopy(self.jobs)}
            return copy.deepcopy(self.run)
        return direct_final.verify(self.repo, self.run_id, self.sha, env=self.env,
                                   read=read, read_plan=lambda *_: self.plan,
                                   verify_automatic=lambda *_: True)

    def test_successful_owned_matrix_succeeds_while_source_in_progress(self):
        self.assertEqual(self.verify(), self.plan)

    def test_foreign_runner_rejected(self):
        self.env["GITHUB_RUN_ID"] = "124"
        with self.assertRaises(ValueError):
            self.verify()

    def test_failed_matrix_rejected(self):
        self.jobs[2]["conclusion"] = "failure"
        with self.assertRaises(ValueError):
            self.verify()

    def test_missing_matrix_job_rejected(self):
        del self.jobs[2]
        with self.assertRaises(ValueError):
            self.verify()

    def test_duplicate_matrix_job_rejected(self):
        self.jobs.append(self.jobs[2].copy())
        with self.assertRaises(ValueError):
            self.verify()

    def test_terminal_or_wrong_source_rejected(self):
        self.run["status"] = "completed"
        self.run["conclusion"] = "success"
        with self.assertRaises(ValueError):
            self.verify()

    def test_no_ownership_rejected(self):
        del self.plan["ownership"]
        with self.assertRaises(ValueError):
            self.verify()


class WorkflowTests(unittest.TestCase):
    def test_direct_final_preserves_incremental_dispatch_for_all_batch_sizes(self):
        build = (ROOT / ".github/workflows/build-packages.yml").read_text()
        final = build.split("\n  publish-final:", 1)[1]
        self.assertIn("name: Final", final)
        self.assertIn("uses: ./.github/workflows/incremental-publish.yml", final)
        self.assertIn("direct_final: true", final)
        self.assertIn("rotate_stable: ${{ needs.build.result == 'success' }}", final)
        self.assertNotIn("final_only", build)
        dispatch = build.split("- name: Dispatch incremental package publication", 1)[1].split("\n  publish-final:", 1)[0]
        self.assertIn("if: success() && steps.uploaded.outcome == 'success' && (github.event_name == 'push' || (inputs.publish_stable == true && inputs.build_packages == ''))", dispatch)
        self.assertIn("python ci/publisher_trigger.py dispatch", dispatch)
        self.assertIn("needs: [plan, build, recovery]", final)
        self.assertIn("if: always() && github.ref_name == 'main' && needs.plan.outputs.has_builds == 'true' && needs.build.result != 'cancelled' && (github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && inputs.publish_stable == true && inputs.build_packages == ''))", final)
        recovery=build.split("\n  recovery:",1)[1].split("\n  publish-final:",1)[0]
        self.assertIn("if: always() && !cancelled() && github.repository == 'rustwrt/packages' && github.ref_name == 'main' && github.event_name == 'push' && (needs.preflight.result == 'failure' || needs.plan.result == 'failure' || needs.build.result == 'failure')",recovery)
        self.assertNotIn("needs.recovery.result", final)  # skipped/failed recovery cannot suppress partial publication
        self.assertNotIn("runs-on:", final)
        pub = (ROOT / ".github/workflows/incremental-publish.yml").read_text()
        self.assertIn("workflow_call:", pub)
        self.assertLess(pub.index("Reconcile successful source build in the final runner"),
                        pub.index("Recreate complete stable collection after final coverage"))
        self.assertNotIn("reconcile-final:", (ROOT / ".github/workflows/reconcile-build.yml").read_text())


if __name__ == "__main__":
    unittest.main()
