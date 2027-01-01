"""Host integration fixture: real usign verification, test-only local transport,
real ELF headers. No router, public release, network or production key touched."""
import hashlib,json,os,pathlib,shutil,subprocess,tarfile,tempfile,time,unittest
ROOT=pathlib.Path(__file__).resolve().parents[2]
CORE=ROOT/"utils/sponsorblocktv/files/core"
ROLE=("sponsorblocktv-engine","sponsorblocktv-cast-bridge","sponsorblocktvctl")
SRC="a"*40
USIGN=os.environ.get("SBTV_TEST_USIGN") or shutil.which("usign")
UCODE=os.environ.get("UCODE") or shutil.which("ucode")
UCODE_LIB=os.environ.get("UCODE_LIB")
SKIP_ARCHES=["arm_fa526","armeb_xscale"]
def digest(p): return hashlib.sha256(p.read_bytes()).hexdigest()
@unittest.skipUnless(USIGN and UCODE and shutil.which("gcc") and shutil.which("flock"),"requires host usign, ucode, gcc, flock")
class CoreFixture(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.d=pathlib.Path(self.tmp.name); self.d.chmod(0o700)
        self.bin=self.d/"bin"; self.bin.mkdir()
        self.assets=self.d/"assets"; self.assets.mkdir()
        self.core=self.d/"core";self.run=self.d/"run"
        self.pub=self.d/"key.pub";self.secret=self.d/"key.sec"
        subprocess.run([USIGN,"-G","-p",str(self.pub),"-s",str(self.secret)],check=True,capture_output=True)
        self.pub.chmod(0o644)
        self.arches=self.d/"arches.json";shutil.copy(CORE/"architectures.json",self.arches)
        self.coverage=self.d/"coverage.uc";shutil.copy(CORE/"core-manifest-coverage.uc",self.coverage)
        self.ready_script=self.d/"ready.uc";self.managed=self.d/"managed-data"
        self.ready_script.write_text((CORE/"core-ready.uc").read_text().replace("/usr/lib/sponsorblocktv-core",str(self.core)).replace("/etc/sponsorblocktv/data",str(self.managed)).replace("s.uid===0",f"s.uid==={os.getuid()}").replace("st.uid!==0",f"st.uid!=={os.getuid()}"))
        self.release=self.d/"openwrt_release";self.release.write_text("DISTRIB_ARCH='x86_64'\n")
        self.init=self.d/"init";self.init.write_text("#!/bin/sh\nexit 1\n");self.init.chmod(0o755)
        # Only the isolated test copy uses local paths; the production executable
        # has no environment-based path/URL/trust overrides.
        s=(CORE/"sponsorblocktv-core").read_text()
        s=s.replace("/etc/sponsorblocktv/data",str(self.managed)).replace("ROOT=/usr/lib/sponsorblocktv-core",f"ROOT={self.core}").replace("KEY=/usr/share/sponsorblocktv/core-release.pub",f"KEY={self.pub}").replace("ARCHES=/usr/share/sponsorblocktv/core-architectures.json",f"ARCHES={self.arches}").replace("COVERAGE=/usr/share/sponsorblocktv/core-manifest-coverage.uc",f"COVERAGE={self.coverage}").replace("READY=/usr/share/sponsorblocktv/core-ready.uc",f"READY={self.ready_script}").replace("RUNTIME=/var/run/sponsorblocktv-core",f"RUNTIME={self.run}").replace("LIFECYCLE=/var/run/sponsorblocktv-lifecycle.lock",f"LIFECYCLE={self.run.parent}/lifecycle.lock").replace("REMOVING=/var/run/sponsorblocktv-uninstall",f"REMOVING={self.run.parent}/removing").replace("= 0:600",f"= {os.getuid()}:600").replace("/etc/openwrt_release",str(self.release)).replace("/etc/init.d/sponsorblocktv",str(self.init)).replace("= 0:700",f"= {os.getuid()}:700").replace("= 0:644",f"= {os.getuid()}:644").replace("= 0:755",f"= {os.getuid()}:755")
        self.pref=self.d/"auto-pref"; self.service=self.d/"service"
        self.service.write_text("{}")
        s=s.replace("/etc/sponsorblocktv-core-auto-update",str(self.pref)).replace("/etc/.sponsorblocktv-core-auto-update.XXXXXX",str(self.d/".pref.XXXXXX"))
        self.shell("ubus",f'#!/bin/sh\ncat "{self.service}"\n')
        self.script=self.d/"manager";self.script.write_text(s);self.script.chmod(0o755)
        self.shell("usign",f"#!/bin/sh\nexec \"{USIGN}\" \"$@\"\n")
        self.shell("ucode",f'#!/bin/sh\nexec "{UCODE}" '+(f'-L "{UCODE_LIB}" ' if UCODE_LIB else '')+'"$@"\n')
        self.shell("curl",f'''#!/bin/sh
out=''
while [ "$#" -gt 1 ]; do
  if [ "$1" = --output ]; then out=$2; shift 2; else shift; fi
done
case "${{1##*/}}" in
  manifest.json) if [ "${{TEST_STABLE_GAP:-0}}" = 1 ] && [ ! -e '{self.d}/gap-once' ]; then touch '{self.d}/gap-once'; exit 22; fi;;
esac
cp '{self.assets}/'${{1##*/}} "$out"
''')
        self.shell("jsonfilter",r'''#!/usr/bin/env python3
import sys,json,re
d=json.loads(sys.argv[2]) if sys.argv[1]=="-s" else json.load(open(sys.argv[2])); expr=sys.argv[4]
try:
 for key in re.findall(r'\.(\w+)|\["([^"]+)"\]',expr): d=d[key[0] or key[1]]
 if isinstance(d,bool): print(str(d).lower())
 elif isinstance(d,(str,int)): print(d)
 else: sys.exit(1)
except (KeyError,TypeError): sys.exit(1)
''')
        self.env={**os.environ,"PATH":str(self.bin)+":"+os.environ["PATH"]}
        self.make_release()
    def shell(self,name,txt):
        p=self.bin/name;p.write_text(txt);p.chmod(0o755)
    def make_release(self,revision=1,seq=1,api=1):
        folder=self.d/"payload";folder.mkdir(exist_ok=True)
        src=self.d/"test.c"
        src.write_text(r'''#include <stdio.h>
#include <string.h>
int main(int n,char **a){
 const char *role=strrchr(a[0],'/');role=role?role+1:a[0];
 if(n>1 && !strcmp(a[1],"self-test")){puts("{\"ok\":true}");return 0;}
 if(!strcmp(role,"sponsorblocktvctl"))printf("{\"ok\":true,\"result\":");
 printf("{\"binary\":\"%s\",\"protocol_api\":API,\"runtime_owner_schema\":1,\"runtime_snapshot_schema\":2,\"core_version\":\"0.2.0\",\"build_revision\":REV,\"source_sha\":\"SRC\",\"build_id\":\"BUILD\"}",role);
 if(!strcmp(role,"sponsorblocktvctl"))printf("}");
 puts("");return 0;
}'''.replace("API",str(api)).replace("REV",str(revision)).replace("SRC",SRC).replace("BUILD","b"*64))
        for role in ROLE:
            subprocess.run(["gcc",str(src),"-o",str(folder/role)],check=True,capture_output=True)
        archive=self.assets/f"sponsorblocktv-core_0.2.0-r{revision}_x86_64.tar.gz"
        self.archive=archive
        with tarfile.open(archive,"w:gz") as tar:
            for role in ROLE:tar.add(folder/role,arcname="x86_64/"+role)
        now=int(time.time())
        self.manifest={"schema":2,"repository":"rustwrt/sponsorblocktv-core","channel":"stable","sequence":seq,"issued_at":now-10,"expires_at":now+3600,"release_tag":"stable","core_version":"0.2.0","build_revision":revision,"protocol_api":api,"source_sha":SRC,"arch_count":35,"binary_count":105,"targets":{"x86_64":{"archive":{"name":archive.name,"size":archive.stat().st_size,"sha256":digest(archive)},"binaries":{r:{"size":(folder/r).stat().st_size,"sha256":digest(folder/r)} for r in ROLE}}}}
        local=self.manifest["targets"]["x86_64"]
        for arch in json.loads(self.arches.read_text())["targets"]:
            if arch=="x86_64":continue
            self.manifest["targets"][arch]={"archive":{**local["archive"],"name":f"sponsorblocktv-core_0.2.0-r{revision}_{arch}.tar.gz"},"binaries":{r:dict(v) for r,v in local["binaries"].items()}}
        self.sign()
    def subset(self):
        self.manifest["arch_count"]=33;self.manifest["binary_count"]=99
        self.manifest["unsupported_arches"]=list(SKIP_ARCHES)
        for arch in SKIP_ARCHES:self.manifest["targets"].pop(arch)
        self.sign()
    def sign(self):
        m=self.assets/"manifest.json";m.write_text(json.dumps(self.manifest))
        subprocess.run([USIGN,"-S","-m",str(m),"-s",str(self.secret),"-x",str(self.assets/"manifest.sig")],check=True,capture_output=True)
    def invoke(self,cmd):return subprocess.run([str(self.script),cmd],env=self.env,capture_output=True,text=True,timeout=20)
    def status(self):return json.loads(self.invoke("status").stdout)["state"]
    def test_manual_click_uses_staged_without_network(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        self.service.write_text('{"sponsorblocktv":{"instances":{"instance1":{"running":true}}}}')
        self.assertEqual(self.invoke("auto").returncode,76)
        self.shell("curl",f'#!/bin/sh\ntouch "{self.d}/unexpected-network"\nexit 1\n')
        self.assertEqual(self.invoke("auto-request").returncode,76)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertFalse((self.d/"unexpected-network").exists())
        self.service.write_text("{}")
        self.assertEqual(self.invoke("auto-request").returncode,0)
        self.assertNotEqual((self.core/"current").readlink(),old)
        self.assertFalse((self.d/"unexpected-network").exists())
        self.assertEqual(json.loads(self.invoke("status").stdout)["revision"],2)

    def test_manual_stopped_optout_uses_staged_without_network(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        self.make_release(2,2)
        self.service.write_text('{"sponsorblocktv":{}}')
        self.assertEqual(self.invoke("auto").returncode,76)
        self.assertEqual(self.invoke("auto-off").returncode,0)
        self.shell("curl",f'#!/bin/sh\ntouch "{self.d}/unexpected-network"\nexit 1\n')
        self.service.write_text("{}")
        self.assertEqual(self.invoke("update").returncode,0)
        self.assertEqual(json.loads(self.invoke("status").stdout)["revision"],2)
        self.assertFalse((self.d/"unexpected-network").exists())
        self.assertFalse(json.loads(self.invoke("status").stdout)["auto_update"])

    def test_cached_tamper_fails_closed_without_network(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        self.service.write_text('{"sponsorblocktv":{}}')
        self.assertEqual(self.invoke("auto").returncode,76)
        pending=(self.run/"auto-pending").read_text().strip()
        (self.core/"releases"/pending/"sponsorblocktv-engine").write_bytes(b"bad")
        self.shell("curl",f'#!/bin/sh\ntouch "{self.d}/unexpected-network"\nexit 1\n')
        self.service.write_text("{}")
        self.assertNotEqual(self.invoke("auto-request").returncode,0)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertFalse((self.d/"unexpected-network").exists())

    def test_auto_stage_optout_cached_apply(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        self.service.write_text('{"sponsorblocktv":{"instances":{"instance1":{"running":true}}}}')
        r=self.invoke("auto"); self.assertEqual(r.returncode,76,r.stderr)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertTrue(json.loads(self.invoke("status").stdout)["auto_update_waiting"])
        self.archive.unlink()  # cached, authenticated binary must suffice
        r=self.invoke("auto-off"); self.assertEqual(r.returncode,0,r.stderr)
        self.service.write_text("{}")
        self.assertEqual(self.invoke("auto-apply").returncode,0)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertEqual(self.invoke("auto-on").returncode,0)
        r=self.invoke("auto-apply");self.assertEqual(r.returncode,0,r.stderr)
        self.assertNotEqual((self.core/"current").readlink(),old)
        self.assertEqual(json.loads(self.invoke("status").stdout)["revision"],2)
        self.assertFalse(json.loads(self.invoke("status").stdout)["auto_update_waiting"])
    def test_auto_startup_lock_defers_activation(self):
        import fcntl
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        lock=self.run/"activation.lock";lock.touch(mode=0o600)
        with lock.open("r+") as f:
            fcntl.flock(f,fcntl.LOCK_SH)
            r=self.invoke("auto");self.assertEqual(r.returncode,76,r.stderr)
            self.assertEqual((self.core/"current").readlink(),old)
        self.archive.unlink()
        r=self.invoke("auto-apply");self.assertEqual(r.returncode,0,r.stderr)
        self.assertNotEqual((self.core/"current").readlink(),old)

    def test_auto_same_digest_freshness_does_not_activate(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        self.manifest["sequence"]=2
        self.manifest["issued_at"]=int(time.time())-5
        self.manifest["expires_at"]=int(time.time())+4200
        self.sign();self.archive.unlink()
        self.service.write_text('{"sponsorblocktv":{}}')
        r=self.invoke("auto");self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertEqual((self.core/"highwater").read_text().split()[0],"2")
        self.assertFalse(json.loads(self.invoke("status").stdout)["auto_update_waiting"])

    def test_optout_during_download_prevents_switch(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        gate=self.d/"optout-gate";marker=self.d/"optout-marker"
        original=(self.bin/"curl").read_text()
        copy="cp '"+str(self.assets)+"/'${1##*/} \"$out\""
        self.assertIn(copy,original)
        replacement=f"""case "${{1##*/}}" in
  *.tar.gz)
    touch '{marker}'
    i=0
    while [ ! -e '{gate}' ] && [ "$i" -lt 100 ]; do sleep .1; i=$((i+1)); done
    [ -e '{gate}' ] || exit 1 ;;
esac
{copy}"""
        self.shell("curl",original.replace(copy,replacement))
        proc=subprocess.Popen([str(self.script),"auto"],env=self.env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            for _ in range(100):
                if marker.exists() or proc.poll() is not None:break
                time.sleep(.1)
            self.assertTrue(marker.exists())
            self.assertEqual(self.invoke("auto-off").returncode,0)
        finally:
            gate.touch()
            stdout,stderr=proc.communicate(timeout=20)
        self.assertEqual(proc.returncode,76,stderr)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertFalse(json.loads(self.invoke("status").stdout)["auto_update"])
    def test_auto_cached_tamper_refused(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        self.service.write_text('{"sponsorblocktv":{}}')
        self.assertEqual(self.invoke("auto").returncode,76)
        staged=(self.run/"auto-pending").read_text().strip()
        with (self.core/"releases"/staged/ROLE[0]).open("ab") as f: f.write(b"x")
        self.service.write_text("{}")
        self.assertNotEqual(self.invoke("auto-apply").returncode,0)
        self.assertEqual((self.core/"current").readlink(),old)
    def test_first_install_ignores_update_optout_but_never_updates(self):
        self.assertEqual(self.invoke("auto-off").returncode,0)
        self.assertTrue(json.loads(self.invoke("status").stdout)["first_install"])
        r=self.invoke("first-install")
        self.assertEqual(r.returncode,0,r.stderr)
        report=json.loads(self.invoke("status").stdout)
        self.assertEqual(report["state"],"ready")
        self.assertFalse(report["first_install"])
        self.assertFalse(report["auto_update"])
        self.assertEqual(report["update_history"][-1]["action"],"install")
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        self.shell("curl",f'#!/bin/sh\ntouch "{self.d}/unexpected-network"\nexit 1\n')
        self.assertEqual(self.invoke("first-install").returncode,0)
        self.assertEqual(self.invoke("auto").returncode,0)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertFalse((self.d/"unexpected-network").exists())

    def test_first_install_rejects_existing_broken_release(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        (self.core/"current"/ROLE[0]).unlink()
        report=json.loads(self.invoke("status").stdout)
        self.assertFalse(report["first_install"])
        self.assertEqual(report["state"],"update_required")
        self.shell("curl",f'#!/bin/sh\ntouch "{self.d}/unexpected-network"\nexit 1\n')
        self.assertNotEqual(self.invoke("first-install").returncode,0)
        self.assertNotEqual(self.invoke("auto").returncode,0)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertFalse((self.d/"unexpected-network").exists())

    def test_first_install_rejects_incompatible_existing_core_without_network(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        self.assertEqual(self.invoke("auto-off").returncode,0)
        old=(self.core/"current").readlink()
        manifest=self.core/"current"/"manifest.json"
        data=json.loads(manifest.read_text());data["protocol_api"]=99
        manifest.write_text(json.dumps(data))
        self.shell("curl",f'#!/bin/sh\ntouch "{self.d}/unexpected-network"\nexit 1\n')
        self.assertNotEqual(self.invoke("first-install").returncode,0)
        self.assertEqual(self.invoke("auto").returncode,0)
        self.assertEqual(self.status(),"incompatible_core")
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertFalse((self.d/"unexpected-network").exists())

    def test_first_install_never_reports_success_for_same_mode_payload_damage(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        self.assertEqual(self.invoke("auto-off").returncode,0)
        old=(self.core/"current").readlink()
        binary=self.core/"current"/ROLE[0]
        data=bytearray(binary.read_bytes());data[-1]^=1
        binary.write_bytes(data) # same size, ownership and executable mode
        self.shell("curl",f'#!/bin/sh\ntouch "{self.d}/unexpected-network"\nexit 1\n')
        self.assertNotEqual(self.invoke("first-install").returncode,0)
        self.assertEqual(self.invoke("auto").returncode,0)
        report=json.loads(self.invoke("status").stdout)
        self.assertFalse(report["first_install"])
        self.assertEqual(report["last_result"],"update_required")
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertFalse((self.d/"unexpected-network").exists())

    def test_first_install_signature_and_optout_failure(self):
        self.assertEqual(self.invoke("auto-off").returncode,0)
        self.assets.joinpath("manifest.json").write_text("{}")
        self.assertNotEqual(self.invoke("first-install").returncode,0)
        report=json.loads(self.invoke("status").stdout)
        self.assertEqual(report["state"],"signature_invalid")
        self.assertTrue(report["first_install"])
        self.assertFalse(report["auto_update"])
        self.assertFalse((self.core/"current").exists())

    def test_first_install_refuses_procd_uncertainty_and_activation_lock(self):
        import fcntl
        self.assertEqual(self.invoke("auto-off").returncode,0)
        original=(self.bin/"curl").read_text()
        self.shell("curl",f'#!/bin/sh\ntouch "{self.d}/unexpected-network"\nexit 1\n')
        self.service.write_text("not json")
        self.assertEqual(self.invoke("first-install").returncode,76)
        self.assertFalse((self.core/"current").exists())
        self.service.write_text("{}")
        lock=self.run/"activation.lock";lock.touch(mode=0o600)
        with lock.open("r+") as f:
            fcntl.flock(f,fcntl.LOCK_SH)
            self.assertEqual(self.invoke("first-install").returncode,76)
            self.assertFalse((self.core/"current").exists())
        self.assertFalse((self.d/"unexpected-network").exists())
        self.shell("curl",original)
        r=self.invoke("first-install");self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(self.status(),"ready")

    def test_first_install_rechecks_procd_after_signed_download_and_releases_lock(self):
        import fcntl
        self.assertEqual(self.invoke("auto-off").returncode,0)
        original=(self.bin/"curl").read_text()
        lock=self.run/"activation.lock"
        initlog=self.d/"init-calls"
        self.init.write_text(f'#!/bin/sh\necho "$1" >> "{initlog}"\nexit 1\n')
        self.shell("curl",original+f"""
case "${{1##*/}}" in
  *.tar.gz)
    # The initial activation lock was only a probe, not held over network work.
    flock -n "{lock}" -c true || exit 42
    printf '%s\\n' '{{"sponsorblocktv":{{"instances":{{"fixture":{{"running":true}}}}}}}}' > "{self.service}" ;;
esac
""")
        r=self.invoke("first-install");self.assertEqual(r.returncode,76,r.stderr)
        self.assertFalse((self.core/"current").exists())
        self.assertFalse((self.core/"highwater").exists())
        self.assertEqual(list((self.core/"releases").iterdir()),[])
        self.assertTrue(json.loads(self.invoke("status").stdout)["first_install"])
        with lock.open("r+") as f: fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        self.service.write_text("{}");self.shell("curl",original)
        r=self.invoke("first-install");self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(self.status(),"ready")
        self.assertTrue(initlog.exists())
        self.assertEqual(set(initlog.read_text().splitlines()),{"running"})
        self.assertFalse(json.loads(self.invoke("status").stdout)["auto_update"])

    def test_first_install_reacquires_activation_lock_after_download(self):
        import fcntl
        self.assertEqual(self.invoke("auto-off").returncode,0)
        original=(self.bin/"curl").read_text()
        lock=self.run/"activation.lock"
        marker=self.d/"first-archive";gate=self.d/"first-gate"
        self.shell("curl",original+f"""
case "${{1##*/}}" in
  *.tar.gz)
    touch '{marker}'
    i=0
    while [ ! -e '{gate}' ] && [ "$i" -lt 100 ]; do sleep .1; i=$((i+1)); done
    [ -e '{gate}' ] || exit 1 ;;
esac
""")
        proc=subprocess.Popen([str(self.script),"first-install"],env=self.env,
                              stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            for _ in range(100):
                if marker.exists() or proc.poll() is not None:break
                time.sleep(.1)
            self.assertTrue(marker.exists())
            # No existing instance was present before the signed download;
            # a newly held startup lock must still prevent activation.
            with lock.open("r+") as f:
                fcntl.flock(f,fcntl.LOCK_SH|fcntl.LOCK_NB)
                gate.touch()
                stdout,stderr=proc.communicate(timeout=20)
                self.assertEqual(proc.returncode,76,stderr)
            self.assertFalse((self.core/"current").exists())
            self.assertFalse((self.core/"highwater").exists())
            self.assertEqual(list((self.core/"releases").iterdir()),[])
        finally:
            gate.touch()
            if proc.poll() is None:proc.communicate(timeout=20)
        self.shell("curl",original)
        r=self.invoke("first-install");self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(self.status(),"ready")

    def test_install_and_noop(self):
        r=self.invoke("ensure");self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(self.status(),"ready")
        old=(self.core/"current").readlink()
        self.assertEqual(self.invoke("ensure").returncode,0);self.assertEqual((self.core/"current").readlink(),old)
    def test_managed_release_api2_signed_and_authority_fenced(self):
        # Real signed fixtures; v1 IPC envelopes unchanged, v2 release identity required.
        self.make_release(1,1,2)
        r=self.invoke('ensure');self.assertEqual(r.returncode,0,r.stderr)
        report=json.loads(self.invoke('status').stdout);self.assertEqual(report['protocol_api'],2)
        self.assertFalse(report['management_active']);self.assertFalse(report['management_ready'])
        self.assertEqual((report['runtime_owner_schema'],report['runtime_snapshot_schema']),(1,2))
        old=(self.core/'current').readlink()
        self.managed.mkdir(mode=0o700)
        for key in ('management-v2.json','effective-runtime-v2.json','management-v2.view.json','profiles-v1.seeded'):
            p=self.managed/key;p.write_text('backend-runtime-v1\n' if key=='profiles-v1.seeded' else '{}');p.chmod(0o600)
        report=json.loads(self.invoke('status').stdout);self.assertTrue(report['management_ready'])
        self.make_release(2,2,1)
        self.assertNotEqual(self.invoke('update').returncode,0)
        self.assertEqual((self.core/'current').readlink(),old)
        self.assertEqual(self.invoke('ready').returncode,0)
    def test_legacy_running_upgrade_deferred_then_stopped_activation(self):
        self.assertEqual(self.invoke('ensure').returncode,0)
        before=(self.core/'current').readlink();self.make_release(2,2,2)
        self.service.write_text('{"sponsorblocktv":{"instances":{"instance1":{"running":true}}}}')
        self.assertEqual(self.invoke('auto').returncode,76)
        self.assertEqual((self.core/'current').readlink(),before)
        self.service.write_text('{}')
        self.assertEqual(self.invoke('auto-request').returncode,0)
        r=json.loads(self.invoke('status').stdout)
        self.assertEqual((r['protocol_api'],r['management_active'],r['management_ready']),(2,False,False))
    def test_manual_migration_refuses_busy_activation_before_commit(self):
        import fcntl
        self.assertEqual(self.invoke('ensure').returncode,0)
        before=(self.core/'current').readlink();self.make_release(2,2,2)
        lock=self.run/'activation.lock';lock.touch(mode=0o600)
        with lock.open('r+') as f:
            fcntl.flock(f,fcntl.LOCK_SH)
            self.assertEqual(self.invoke('update').returncode,76)
        self.assertEqual((self.core/'current').readlink(),before)
        self.assertFalse(self.managed.exists())
    def test_unsupported_release_api_rejected_when_binaries_mismatch(self):
        self.make_release(1,1,1);self.manifest['protocol_api']=2;self.sign()
        self.assertNotEqual(self.invoke('ensure').returncode,0)
        self.assertFalse((self.core/'current').exists())
    def test_status_reports_installed_api_and_preserves_old_core_on_incompatible_update(self):
        first=self.invoke("ensure");self.assertEqual(first.returncode,0,first.stderr)
        old=(self.core/"current").readlink()
        report=json.loads(self.invoke("status").stdout)
        self.assertEqual(report["protocol_api"],1)
        self.assertEqual(report["state"],"ready")
        self.make_release(2,2)
        self.manifest["protocol_api"]=2;self.sign()
        failed=self.invoke("update");self.assertNotEqual(failed.returncode,0)
        self.assertEqual((self.core/"current").readlink(),old)
        report=json.loads(self.invoke("status").stdout)
        self.assertEqual(report["state"],"ready")
        self.assertEqual(report["last_result"],"incompatible_core")
        self.assertEqual(report["version"],"0.2.0")
        self.assertEqual(report["revision"],1)
        self.assertEqual(self.invoke("ready").returncode,0)

    def test_installing_state_requires_actual_held_lock(self):
        import fcntl
        self.run.mkdir(mode=0o700)
        (self.run/"state").write_text("installing\n")
        (self.run/"operation").write_text("ensure\n")
        with (self.run/"lock").open("w") as handle:
            fcntl.flock(handle.fileno(),fcntl.LOCK_EX)
            report=json.loads(self.invoke("status").stdout)
            self.assertEqual(report["state"],"installing")
            self.assertEqual(report["operation_state"],"installing")
            self.assertEqual(report["operation_kind"],"ensure")
            fcntl.flock(handle.fileno(),fcntl.LOCK_UN)
        report=json.loads(self.invoke("status").stdout)
        self.assertEqual(report["state"],"failed")
        self.assertEqual(report["operation_state"],"")

    def test_status_rejects_incompatible_local_manifest(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        manifest=self.core/"current"/"manifest.json"
        data=json.loads(manifest.read_text());data["protocol_api"]=99
        manifest.write_text(json.dumps(data))
        report=json.loads(self.invoke("status").stdout)
        self.assertEqual(report["state"],"incompatible_core")
        self.assertEqual(report["protocol_api"],99)
        self.assertNotEqual(self.invoke("ready").returncode,0)

    def test_invalid_signature(self):
        self.assets.joinpath("manifest.json").write_text("{}")
        self.assertNotEqual(self.invoke("ensure").returncode,0);self.assertEqual(self.status(),"signature_invalid")
        self.assertFalse((self.core/"current").exists())
    def test_missing_trust_key(self):
        self.pub.unlink();self.assertEqual(self.status(),"trust_key_missing")
        self.assertNotEqual(self.invoke("ensure").returncode,0)
    def test_artifact_mismatch(self):
        with self.archive.open("ab") as f:f.write(b"x")
        self.assertNotEqual(self.invoke("ensure").returncode,0);self.assertFalse((self.core/"current").exists())
    def test_incompatible_api_and_arch(self):
        self.manifest["protocol_api"]=99;self.sign()
        self.assertNotEqual(self.invoke("ensure").returncode,0);self.assertEqual(self.status(),"incompatible_core")
        self.manifest["protocol_api"]=1;self.release.write_text("DISTRIB_ARCH='unsupported'\n");self.sign()
        self.assertNotEqual(self.invoke("ensure").returncode,0);self.assertEqual(self.status(),"unsupported_arch")
    def test_published_public_key(self):
        self.assertEqual(digest(CORE/"core-release.pub"),"2865305426d3267d93b1dd5e64f715a104c39ac149cf4e844174a39aaac84320")
        r=subprocess.run([USIGN,"-F","-p",str(CORE/"core-release.pub")],capture_output=True,text=True,check=True)
        self.assertEqual(r.stdout.strip(),"dd28862a9cffb53e")
    def test_stable_replacement_gap_retries(self):
        self.subset();self.env["TEST_STABLE_GAP"]="1"
        r=self.invoke("ensure");self.assertEqual(r.returncode,0,r.stderr)
        self.assertTrue((self.d/"gap-once").exists());self.assertEqual(self.status(),"ready")
    def test_exact_33_install_on_supported_arch(self):
        self.subset()
        r=self.invoke("ensure");self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(self.status(),"ready")
    def test_explicit_unsupported_arch_no_activation(self):
        self.subset()
        for arch in SKIP_ARCHES:
            self.release.write_text(f"DISTRIB_ARCH='{arch}'\n")
            self.assertNotEqual(self.invoke("ensure").returncode,0)
            self.assertEqual(self.status(),"unsupported_arch")
            self.assertFalse((self.core/"current").exists())
    def test_subset_invalid_signed_coverage(self):
        import copy
        self.subset()
        valid=copy.deepcopy(self.manifest)
        for mutate in [
            lambda m:m.update(arch_count=32),
            lambda m:m.update(binary_count=105),
            lambda m:m.update(unsupported_arches=["arm_fa526","arm_fa526"]),
            lambda m:m.update(unsupported_arches=["arm_fa526","x86_64"]),
            lambda m:m.pop("unsupported_arches"),
            lambda m:m["targets"].pop("aarch64_generic"),
            lambda m:m["targets"].update(arm_fa526=copy.deepcopy(m["targets"]["x86_64"])),
            lambda m:m["targets"]["aarch64_generic"]["binaries"].pop("sponsorblocktvctl"),
            lambda m:m["targets"]["aarch64_generic"]["archive"].update(name="wrong.tar.gz")
        ]:
            self.manifest=copy.deepcopy(valid);mutate(self.manifest);self.sign()
            self.assertNotEqual(self.invoke("ensure").returncode,0)
            self.assertEqual(self.status(),"update_required")
            self.assertFalse((self.core/"current").exists())
    def test_full_35_missing_target_rejected(self):
        self.manifest["targets"].pop("aarch64_generic");self.sign()
        self.assertNotEqual(self.invoke("ensure").returncode,0);self.assertEqual(self.status(),"update_required")
    def test_nonstable_tag_rejected(self):
        self.manifest["release_tag"]="core-v0.2.0-r1";self.sign()
        self.assertNotEqual(self.invoke("ensure").returncode,0)
        self.assertEqual(self.status(),"update_required")
    def test_same_binary_freshness_advances_watermark(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        self.manifest["sequence"]=2;self.manifest["issued_at"]+=1;self.sign()
        self.assertEqual(self.invoke("update").returncode,0)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertTrue((self.core/"highwater").read_text().startswith("2 "))
        self.manifest["sequence"]=1;self.sign()
        self.assertNotEqual(self.invoke("update").returncode,0)
        self.assertEqual((self.core/"current").readlink(),old)
    def test_unversioned_archive_rejected(self):
        self.manifest["targets"]["x86_64"]["archive"]["name"]="sponsorblocktv-core-x86_64.tar.gz"
        self.sign()
        self.assertNotEqual(self.invoke("ensure").returncode,0)
        self.assertEqual(self.status(),"update_required")
    def test_discovery_does_not_activate(self):
        r=self.invoke("ensure");self.assertEqual(r.returncode,0,r.stderr)
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        (self.run/"last-check").unlink()
        r=self.invoke("check");self.assertEqual(r.returncode,0,r.stderr)
        result=json.loads(self.invoke("status").stdout)
        self.assertEqual(result["available_version"],"0.2.0")
        self.assertEqual(result["available_revision"],2)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertEqual(len(list((self.core/"releases").iterdir())),1)
    def test_signed_archive_reports_actual_inflight_bytes(self):
        half=self.archive.stat().st_size//2
        total=self.archive.stat().st_size
        gate=self.d/"complete-download"
        marker=self.d/"partial-download"
        # Pause the mocked transport midway through the real signed fixture.
        original=(self.bin/"curl").read_text()
        copy="cp '"+str(self.assets)+"/'${1##*/} \"$out\""
        self.assertIn(copy,original)
        replacement=f"""case "${{1##*/}}" in
  *.tar.gz)
    dd if='{self.archive}' of="$out" bs=1 count={half} status=none || exit 1
    touch '{marker}'
    i=0
    while [ ! -e '{gate}' ] && [ "$i" -lt 100 ]; do sleep .1; i=$((i+1)); done
    [ -e '{gate}' ] || exit 1 ;;
esac
{copy}"""
        self.shell("curl",original.replace(copy,replacement))
        proc=subprocess.Popen([str(self.script),"ensure"],env=self.env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            for _ in range(100):
                if marker.exists() or proc.poll() is not None:break
                time.sleep(.1)
            self.assertTrue(marker.exists(),"partial download was not reached")
            report=json.loads(self.invoke("status").stdout)
            self.assertEqual((report["download_bytes"],report["download_total"]),(half,total))
            self.assertEqual(report["operation_state"],"downloading")
            self.assertFalse((self.core/"current").exists())
        finally:
            gate.touch()
            stdout,stderr=proc.communicate(timeout=20)
        self.assertEqual(proc.returncode,0,stderr)
        report=json.loads(self.invoke("status").stdout)
        self.assertEqual(report["state"],"ready")
        self.assertNotIn("download_bytes",report)
        self.assertFalse((self.run/"download-progress").exists())
    def test_manual_check_bypasses_cache_without_activation(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        self.assertEqual(self.invoke("check").returncode,0)
        self.assertEqual(json.loads(self.invoke("status").stdout)["available_version"],"")
        self.assertEqual(self.invoke("check-now").returncode,0)
        report=json.loads(self.invoke("status").stdout)
        self.assertEqual(report["available_revision"],2)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertFalse((self.run/"download-progress").exists())
    def test_running_service_keeps_current_core(self):
        r=self.invoke("ensure");self.assertEqual(r.returncode,0,r.stderr)
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        self.init.write_text("#!/bin/sh\nexit 0\n")
        (self.run/"last-check").unlink()
        r=self.invoke("check");self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(json.loads(self.invoke("status").stdout)["available_revision"],2)
        self.assertNotEqual(self.invoke("update").returncode,0)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertEqual(len(list((self.core/"releases").iterdir())),1)
        self.init.write_text("#!/bin/sh\nexit 1\n")
        r=self.invoke("update");self.assertEqual(r.returncode,0,r.stderr)
        self.assertNotEqual((self.core/"current").readlink(),old)
    def test_failed_download_keeps_current_core(self):
        r=self.invoke("ensure");self.assertEqual(r.returncode,0,r.stderr)
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        self.archive.unlink()
        self.assertNotEqual(self.invoke("update").returncode,0)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertEqual(self.status(),"ready")
        self.assertEqual(len(list((self.core/"releases").iterdir())),1)
    def test_expired_manifest_does_not_replace_current_core(self):
        r=self.invoke("ensure");self.assertEqual(r.returncode,0,r.stderr)
        old=(self.core/"current").readlink()
        self.make_release(2,2)
        self.manifest["issued_at"]=int(time.time())-3600
        self.manifest["expires_at"]=int(time.time())-1
        self.sign()
        self.assertNotEqual(self.invoke("update").returncode,0)
        self.assertEqual((self.core/"current").readlink(),old)
        self.assertEqual(self.status(),"ready")
    def test_update_keeps_only_current_and_history(self):
        r=self.invoke("ensure");self.assertEqual(r.returncode,0,r.stderr)
        old=(self.core/"current").readlink()
        (self.core/"previous").write_text(str(old).split("/")[-1]+"\n");(self.core/"previous").chmod(0o600)
        self.make_release(2,2)
        r=self.invoke("update");self.assertEqual(r.returncode,0,r.stderr)
        new=(self.core/"current").readlink();self.assertNotEqual(new,old)
        self.assertFalse((self.core/old).exists())
        self.assertFalse((self.core/"previous").exists())
        status=json.loads(self.invoke("status").stdout)
        self.assertNotIn("previous_version",status);self.assertNotIn("previous_revision",status)
        self.assertEqual([r["action"] for r in status["update_history"]],["install","update"])
        self.assertEqual(status["update_history"][-1]["to"],"0.2.0-r2")
        high=(self.core/"highwater").read_bytes()
        self.assertEqual(self.invoke("auto-off").returncode,0)
        self.assertNotEqual(self.invoke("rollback").returncode,0)
        self.assertEqual((self.core/"highwater").read_bytes(),high)
        self.assertEqual((self.core/"current").readlink(),new)
        self.make_release(1,1)
        self.assertNotEqual(self.invoke("update").returncode,0)
        self.assertEqual((self.core/"current").readlink(),new)
    def test_unknown_or_extra_files_preserved(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        marker=self.core/old/"unrecognized";marker.write_bytes(b"preserve me")
        foreign=self.core/"releases"/("f"*64);foreign.mkdir(mode=0o700)
        (foreign/"unrecognized").write_bytes(b"foreign")
        self.make_release(2,2)
        self.assertEqual(self.invoke("update").returncode,0)
        self.assertEqual(marker.read_bytes(),b"preserve me")
        self.assertEqual((foreign/"unrecognized").read_bytes(),b"foreign")
    def test_tampered_old_release_preserved(self):
        self.assertEqual(self.invoke("ensure").returncode,0)
        old=(self.core/"current").readlink()
        (self.core/old/"manifest.sig").write_bytes(b"tampered")
        self.make_release(2,2)
        self.assertEqual(self.invoke("update").returncode,0)
        self.assertTrue((self.core/old).is_dir())
        self.assertNotEqual((self.core/"current").readlink(),old)
if __name__=="__main__":unittest.main()
