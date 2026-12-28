"""Deterministic release rotation and rollback; no GitHub network/mutation."""
import contextlib
import hashlib
import io
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "ci"))
from rotate_stable import Github, REPO, rotate, verify_inventory

OLD = "a" * 40
NEW = "b" * 40


class Fake:
    def __init__(self, directory, fail=None):
        self.refs = {"stable": OLD}
        self.releases = {1: {"id":1, "tag_name":"stable", "draft":False,
                             "prerelease":False, "immutable":False, "body":"old"}}
        self.items = {1: {p.name:self.asset(p) for p in directory.iterdir()}}
        self.fail = fail
        self.log = []

    def asset(self, f):
        return {"name":f.name, "state":"uploaded", "size":f.stat().st_size,
                "digest":"sha256:"+hashlib.sha256(f.read_bytes()).hexdigest()}

    def maybe(self, action):
        self.log.append(action)
        if self.fail == action:
            self.fail = None
            raise RuntimeError("injected " + action)

    def by_tag(self, tag):
        return next((dict(r) for r in self.releases.values() if r["tag_name"]==tag and not r["draft"]),None)

    def release(self, rid): return dict(self.releases[rid])
    def ref(self, tag): return self.refs.get(tag)
    def create_ref(self, tag, sha):
        self.maybe("create:"+tag)
        assert tag not in self.refs
        self.refs[tag]=sha
    def delete_ref(self, tag, sha):
        self.maybe("delete-ref:"+tag)
        assert self.refs[tag]==sha
        del self.refs[tag]
    def create_draft(self, tag, sha, title, body):
        self.maybe("draft")
        self.releases[2]={"id":2,"tag_name":tag,"draft":True,"prerelease":False,"body":body}
        self.items[2]={}
        return self.release(2)
    def upload(self, rid, p):
        self.maybe("upload:"+p.name)
        self.items[rid][p.name]=self.asset(p)
    def inventory(self, rid):
        self.maybe("inventory:"+str(rid))
        return dict(self.items[rid])
    def patch(self, rid, fields):
        self.maybe("patch:"+str(rid)+":"+fields["tag_name"])
        self.releases[rid].update(fields)
    def delete_release(self, rid, tag):
        self.maybe("delete-release:"+str(rid))
        assert self.releases[rid]["tag_name"]==tag and tag!="stable"
        del self.releases[rid]
        del self.items[rid]


