"""Source-run candidate titles stay bounded, verified and non-authoritative."""
import hashlib
import io
import json
import sys
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import candidate_count


def zipped(files):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for name,data in files.items():
            archive.writestr(name, data)
    return output.getvalue()


def specimen(count=3, unsupported=()):
    entries=[];expected={};archives={}
    for fmt in ("apk","ipk"):
        meta={"id":fmt,"format":fmt,"sdk_sha256":"a"*64,"sdk_id":"test",
              "firmware":"25.12.6","track":fmt+"-25","sdk_mode":"standard" if fmt=="apk" else "kwrt-opkg",
              "architecture":"aarch64_generic"}
        planned=[];built=[];unsupported_records=[];files={}
        for i in range(count):
            key=f"{fmt}|sample{i}"
            p={"state_key":key,"fingerprint":key,"name":f"sample{i}","published_architecture":"all"}
            planned.append(p);expected[key]={"fingerprint":key}
            data=key.encode();asset=f"sample{i}.{fmt}"
            record={**p,"asset":asset,"size":len(data),"sha256":hashlib.sha256(data).hexdigest()}
            if key in unsupported:
                unsupported_records.append(record)
            else:
                built.append(record);files[f"001-{fmt}/packages/{asset}"]=data
        files[f"001-{fmt}/result.json"]=json.dumps({"schema":1,"entry":meta,"built":built,"unsupported":unsupported_records})
        archives["package-"+fmt]=zipped(files);entries.append({"id":fmt,"entries":[{**meta,"packages":planned}]})
    return {"expected":expected,"reused":{},"matrix":{"include":entries}},archives


