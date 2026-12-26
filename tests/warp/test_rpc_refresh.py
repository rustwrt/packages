"""Exercise both native postinst entrypoints with isolated rpcd/ubus fixtures."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT / "net/warp/files/usr/libexec/warp-rpc-refresh"
BACKEND = ROOT / "net/warp/Makefile"
LUCI = ROOT / "luci/luci-app-warp/Makefile"

@unittest.skipUnless(os.name == "posix", "requires POSIX shell")
class RpcRefreshTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="warp-rpc-test-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.env = dict(os.environ, PATH=f"{self.bin}:{os.environ['PATH']}",
                        STATE=str(self.root), IPKG_INSTROOT="")
        self.state("reloads", "0")
        self.state("listcalls", "0")
        self.state("object", "")
        self.state("model", "no")
        self.state("behavior", "ok")
        self.script("ucode", r'''#!/usr/bin/env python3
import json,sys,subprocess
if "system(" in sys.argv[2]:
    try:
        cmd = [sys.argv[3], "list" if '"list"' in sys.argv[2] else "reload"]
        sys.exit(0 if subprocess.run(cmd, timeout=3).returncode == 0 else 1)
    except subprocess.TimeoutExpired: sys.exit(1)
try:
    v=json.load(sys.stdin)
    ok=isinstance(v,dict) and ((all(isinstance(v.get(k),dict) for k in ("status_all","profiles","profile_list"))) if sys.argv[-1]=="list" else isinstance(v.get("profiles"),list) and not v.get("error"))
except Exception: ok=False
sys.exit(not ok)
''')
        self.script("ubus", r'''#!/usr/bin/env python3
import os,sys,json,pathlib
s=pathlib.Path(os.environ["STATE"])
def read(n): return (s/n).read_text()
def write(n,v): (s/n).write_text(str(v))
a=sys.argv[1:]
if "get_proto_handlers" in a: print('{"warp":{}}');sys.exit(0)
if "list" in a:
    n=int(read("listcalls"))+1; write("listcalls",n)
    if read("behavior")=="delayed" and int(read("reloads")) and n>=4: write("object","123abc")
    if read("object"): print("'luci.warp' @"+read("object"));sys.exit(0)
    sys.exit(4)
if "profile_list" in a:
    if not read("object"): sys.exit(4)
    if read("behavior")=="bad-profile": print('{"error":"PROFILE_FAIL","secret":"NEVER_LOG_SECRET"}');sys.exit(0)
    if read("behavior")=="bad-status": print('{"profiles":[]}');sys.exit(4)
    print('{"profiles":[{"profile_name":"NEVER_LOG_SECRET"}],"default_model":"OpenWrt 25.12.7"}');sys.exit(0)
sys.exit(4)
''')
        self.script("rpcd", r'''#!/usr/bin/env python3
import os,sys,pathlib
s=pathlib.Path(os.environ["STATE"])
assert sys.argv[1:]==["reload"]
n=int((s/"reloads").read_text())+1; (s/"reloads").write_text(str(n))
b=(s/"behavior").read_text()
if b=="reload-fail": sys.exit(1)
if b in ("ok","bad-profile","bad-status"): (s/"object").write_text(f"{n:08x}")
''')
        self.script("sleep", "#!/bin/sh\nexit 0\n")

        self.alter = {
            "/usr/libexec/rpcd/luci.warp": str(self.root/"luci.warp"),
            "/usr/share/rpcd/acl.d/luci-app-warp.json": str(self.root/"acl"),
            "/etc/init.d/rpcd": str(self.bin/"rpcd"),
            "/usr/bin/ucode": str(self.bin/"ucode"),
            "/usr/libexec/warp-rpc-refresh": str(self.root/"helper"),
            "/tmp/luci-indexcache": str(self.root/"luci-indexcache"),
            "/tmp/luci-modulecache/": str(self.root/"luci-modulecache")+"/",
        }

    def state(self,n,v):
        (self.root/n).write_text(v)
    def counter(self,n):
        return int((self.root/n).read_text())
    def script(self,n,body):
        p=self.bin/n
        p.write_text(body)
        p.chmod(0o755)
    def install_backend(self):
        self.state("model","yes")
        self.fixture("helper", HELPER.read_text())
    def install_luci(self):
        self.state("acl","{}")
        self.fixture("luci.warp", r'''#!/bin/sh
[ "$(cat "$STATE/model")" = yes ] || exit 255
if [ "$1" != list ]; then exit 1; fi
printf '%s\n' '{"status_all":{},"profiles":{},"profile_list":{}}'
''')
    def fixture(self,n,body):
        for old,new in self.alter.items(): body=body.replace(old,new)
        p=self.root/n
        p.write_text(body);p.chmod(0o755)
        return p
    def hook(self,kind, offline=False):
        source=(BACKEND if kind=="backend" else LUCI).read_text()
        package="warp" if kind=="backend" else "luci-app-warp"
        body=source.split(f"define Package/{package}/postinst\n",1)[1].split("\nendef",1)[0]
        # make expands escaped dollars in native postinst bodies.
        self.assertIn("$"+ "\x24{IPKG_INSTROOT}",body)
        p=self.fixture(kind,body.replace("$$","$"))
        env=dict(self.env, IPKG_INSTROOT="/offline-root" if offline else "")
        r=subprocess.run(["sh",str(p)],env=env,capture_output=True,text=True,timeout=15)
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertNotIn("NEVER_LOG_SECRET", r.stdout+r.stderr)
        return r.stdout
    def test_native_backend_dependency_and_25x_target(self):
        self.assertIn("EXTRA_DEPENDS:=warp (>=0.2.2-r2)",LUCI.read_text())
        for doc in ("README.md","README_VI.md"):
            content=(ROOT/"net/warp"/doc).read_text()
            self.assertIn("OpenWrt 25.x",content)
            self.assertIn("IPK",content)
            self.assertIn("APK",content)
            self.assertNotIn("OpenWrt 24.x",content)
    def test_backend_only(self):
        self.install_backend();self.assertEqual(self.hook("backend"),"")
        self.assertEqual(self.counter("reloads"),0)
    def test_backend_first(self):
        self.install_backend();self.hook("backend");self.install_luci();self.hook("luci")
        self.assertEqual(self.counter("reloads"),1)
        self.assertTrue((self.root/"object").read_text())
    def test_luci_first(self):
        self.install_luci()
        self.assertIn("deferred",self.hook("luci"))
        self.assertEqual(self.counter("reloads"),0)
        self.install_backend();self.assertEqual(self.hook("backend"),"")
        self.assertEqual(self.counter("reloads"),1)
    def test_existing_helper_missing_model_then_recovers(self):
        self.install_backend();self.install_luci();self.state("model","no")
        self.assertIn("deferred",self.hook("luci"))
        self.assertEqual(self.counter("reloads"),0)
        self.state("model","yes");self.hook("backend")
        self.assertEqual(self.counter("reloads"),1)
    def test_backend_upgrade_healthy_still_refreshes_signatures(self):
        self.install_backend();self.install_luci();self.state("object","abcd")
        self.assertEqual(self.hook("backend"),"")
        self.assertEqual(self.counter("reloads"),1)
        self.assertNotEqual((self.root/"object").read_text(),"abcd")
    def test_luci_first_with_stale_healthy_object(self):
        self.install_luci();self.state("object","abcd")
        self.assertIn("deferred",self.hook("luci"))
        self.assertEqual(self.counter("reloads"),0)
        self.install_backend()
        self.assertEqual(self.hook("backend"),"")
        self.assertEqual(self.counter("reloads"),1)
        self.assertNotEqual((self.root/"object").read_text(),"abcd")
    def test_luci_missing_executable(self):
        self.install_backend()
        self.assertIn("executable is missing",self.hook("luci"))
        self.assertEqual(self.counter("reloads"),0)
    def test_luci_upgrade_delayed(self):
        self.install_backend();self.install_luci();self.state("object","abcd")
        self.state("behavior","delayed")
        self.assertEqual(self.hook("luci"),"")
        self.assertEqual(self.counter("reloads"),1)
        self.assertGreaterEqual(self.counter("listcalls"),4)
        self.assertEqual((self.root/"object").read_text(),"123abc")
    def test_offline(self):
        self.install_backend();self.install_luci();self.state("luci-indexcache","keep")
        self.hook("backend",True);self.hook("luci",True)
        self.assertEqual((self.root/"luci-indexcache").read_text(),"keep")
        self.assertEqual(self.counter("reloads"),0)
        self.assertEqual(self.counter("listcalls"),0)
    def test_reload_failure(self):
        self.install_backend();self.install_luci();self.state("behavior","reload-fail")
        self.assertIn("reload failed",self.hook("backend"))
        self.assertEqual(self.counter("reloads"),1)
    def test_stale_object_timeout(self):
        self.install_backend();self.install_luci();self.state("object","abcd")
        self.state("behavior","stale")
        self.assertIn("not ready after reload",self.hook("luci"))
        self.assertEqual(self.counter("reloads"),1)
        self.assertEqual(self.counter("listcalls"),7)
    def test_profile_error_no_credentials(self):
        self.install_backend();self.install_luci();self.state("behavior","bad-profile")
        self.assertIn("not ready after reload",self.hook("backend"))
    def test_profile_nonzero_even_valid_json(self):
        self.install_backend();self.install_luci();self.state("behavior","bad-status")
        self.assertIn("not ready after reload",self.hook("backend"))
    def test_missing_acl(self):
        self.install_backend();self.install_luci();(self.root/"acl").unlink()
        self.assertIn("deferred",self.hook("backend"))
        self.assertEqual(self.counter("reloads"),0)
    def test_bad_list_json(self):
        self.install_backend();self.install_luci()
        self.fixture("luci.warp","#!/bin/sh\nprintf '%s\\n' 'not-json-NEVER_LOG_SECRET'\n")
        self.assertIn("deferred",self.hook("luci"))
        self.assertEqual(self.counter("reloads"),0)

if __name__=="__main__":
    unittest.main()
