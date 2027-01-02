import copy
import io
import json
from pathlib import Path
import sys
import unittest
import zipfile

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"ci"))
from sbtv_package_parity import NAMES
from sbtv_parity_ci import artifact_record,built_records,exact_plan,open_zip,sha

def make_plan():
    out=[]
    for fmt in ("ipk","apk"):
        e={"id":fmt+"-25-25.12.6-mips64_octeonplus-80672030b3","format":fmt,"packages":[{"name":n,"published_architecture":"all","fingerprint":"1"*64} for n in NAMES]}
        out.append({"id":"sdk-"+e["id"],"entries":[e]})
    return {"matrix":{"include":out}}

def make_zip(entry,extra=False,modified=False):
    fmt=entry["format"];prefix="001-"+entry["id"]+"/";built=[]
    mem=io.BytesIO()
    with zipfile.ZipFile(mem,"w") as z:
        for p in entry["packages"]:
            name=p["name"]+"."+fmt;data=b"actual package bytes"
            built.append({**p,"asset":name,"size":len(data),"sha256":sha(data)})
            z.writestr(prefix+"packages/"+name,b"tampered" if modified else data)
        if extra:z.writestr(prefix+"packages/extra."+fmt,b"extra")
        z.writestr(prefix+"result.json",json.dumps({"entry":{k:v for k,v in entry.items() if k!="packages"},"built":built,"unsupported":[]}))
    return mem.getvalue()

class ExactSBTVArtifactParity(unittest.TestCase):
    def test_exact_plan_both_formats(self):
        plan=make_plan();entries=exact_plan(plan)
        for fmt,(_,entry) in entries.items():
            data=make_zip(entry)
            with open_zip(data,"sha256:"+sha(data)) as z:
                self.assertEqual(len(built_records(z,entry)),3)
    def test_missing_extra_wrong_arch_and_modified_payload(self):
        plan=make_plan();plan["matrix"]["include"].pop()
        with self.assertRaises(ValueError):exact_plan(plan)
        for key,val in (("published_architecture","x86_64"),("name","other")):
            plan=make_plan();plan["matrix"]["include"][0]["entries"][0]["packages"][0][key]=val
            with self.assertRaises(ValueError):exact_plan(plan)
        entry=exact_plan(make_plan())["apk"][1]
        for data in (make_zip(entry,extra=True),make_zip(entry,modified=True)):
            with open_zip(data,"sha256:"+sha(data)) as z:
                with self.assertRaises(ValueError):built_records(z,entry)
        data=make_zip(entry)
        with self.assertRaises(ValueError):open_zip(data,"sha256:"+"0"*64)
    def test_exact_dotted_sdk_id_and_unsafe_segments(self):
        self.assertEqual(exact_plan(make_plan())["apk"][1]["id"],"apk-25-25.12.6-mips64_octeonplus-80672030b3")
        for bad in ("../entry","entry/other","entry..other",".entry","entry.","entry\\other","entry:other"):
            for field in ("shard","entry"):
                plan=make_plan()
                target=plan["matrix"]["include"][0] if field=="shard" else plan["matrix"]["include"][0]["entries"][0]
                target["id"]=bad
                with self.assertRaises(ValueError):exact_plan(plan)

    def test_wrong_artifact_identity(self):
        a={"name":"wanted","id":5,"expired":False,"digest":"sha256:"+"1"*64,"size_in_bytes":12,"workflow_run":{"id":9,"head_sha":"a"*40}}
        self.assertEqual(artifact_record([a],"wanted",9,"a"*40)["id"],5)
        for items,run,source in (([a,a],9,"a"*40),([a],8,"a"*40),([a],9,"b"*40)):
            with self.assertRaises(ValueError):artifact_record(items,"wanted",run,source)
