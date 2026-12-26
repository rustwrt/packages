"""Timing evidence binds log artifact proof, plan root identities and payload bytes."""
import copy
import hashlib
import io
import json
import sys
import unittest
from unittest.mock import patch
import zipfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"ci"))
from collect_budget_history import parse_log, verified_entry_results, paged


class HistoryEvidence(unittest.TestCase):
    def test_log_records_only_exact_proof_and_timings(self):
        log=parse_log([
            "2026-12-26T00:00:00Z ##[group]SDK entry 1/1: test-id\n",
            "foo Artifact package-test successfully finalized. Artifact ID 123\n",
            "foo Artifact package-test has been successfully uploaded! Final size is 5 bytes. Artifact ID is 123\n",
            "foo Cache restored from key: rustwrt-cargo-v2-Linux-example\n",
            "foo Cache not found for input keys: rustwrt-build-v2-Linux-example\n",
            "foo time: package/feeds/packages/rust/host-compile#300.1#2.0#121.2\n",
            "foo Finished `release` profile [optimized] target(s) in 33.34s\n",
            "foo Reused 1 verified-by-digest packages for test-id\n"])
        self.assertEqual(log["entries"],[[1,1,"test-id"]])
        self.assertEqual(log["uploads"],[["package-test",123]])
        self.assertEqual(log["cache_hit_classes"],["cargo"])
        self.assertEqual(log["cache_miss_classes"],["build"])
        self.assertEqual(log["timed"],[{"task":"package/feeds/packages/rust/host-compile","wall_seconds":121.2}])
        self.assertEqual(log["cargo_release_seconds"],[33.34])
        self.assertTrue(log["completed_reuse"])

    def test_exact_archive_and_reject_corruption_or_missing_target(self):
        payload=b"test package bytes"*20
        selected={"name":"example","state_key":"id","fingerprint":"a"*64,"published_architecture":"all"}
        entry={"id":"test-id","format":"ipk","packages":[selected],"kmod_policy":"baseline-v1"}
        shard={"id":"test-shard","entries":[entry]}
        plan={"expected":{"id":{"fingerprint":"a"*64}}}
        asset={**selected,"size":len(payload),"sha256":hashlib.sha256(payload).hexdigest(),
               "asset":"example.ipk","control":{"Package":"example","Architecture":"all"},
               "build_optimization":{"policy":"baseline-v1","status":"baseline"}}
        result={"entry":{k:v for k,v in entry.items() if k!="packages"},"built":[asset],
                "unsupported":[],"kmod_optimization":{"policy":"baseline-v1","status":"baseline"}}
        summary={"id":"test-shard","entries":[{"id":"test-id","built":1,"unsupported":0}]}
        def archive(r=result, binary=payload):
            b=io.BytesIO()
            with zipfile.ZipFile(b,"w") as z:
                z.writestr("shard-result.json",json.dumps(summary))
                z.writestr("001-test-id/result.json",json.dumps(r))
                z.writestr("001-test-id/packages/example.ipk",binary)
            return zipfile.ZipFile(b)
        proof=verified_entry_results(archive(),shard,plan)
        self.assertEqual(proof["test-id"],{"kmod_policy":"baseline-v1","kmod_status":"baseline","complete_config_baseline":True})
        with self.assertRaisesRegex(ValueError,"bytes/metadata"):
            verified_entry_results(archive(binary=b"bad"),shard,plan)
        wrong=copy.deepcopy(result);wrong["built"][0]["fingerprint"]="b"*64
        with self.assertRaisesRegex(ValueError,"fingerprint"):
            verified_entry_results(archive(wrong),shard,plan)
        missing=copy.deepcopy(result);missing["built"]=[]
        with self.assertRaisesRegex(ValueError,"incomplete"):
            verified_entry_results(archive(missing),shard,plan)

    def test_pagination_rejects_drift_and_duplicate_artifacts(self):
        first={"total_count":101,"artifacts":[{"id":i+1,"name":f"n{i}"} for i in range(100)]}
        for second in (
            {"total_count":102,"artifacts":[{"id":101,"name":"new"}]},
            {"total_count":101,"artifacts":[{"id":1,"name":"new"}]},
            {"total_count":101,"artifacts":[{"id":101,"name":"n0"}]},
            {"total_count":101,"artifacts":[]},
        ):
            with patch("collect_budget_history.api",side_effect=[first,second]):
                with self.assertRaises(ValueError):
                    paged("test","artifacts")
        with patch("collect_budget_history.api",side_effect=[first,{"total_count":101,"artifacts":[{"id":101,"name":"new"}]}]):
            self.assertEqual(len(paged("test","artifacts")),101)
