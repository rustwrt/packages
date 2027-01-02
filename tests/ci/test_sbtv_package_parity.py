import copy
from pathlib import Path
import sys
import unittest

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"ci"))
from sbtv_package_parity import NAMES, MAINTAINER, recipe_expectations, compare, validate_record
EXPECTED=recipe_expectations(ROOT)

def fixtures(fmt):
    out=[]
    for i,name in enumerate(NAMES):
        fields={"Package":name,"Version":EXPECTED[name][0],"Architecture":"all" if fmt=="ipk" else "noarch","License":"GPL-3.0-or-later","Maintainer":MAINTAINER,"Description":"Test package"}
        deps=["libc"]
        if EXPECTED[name][1]:
            target,ver=EXPECTED[name][1]
            deps.append(f"{target} (>= {ver})" if fmt=="ipk" else f"{target}>={ver}")
        if fmt=="ipk":
            fields["Conflicts"]=", ".join(NAMES[name])
        else:
            deps.extend("!"+x for x in NAMES[name])
        fields["Depends"]=", ".join(deps)
        payload={"usr/sbin/demo":dict(sha256="a"*64,size=123,mode=0o755,root_owned=True)}
        if fmt=="apk":
            payload["lib/apk/packages/"+name+".list"]=dict(sha256="b"*64,size=31,mode=0o644,root_owned=True)
        out.append({"name":name,"control":fields,"payload_manifest":payload,"payload_files":sorted(payload)})
    return out

class SponsorBlockPackageParity(unittest.TestCase):
    def test_exact_native_format_semantics(self):
        self.assertEqual(compare(fixtures("ipk"),fixtures("apk"),EXPECTED),{name:1 for name in NAMES})
    def test_refuse_duplicate_or_missing_versioned_dependency(self):
        p=fixtures("ipk")[1];p["control"]["Depends"]+=", sponsorblocktv"
        with self.assertRaises(ValueError):validate_record(p,"ipk",EXPECTED)
        p=fixtures("apk")[1];p["control"]["Depends"]=p["control"]["Depends"].replace(">="+EXPECTED[p["name"]][1][1],"")
        with self.assertRaises(ValueError):validate_record(p,"apk",EXPECTED)
    def test_refuse_missing_native_conflict(self):
        p=fixtures("apk")[0];p["control"]["Depends"]="libc, !sponsorblock"
        with self.assertRaises(ValueError):validate_record(p,"apk",EXPECTED)
    def test_refuse_wrong_encoding_mode_payload_and_extra_native_list(self):
        for key,val in [("mode",0o777),("sha256","c"*64),("root_owned",False)]:
            ip,ap=fixtures("ipk"),fixtures("apk")
            ap[0]["payload_manifest"]["usr/sbin/demo"][key]=val
            with self.assertRaises(ValueError):compare(ip,ap,EXPECTED)
        p=fixtures("ipk")[0];p["control"]["Maintainer"]="Wrong"
        with self.assertRaises(ValueError):validate_record(p,"ipk",EXPECTED)
        p=fixtures("apk")[0];k="lib/apk/packages/unexpected.list";p["payload_manifest"][k]=copy.deepcopy(p["payload_manifest"]["usr/sbin/demo"]);p["payload_files"].append(k)
        with self.assertRaises(ValueError):validate_record(p,"apk",EXPECTED)

    def test_future_minimum_is_derived_from_recipe(self):
        import tempfile
        from sbtv_package_parity import RECIPE_PATHS
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            for name,path in RECIPE_PATHS.items():
                dest=root/path
                dest.parent.mkdir(parents=True,exist_ok=True)
                source=(ROOT/path).read_text(encoding="utf-8")
                if name=="luci-app-sponsorblocktv":
                    source=source.replace("EXTRA_DEPENDS:=sponsorblocktv (>="+EXPECTED[name][1][1]+")",
                                          "EXTRA_DEPENDS:=sponsorblocktv (>=1.0.0-r999)")
                dest.write_text(source,encoding="utf-8")
                if name=="sponsorblocktv":
                    dest.with_name("VERSION").write_bytes((ROOT/path).with_name("VERSION").read_bytes())
            future=recipe_expectations(root)
            self.assertEqual(future["luci-app-sponsorblocktv"][1],("sponsorblocktv","1.0.0-r999"))
            with self.assertRaises(ValueError): validate_record(fixtures("apk")[1],"apk",future)

    def test_publication_defers_only_sbtv_without_complete_fresh_pair(self):
        from publication_freshness import gate_sbtv_publication
        rows=[{**r,"format":fmt,"state_key":fmt+"|"+r["name"],"abi_assembly":"split"} for fmt in ("ipk","apk") for r in fixtures(fmt)]
        warp={"name":"warp"}
        admitted=gate_sbtv_publication({},{"records":rows+[warp]},ROOT)
        self.assertEqual(admitted["records"],rows+[warp])
        self.assertEqual(len(admitted["sbtv_native_parity"]),6)
        self.assertEqual(gate_sbtv_publication({},{"records":rows[:-1]+[warp]},ROOT)["records"],[warp])
        broken=copy.deepcopy(rows)
        broken[-1]["payload_manifest"]["usr/sbin/demo"]["sha256"]="e"*64
        self.assertEqual(gate_sbtv_publication({},{"records":broken+[warp]},ROOT)["records"],[warp])
        self.assertEqual(gate_sbtv_publication({"changed":{"release_packages":["warp","sponsorblocktv"]}},{"records":broken+[warp]},ROOT)["records"],[])
