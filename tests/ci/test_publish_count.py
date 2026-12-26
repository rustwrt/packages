"""Publication title counts only newly admitted verified output identities."""
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import publish_count
import detect_changes
import discover_packages


class PublishCountTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.before = Path(self.temp.name)/"before"; self.before.mkdir()
        self.after = Path(self.temp.name)/"after"; self.after.mkdir()

    def manifest(self, directory, records):
        rows=[];state={}
        for key,name,payload,fp in records:
            digest=hashlib.sha256(payload).hexdigest()
            (directory/name).write_bytes(payload)
            row={"name":name,"size":len(payload),"sha256":digest}
            rows.append(row);state[key]={"status":"built","assets":[name],"fingerprint":fp,
                                        "size":len(payload),"sha256":digest}
        (directory/"package-feed.json").write_text(json.dumps({"packages":rows,"build_state":{"entries":state}}))
        return [{"state_key":key,**{k:v for k,v in item.items() if k not in ("status","assets")}}
                for key,item in state.items()]

    def test_new_six_and_reused_74(self):
        old=[(f"k{i}",f"pkg{i}.ipk",b"old"+str(i).encode(),"old") for i in range(80)]
        new=old[:74]+[(f"k{i}",f"pkg{i}-new.ipk",b"new"+str(i).encode(),"new") for i in range(74,80)]
        self.manifest(self.before,old);records=self.manifest(self.after,new)
        count=publish_count.count_new_verified_outputs(self.before,self.after,{"records":records})
        self.assertEqual(count,6);self.assertEqual(publish_count.publish_title(count),"Publish stable · 6 packages")

    def test_reuse_only_and_partial_build(self):
        self.manifest(self.before,[("base","base.ipk",b"base","old")])
        records=self.manifest(self.after,[("base","base.ipk",b"base","new"),("a","a.ipk",b"a","a"),("b","b.ipk",b"b","b")])
        self.assertEqual(publish_count.count_new_verified_outputs(self.before,self.after,{"records":records[:1]}),0)
        self.assertEqual(publish_count.count_new_verified_outputs(self.before,self.after,{"records":records[1:2]}),1)
        self.assertEqual(publish_count.publish_title(1),"Publish stable · 1 package")
        self.assertEqual(publish_count.publish_title(0),"Publish stable · 0 packages")

    def test_pending_rejected_unsupported_and_duplicate_not_counted(self):
        self.manifest(self.before,[("base","base.ipk",b"base","old")])
        rec=self.manifest(self.after,[("base","base.ipk",b"base","old"),("a","a.apk",b"a","new")])
        rejected={**rec[0],"fingerprint":"unsafe","sha256":"bad"}
        pending={**rec[1],"state_key":"pending"}
        self.assertEqual(publish_count.count_new_verified_outputs(self.before,self.after,
            {"records":[rec[1],rec[1],rejected,pending]}),1)

    def test_legacy_filename_migration_not_new_build_output(self):
        self.manifest(self.before,[("a","legacy-a.ipk",b"a","same")])
        rec=self.manifest(self.after,[("a","a.ipk",b"a","same")])
        self.assertEqual(publish_count.count_new_verified_outputs(self.before,self.after,{"records":rec}),0)

    def test_stale_missing_old_asset_repaired_is_new_binary(self):
        self.manifest(self.before,[("a","a.ipk",b"a","same")])
        self.before.joinpath("a.ipk").unlink()
        rec=self.manifest(self.after,[("a","a.ipk",b"a","same")])
        self.assertEqual(publish_count.count_new_verified_outputs(self.before,self.after,{"records":rec}),1)

    def test_invalid_staged_bytes_fail_closed(self):
        self.manifest(self.before,[])
        rec=self.manifest(self.after,[("a","a.ipk",b"a","new")])
        self.after.joinpath("a.ipk").write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError,"prepared binary"):
            publish_count.count_new_verified_outputs(self.before,self.after,{"records":rec})

    def test_dynamic_step_title_only_static_job_and_no_new_inputs(self):
        text=(ROOT/".github/workflows/incremental-publish.yml").read_text()
        self.assertIn("    name: Publish stable\n",text)
        self.assertIn("- name: ${{ steps.publish_count.outputs.title || 'Publish stable' }}",text)
        self.assertIn("continue-on-error: true",text)
        self.assertIn("if: steps.prepare.outputs.has_update == 'true'",text)
        self.assertIn("--expected-manifest-sha",text)
        self.assertIn("cancel-in-progress: false",text)
        self.assertIn("$GITHUB_STEP_SUMMARY",text)
        self.assertNotIn("inputs.package_count",text)

    def test_title_change_non_global(self):
        changes=detect_changes.resolve(["ci/publish_count.py",".github/workflows/incremental-publish.yml",
            "tests/ci/test_publish_count.py"],discover_packages.discover(ROOT))
        self.assertFalse(changes["global_change"]);self.assertEqual(changes["packages"],[])


if __name__=="__main__":
    unittest.main()
