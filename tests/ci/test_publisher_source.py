"""Exact workflow identity gate, independent of commit-derived display names."""
import copy
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import publisher_source as source
import detect_changes
import discover_packages


class PublisherSourceTests(unittest.TestCase):
    def setUp(self):
        self.sha = "e" * 40
        self.run = dict(id=123, workflow_id=456, name="Show only confirmed SponsorBlockTV connection states",
                        path=source.WORKFLOW, head_sha=self.sha, head_branch="main", event="push",
                        repository={"full_name": source.REPO}, head_repository={"full_name": source.REPO},
                        status="in_progress")
        self.workflow = dict(id=456, path=source.WORKFLOW)
        self.calls = []

    def fetch(self, path, deadline, *, limit):
        self.calls.append(path)
        return json.dumps({
            f"repos/{source.REPO}/actions/runs/123": self.run,
            f"repos/{source.REPO}/actions/workflows/build-packages.yml": self.workflow,
        }[path]).encode()

    def verify(self):
        return source.verify(source.REPO, "123", self.sha, self.fetch)

    def test_commit_title_and_manual_recovery_supported(self):
        self.verify()
        self.assertEqual(len(self.calls), 2)
        self.run.update(name="Recover build 789", event="workflow_dispatch", path=source.WORKFLOW+"@refs/heads/main")
        self.verify()

    def test_wrong_or_missing_identity_refused_even_with_old_name(self):
        original = copy.deepcopy(self.run)
        for key, invalid in (
            ("workflow_id", 789), ("workflow_id", None), ("workflow_id", "456"),
            ("path", ".github/workflows/other.yml"), ("path", source.WORKFLOW+"@refs/heads/feature"),
            ("id", 124), ("head_sha", "a"*40), ("head_branch", "feature"),
            ("repository", {"full_name":"other/repo"}), ("head_repository", {"full_name":"other/repo"}),
            ("event", "pull_request"), ("head_repository", None),
        ):
            with self.subTest(key=key, invalid=invalid):
                self.run = copy.deepcopy(original)
                self.run.update(name="Build RustWRT packages")
                self.run[key] = invalid
                with self.assertRaises(ValueError):
                    self.verify()

    def test_workflow_descriptor_wrong_path_or_id_refused(self):
        for value in (dict(id=789, path=source.WORKFLOW), dict(id=456, path="other.yml"),
                      dict(id=True, path=source.WORKFLOW), dict(path=source.WORKFLOW)):
            self.workflow = value
            with self.assertRaises(ValueError):
                self.verify()

    def test_invalid_arguments_no_api(self):
        for repo, rid, sha in (("other/repo","123",self.sha), (source.REPO,"../123",self.sha),
                               (source.REPO,"123","main")):
            with self.assertRaises(ValueError):
                source.verify(repo,rid,sha,self.fetch)
        self.assertFalse(self.calls)

    def test_api_failure_never_accepted(self):
        def fail(*args, **kwargs):
            raise TimeoutError("unavailable")
        with self.assertRaises(TimeoutError):
            source.verify(source.REPO, "123", self.sha, fail)

    def test_workflow_keeps_ancestry_and_admission_before_download(self):
        text = (ROOT/".github/workflows/incremental-publish.yml").read_text()
        self.assertLess(text.index("git merge-base --is-ancestor"), text.index("ci/publisher_source.py"))
        self.assertLess(text.index("ci/publisher_source.py"), text.index("actions/download-artifact@"))
        self.assertNotIn("--jq .name", text)
        self.assertIn("ci/release_scope.py", text)
        result = detect_changes.resolve(["ci/publisher_source.py",".github/workflows/incremental-publish.yml",
                                          "tests/ci/test_publisher_source.py"], discover_packages.discover(ROOT))
        self.assertFalse(result["global_change"])
        self.assertEqual(result["packages"], [])


if __name__ == "__main__":
    unittest.main()