class CandidateCountTests(unittest.TestCase):
    def test_full_partial_and_unsupported(self):
        plan,packages=specimen()
        self.assertEqual(len(candidate_count.candidate_keys(plan,packages)),6)
        self.assertEqual(len(candidate_count.candidate_keys(plan,{"package-apk":packages["package-apk"]})),3)
        self.assertEqual(len(candidate_count.candidate_keys(plan,{})),0)
        plan,packages=specimen(1,unsupported={"ipk|sample0"})
        self.assertEqual(len(candidate_count.candidate_keys(plan,packages)),1)

    def test_payload_and_fingerprint_mismatch_not_counted(self):
        plan,packages=specimen(1)
        with zipfile.ZipFile(io.BytesIO(packages["package-apk"])) as z:
            members={name:z.read(name) for name in z.namelist()}
        members["001-apk/packages/sample0.apk"]=b"tampered"
        with self.assertRaises(ValueError):
            candidate_count.candidate_keys(plan,{"package-apk":zipped(members)})
        plan,packages=specimen(1)
        plan["expected"]["apk|sample0"]["fingerprint"]="invalid"
        with self.assertRaises(ValueError):
            candidate_count.candidate_keys(plan,packages)

    def test_reused_or_unplanned_result_rejected(self):
        plan,packages=specimen(1)
        plan["reused"]["apk|sample0"]={}
        with self.assertRaises(ValueError):
            candidate_count.candidate_keys(plan,packages)
        plan,packages=specimen(1)
        with self.assertRaises(KeyError):
            candidate_count.candidate_keys(plan,{"package-unknown":packages["package-apk"]})

    def test_authentic_metadata_and_digest_bound(self):
        plan,packages=specimen(1)
        packages["build-plan-123"]=zipped({"plan.json":json.dumps(plan)})
        ids={i+1:data for i,data in enumerate(packages.values())}
        metadata=[{"name":name,"id":i+1,"expired":False,"size_in_bytes":len(data),
                   "digest":"sha256:"+hashlib.sha256(data).hexdigest()} for i,(name,data) in enumerate(packages.items())]
        calls=[]
        def fetch(path,deadline,limit):
            calls.append(path)
            if "actions/runs/" in path:return json.dumps({"artifacts":metadata}).encode()
            return ids[int(path.split("/")[-2])]
        self.assertEqual(candidate_count.count_candidates("test/repo","123",fetch),2)
        metadata[0]["digest"]="sha256:"+"0"*64
        with self.assertRaises(ValueError):
            candidate_count.count_candidates("test/repo","123",fetch)
        metadata[0]["size_in_bytes"]=candidate_count.MAX_ZIP_BYTES+1
        calls.clear()
        self.assertEqual(candidate_count.count_candidates("test/repo","123",fetch),0)
        self.assertEqual(len(calls),1)

    def test_exact_triggering_shard_and_plan_ordinal(self):
        plan, packages = specimen(3)
        plan["matrix"]["include"].reverse()
        packages["build-plan-123"] = zipped({"plan.json": json.dumps(plan)})
        ids = {i+1:data for i,data in enumerate(packages.values())}
        metadata = [{"name":name,"id":i+1,"expired":False,"size_in_bytes":len(data),
                     "digest":"sha256:"+hashlib.sha256(data).hexdigest()}
                    for i,(name,data) in enumerate(packages.items())]
        calls = []
        def fetch(path, deadline, limit):
            calls.append(path)
            if "actions/runs/" in path:
                return json.dumps({"artifacts":metadata}).encode()
            return ids[int(path.split("/")[-2])]
        self.assertEqual(candidate_count.candidate_snapshot("test/repo","123",fetch,shard_id="ipk"),(3,2,2))
        self.assertFalse(any(path.endswith("/1/zip") for path in calls))
        self.assertEqual(candidate_count.candidate_snapshot("test/repo","123",fetch,shard_id="apk"),(3,1,2))
        self.assertEqual(candidate_count.candidate_snapshot("test/repo","123",fetch), (6,0,0))
        self.assertEqual(candidate_count.candidate_snapshot("test/repo","123",fetch,shard_id="unknown"),(0,0,0))
        plan["release_packages"] = ["sample0"]
        payload = zipped({"plan.json": json.dumps(plan)})
        ids[3] = payload
        metadata[2]["size_in_bytes"] = len(payload)
        metadata[2]["digest"] = "sha256:"+hashlib.sha256(payload).hexdigest()
        self.assertEqual(candidate_count.candidate_snapshot("test/repo","123",fetch), (6,0,0))
        with self.assertRaises(ValueError):
            candidate_count.candidate_snapshot("test/repo","123",fetch,shard_id="apk")

    def test_paired_job_requires_every_complete_entry(self):
        plan, packages = specimen(1)
        plan["matrix"]["include"] = [{"id":"paired","entries":[
            e for shard in plan["matrix"]["include"] for e in shard["entries"]]}]
        with self.assertRaisesRegex(ValueError,"missing completed SDK result"):
            candidate_count.candidate_keys(plan,{"package-paired":packages["package-apk"]})

    def test_empty_or_unknown_generic(self):
        def empty(*args,**kwargs):return b'{"artifacts":[]}'
        self.assertEqual(candidate_count.count_candidates("test/repo","123",empty),0)
        with self.assertRaises(ValueError):candidate_count.count_candidates("bad repo","123",empty)

    def test_streaming_stdout_stderr_and_timeout_bounds(self):
        import time
        self.assertEqual(candidate_count.read_bounded(
            [sys.executable,"-c","print('safe')"],time.monotonic()+3,64).strip(),b"safe")
        with self.assertRaises(ValueError):
            candidate_count.read_bounded([sys.executable,"-c",
                "import sys;sys.stdout.buffer.write(b'x'*8192)"],time.monotonic()+3,64)
        with self.assertRaises(ValueError):
            candidate_count.read_bounded([sys.executable,"-c",
                "import sys;sys.stderr.buffer.write(b'x'*65536)"],time.monotonic()+3,64)
        start=time.monotonic()
        with self.assertRaises(TimeoutError):
            candidate_count.read_bounded([sys.executable,"-c","import time;time.sleep(5)"],start+0.2,64)
        self.assertLess(time.monotonic()-start,2)

    def test_pagination_cap_no_download(self):
        calls=[]
        unrelated={"name":"unrelated","expired":False}
        def fetch(path,deadline,limit):
            calls.append((path,limit))
            return json.dumps({"artifacts":[unrelated]*100}).encode()
        self.assertEqual(candidate_count.count_candidates("test/repo","123",fetch),0)
        self.assertEqual(len(calls),candidate_count.MAX_PAGES)
        self.assertTrue(all("actions/runs/" in p and limit==candidate_count.MAX_METADATA_BYTES
                            for p,limit in calls))

    def test_deadline_checks_local_zip_processing(self):
        import time
        plan,packages=specimen(1)
        with self.assertRaises(TimeoutError):
            candidate_count.candidate_keys(plan,packages,time.monotonic()-1)
        with self.assertRaises(TimeoutError):
            candidate_count.safe_zip(next(iter(packages.values())),time.monotonic()-1)

    def test_workflow_title_is_optional_and_never_publish_authority(self):
        publisher=(ROOT/".github/workflows/incremental-publish.yml").read_text(encoding="utf-8")
        build=(ROOT/".github/workflows/build-packages.yml").read_text(encoding="utf-8")
        self.assertIn("candidate_count:",publisher)
        self.assertIn("type: number",publisher)
        self.assertIn("Publish stable ·",publisher)
        self.assertIn("candidate {1}",publisher)
        self.assertIn("candidate {1} [{2}/{3}]",publisher)
        self.assertIn('shard_index:', publisher)
        self.assertIn('shard_total:', publisher)
        self.assertIn('title_args=(--shard-id "$SHARD_ID")', build)
        self.assertIn('--shard-index "$shard_index"', build)
        self.assertIn('--shard-total "$shard_total"', build)
        self.assertIn('publish-final:', build)
        self.assertIn('if [[ -z "$RELEASE_PACKAGES" ]]', build)
        self.assertEqual(build.count('--run-id "$SOURCE_RUN_ID"'),3)
        self.assertIn("source_run_id: ${{ github.run_id }}",build)
        self.assertEqual(build.count('--run-id "$GITHUB_RUN_ID"'),0)
        self.assertIn('--candidate-count "$candidate_count"',build)
        self.assertIn("--expected-manifest-sha",publisher)
        self.assertIn("if: steps.prepare.outputs.has_update == 'true'",publisher)


if __name__=="__main__":
    unittest.main()