class RotationTests(unittest.TestCase):
    def setUp(self):
        # Failure injection emits production workflow commands. Capture them
        # inside the fixture so GitHub does not turn mock failures into annotations.
        self.output = io.StringIO()
        self.enterContext(contextlib.redirect_stdout(self.output))
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.p=pathlib.Path(self.tmp.name)
        for name, value in [("old.ipk",b"old"),("new.apk",b"new"),
                            ("package-feed.json",b"manifest")]:
            (self.p/name).write_bytes(value)

    def execute(self, fake, check=lambda:None):
        return rotate(fake,self.p,fake.by_tag("stable"),OLD,NEW,"10","20",check)

    def restored(self, fake):
        self.assertEqual(fake.refs,{"stable":OLD})
        self.assertEqual(set(fake.releases),{1})
        self.assertEqual(fake.by_tag("stable")["id"],1)
        verify_inventory(fake,1,self.p)

    def test_complete_reupload_and_single_stable(self):
        f=Fake(self.p)
        self.assertTrue(self.execute(f))
        self.assertEqual(f.refs,{"stable":NEW})
        self.assertEqual(set(f.releases),{2})
        self.assertEqual(f.by_tag("stable")["id"],2)
        verify_inventory(f,2,self.p)
        self.assertLess(f.log.index("upload:package-feed.json"),f.log.index("delete-ref:stable"))
        self.assertLess(f.log.index("patch:2:stable"),f.log.index("delete-release:1"))

    def test_upload_failure_leaves_original_stable(self):
        f=Fake(self.p,"upload:new.apk")
        with self.assertRaises(RuntimeError): self.execute(f)
        self.restored(f)
        self.assertNotIn("delete-ref:stable",f.log)

    def test_changed_source_aborts_before_cutover(self):
        f=Fake(self.p)
        def check():raise RuntimeError("newer commit")
        with self.assertRaises(RuntimeError): self.execute(f,check)
        self.restored(f)
        self.assertNotIn("delete-ref:stable",f.log)

    def test_move_old_failure_restores(self):
        f=Fake(self.p,"patch:1:stable-rollback-10-20")
        with self.assertRaises(RuntimeError): self.execute(f)
        self.restored(f)
        self.assertIn('::warning::Stable switch failed; restoring previous verified collection', self.output.getvalue())

    def test_tag_creation_failure_restores(self):
        f=Fake(self.p,"create:stable")
        with self.assertRaises(RuntimeError): self.execute(f)
        self.restored(f)

    def test_publish_failure_restores(self):
        f=Fake(self.p,"patch:2:stable")
        with self.assertRaises(RuntimeError): self.execute(f)
        self.restored(f)

    def test_cleanup_failure_preserves_new_stable(self):
        f=Fake(self.p,"delete-release:1")
        with self.assertRaises(RuntimeError): self.execute(f)
        self.assertEqual(f.by_tag("stable")["id"],2)
        self.assertEqual(f.ref("stable"),NEW)
        self.assertIn('::error::New stable verified; temporary cleanup incomplete', self.output.getvalue())
        verify_inventory(f,2,self.p)

    def test_missing_hash_fails_closed_before_staging(self):
        f=Fake(self.p)
        f.items[1]["old.ipk"]["digest"]=None
        with self.assertRaises(RuntimeError): self.execute(f)
        self.assertNotIn("draft",f.log)

    def test_idempotent_source_run(self):
        f=Fake(self.p)
        self.execute(f)
        marker=f.by_tag("stable")
        self.assertFalse(rotate(f,self.p,marker,NEW,NEW,"10","21",lambda:None))
        self.assertEqual(set(f.releases),{2})


class RefConvergenceTests(unittest.TestCase):
    def test_delete_poll_does_not_repeat_mutation(self):
        api = Github(REPO)
        with patch.object(api, "ref", side_effect=[OLD, OLD, OLD, None]), patch.object(api, "api") as write, patch("rotate_stable.time.sleep") as sleep:
            api.delete_ref("stable", OLD)
        write.assert_called_once_with("git/refs/tags/stable", "DELETE")
        self.assertEqual(sleep.call_count, 2)

    def test_create_poll_does_not_repeat_mutation(self):
        api = Github(REPO)
        with patch.object(api, "ref", side_effect=[None, None, NEW]), patch.object(api, "api") as write, patch("rotate_stable.time.sleep") as sleep:
            api.create_ref("stable", NEW)
        write.assert_called_once_with("git/refs", "POST", {"ref": "refs/tags/stable", "sha": NEW})
        self.assertEqual(sleep.call_count, 1)

    def test_delete_conflict_fails_without_second_mutation(self):
        api = Github(REPO)
        with patch.object(api, "ref", side_effect=[OLD, NEW]), patch.object(api, "api") as write, patch("rotate_stable.time.sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "unexpectedly"):
                api.delete_ref("stable", OLD)
        write.assert_called_once_with("git/refs/tags/stable", "DELETE")
        sleep.assert_not_called()

    def test_delete_timeout_fails_closed(self):
        api = Github(REPO)
        with patch.object(api, "ref", return_value=OLD), patch.object(api, "api") as write, patch("rotate_stable.time.sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "deadline"):
                api.delete_ref("stable", OLD)
        write.assert_called_once_with("git/refs/tags/stable", "DELETE")
        self.assertEqual(sleep.call_count, 9)

    def test_create_conflict_fails_without_second_mutation(self):
        api = Github(REPO)
        with patch.object(api, "ref", side_effect=[None, OLD]), patch.object(api, "api") as write, patch("rotate_stable.time.sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "unexpectedly"):
                api.create_ref("stable", NEW)
        write.assert_called_once()
        sleep.assert_not_called()
