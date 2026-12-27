"""Native to noarch migration must retire only a complete, newer family."""
import hashlib
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]/"ci"))
import site_release
import incremental_release

class PortableMigrationTests(unittest.TestCase):
    def fixture(self, root, newer_native=False):
        old=root/"old";new=root/"new";old.mkdir();new.mkdir()
        prior={"schema":2,"packages":[],"build_id":"old","build_state":{"entries":{}}}
        expected={};records=[]
        def meta(name,fmt,arch,version,dep,old=False):
            key=f"{fmt}|{arch}|{name}"
            fields={"Package":name,"Version":version,"Architecture":("noarch" if fmt=="apk" else "all") if arch=="all" else arch,"Depends":dep}
            item={"package":name,"track":fmt+"-25","firmware":"25.12.6","format":fmt,"manager":"apk" if fmt=="apk" else "opkg",
                  "architecture":arch,"kind":"universal" if arch=="all" else "native","sdk_sha256":"sdk-"+arch,"abi_family":"25.x",
                  "fingerprint":("old:" if old else "new:")+key,"control":fields,"status":"built"}
            return key,item
        def add_old(name,fmt,arch,version,dep=""):
            k,v=meta(name,fmt,arch,version,dep,True)
            b=(k+version).encode()*30;n=site_release.normalized_package_name(v);(old/n).write_bytes(b)
            v.update(assets=[n],size=len(b),sha256=hashlib.sha256(b).hexdigest())
            prior["build_state"]["entries"][k]=v
            prior["packages"].append(site_release.manifest_entry(v,n))
        def add_new(name,fmt,version,dep):
            k,v=meta(name,fmt,"all",version,dep)
            expected[k]={a:b for a,b in v.items() if a not in ("status","control")}
            b=(k+version).encode()*30;n=site_release.normalized_package_name(v);(new/n).write_bytes(b)
            records.append({**v,"state_key":k,"name":name,"published_architecture":"all","asset":n,
                            "size":len(b),"sha256":hashlib.sha256(b).hexdigest(),"original_filename":n,"abi_key":"all"})
        for fmt in ("apk","ipk"):
            for a in ("x86_64","mipsel_24kc"):
                add_old("sponsorblocktv",fmt,a,"0.2.0-r7" if newer_native else "0.2.0-r5")
            add_old("luci-app-sponsorblocktv",fmt,"all","0.2.0-r11","sponsorblocktv")
            add_old("luci-i18n-sponsorblocktv-vi",fmt,"all","0.2.0-r11","luci-app-sponsorblocktv")
            add_old("warp",fmt,"all","0.2.2-r2")
            add_new("sponsorblocktv",fmt,"0.2.0-r6","")
            add_new("luci-app-sponsorblocktv",fmt,"0.2.0-r12","sponsorblocktv")
            add_new("luci-i18n-sponsorblocktv-vi",fmt,"0.2.0-r12","luci-app-sponsorblocktv")
        return old,new,prior,{"expected":expected},records
    def compose(self,root,partial=False,newer=False):
        old,new,prior,plan,records=self.fixture(root,newer)
        if partial: records=[r for r in records if not (r["format"]=="ipk" and r["name"]=="luci-i18n-sponsorblocktv-vi")]
        with patch.object(incremental_release,"verify_record",side_effect=lambda record,assets:record):
            result,_=site_release.produce(prior,old,{"records":records},new,plan,root/"out","new")
        return prior,result
    def test_complete_migration_retires_native_only(self):
        with tempfile.TemporaryDirectory() as d:
            old,result=self.compose(pathlib.Path(d))
            e=result["build_state"]["entries"]; self.assertEqual(len(e),8)
            self.assertEqual({v["architecture"] for v in e.values() if v["package"]=="sponsorblocktv"},{"all"})
            self.assertEqual([v for v in e.values() if v["package"]=="warp"],
                             [v for v in old["build_state"]["entries"].values() if v["package"]=="warp"])
            self.assertEqual(len(list((pathlib.Path(d)/"out").glob("*.ipk"))),4)
    def test_partial_format_keeps_entire_old_group(self):
        with tempfile.TemporaryDirectory() as d:
            old,result=self.compose(pathlib.Path(d),partial=True)
            e=result["build_state"]["entries"]
            self.assertEqual({v["architecture"] for v in e.values() if v["package"]=="sponsorblocktv" and v["format"]=="ipk"},{"x86_64","mipsel_24kc"})
            self.assertEqual({v["architecture"] for v in e.values() if v["package"]=="sponsorblocktv" and v["format"]=="apk"},{"all"})
            self.assertEqual(e["ipk|all|luci-app-sponsorblocktv"]["control"]["Version"],"0.2.0-r11")
    def test_newer_native_never_retired(self):
        with tempfile.TemporaryDirectory() as d:
            old,result=self.compose(pathlib.Path(d),newer=True)
            self.assertEqual(result["build_state"]["entries"],old["build_state"]["entries"])

if __name__=="__main__": unittest.main()
