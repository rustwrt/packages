"""Readiness of actual live wrapper, manager and native-fs ucode helper."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
LIVE = ROOT / "utils/sponsorblocktv/files/sponsorblocktv.live"
CORE = ROOT / "utils/sponsorblocktv/files/core"
UCODE = os.environ.get("UCODE") or shutil.which("ucode")
UCODE_LIB = os.environ.get("UCODE_LIB")
ROLES = ("sponsorblocktv-engine", "sponsorblocktv-cast-bridge", "sponsorblocktvctl")

class WrapperReadiness(unittest.TestCase):
    def test_list_has_no_backend_call_and_missing_manager_fails_closed(self):
        with tempfile.TemporaryDirectory() as td:
            script = LIVE.read_text().replace("/usr/sbin/sponsorblocktv-core", str(Path(td)/"absent"))
            for args, expected in ((["list"], None), (["call", "status"], {"devices": []}),
                                   (["call", "control"], {"error":"SponsorBlockTV Core unavailable"})):
                r=subprocess.run(["/bin/sh","-c",script,"live",*args],capture_output=True,text=True,timeout=5)
                self.assertEqual(r.returncode,0,r.stderr)
                value=json.loads(r.stdout)
                if expected is None:self.assertIn("status",value)
                else:self.assertEqual(value,expected)

@unittest.skipUnless(UCODE and shutil.which("flock"),"needs native ucode and flock")
class LiveRpcReadiness(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(); self.addCleanup(temp.cleanup)
        self.t=Path(temp.name)
        self.core=self.t/"core";self.core.mkdir(mode=0o700)
        self.releases=self.core/"releases";self.releases.mkdir(mode=0o700)
        self.id="a"*64;self.release=self.releases/self.id;self.release.mkdir(mode=0o700)
        self.current=self.core/"current";self.current.symlink_to("releases/"+self.id)
        self.lock=self.t/"lifecycle";self.mark=self.t/"uninstall"
        self.arch=self.t/"openwrt_release";self.arch.write_text("DISTRIB_ARCH='x86_64'\nDISTRIB_ARCH='wrong'\n")
        self.calls=self.t/"calls";self.calls.write_text("")
        self.manifest=self.release/"manifest.json"
        self.good={"protocol_api":1,"targets":{"x86_64":{"archive":{"name":"fixture.tar.gz"}}}}
        self.set_manifest(self.good)
        for role in ROLES:
            f=self.release/role
            f.write_text('#!/bin/sh\n'
                'if (flock -xn 8) 8>>"$LIFECYCLE"; then exit 9; fi\n'
                'printf "engine %s %s\\n" "$OPENSSL_CONF" "$*" >> "$CALLS"\n'
                'printf \'{"ok":true}\\n\'\n')
            f.chmod(0o755)
        self.helper=self.t/"ready.uc"
        self.helper.write_text((CORE/"core-ready.uc").read_text().replace("/usr/lib/sponsorblocktv-core",str(self.core))
            .replace("s.uid===0",f"s.uid==={os.getuid()}").replace("st.uid!==0",f"st.uid!=={os.getuid()}"))
        manager=(CORE/"sponsorblocktv-core").read_text()
        for old,new in {"/usr/lib/sponsorblocktv-core":self.core,"/var/run/sponsorblocktv-lifecycle.lock":self.lock,
            "/var/run/sponsorblocktv-uninstall":self.mark,"/etc/openwrt_release":self.arch,
            "/usr/share/sponsorblocktv/core-ready.uc":self.helper}.items(): manager=manager.replace(old,str(new))
        manager=manager.replace("= 0:600",f"= {os.getuid()}:600")
        self.manager=self.t/"manager";self.manager.write_text(manager);self.manager.chmod(0o755)
        self.live=self.t/"live";self.live.write_text(LIVE.read_text().replace("/usr/sbin/sponsorblocktv-core",str(self.manager)));self.live.chmod(0o755)
        b=self.t/"bin";b.mkdir();u=b/"ucode"
        # Native helper runs exactly once; optional synthetic generation change
        # after validation mimics a concurrently committed current symlink.
        u.write_text('#!/bin/sh\nprintf "readiness\\n" >> "$CALLS"\n'+f'"{UCODE}" '+(f'-L "{UCODE_LIB}" ' if UCODE_LIB else '')+'"$@" || exit $?\n'
                     'if [ "${SHIFT_CURRENT:-}" = 1 ]; then ln -s "releases/'+"b"*64+'" "$CURRENT.next"; mv -Tf "$CURRENT.next" "$CURRENT"; fi\n')
        u.chmod(0o755)
        self.env=dict(os.environ,PATH=str(b)+":"+os.environ["PATH"],CALLS=str(self.calls),LIFECYCLE=str(self.lock),CURRENT=str(self.current))
    def set_manifest(self,value):
        self.manifest.write_text(json.dumps(value));self.manifest.chmod(0o600)
    def invoke(self,*args,**env):
        self.calls.write_text("")
        r=subprocess.run([str(self.live),*args],env=dict(self.env,**env),capture_output=True,text=True,timeout=5)
        self.assertEqual(r.returncode,0,r.stdout+r.stderr)
        return json.loads(r.stdout),self.calls.read_text().splitlines()
    def assert_denied(self):
        self.assertEqual(self.invoke("call","status"),({"devices":[]},["readiness"]))
        self.assertEqual(self.invoke("call","control"),({"error":"SponsorBlockTV Core unavailable"},["readiness"]))
    def test_one_native_readiness_call_and_guarded_rpc(self):
        for call in ("status","control","policy"):
            self.assertEqual(self.invoke("call",call),({"ok":True},["readiness","engine /dev/null rpcd call "+call]))
        with self.lock.open("r+") as f:fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
    def test_lifecycle_lock_and_marker_reject_before_validation(self):
        self.lock.touch(mode=0o600)
        with self.lock.open("r+") as f:
            fcntl.flock(f,fcntl.LOCK_EX)
            self.assertEqual(self.invoke("call","status"),({"devices":[]},[]))
        self.mark.mkdir(mode=0o700)
        self.assertEqual(self.invoke("call","status"),({"devices":[]},[]))
    def test_each_role_and_manifest_freshly_revalidated(self):
        for role in ROLES:
            p=self.release/role
            p.chmod(0o777);self.assert_denied();p.chmod(0o755)
            moved=p.with_suffix(".moved");p.rename(moved)
            self.assert_denied()
            p.symlink_to(moved);self.assert_denied();p.unlink();moved.rename(p)
        for bad in ({"protocol_api":99,"targets":self.good['targets']}, {"protocol_api":1,"targets":{}}, {"protocol_api":1,"targets":{"x86_64":{"archive":{"name":""}}}}):
            self.set_manifest(bad);self.assert_denied()
        self.set_manifest(self.good)
        self.manifest.chmod(0o666);self.assert_denied();self.manifest.chmod(0o600)
        self.manifest.write_text("{}junk");self.assert_denied()
        self.set_manifest(self.good)
        moved=self.manifest.with_suffix(".moved");self.manifest.rename(moved);self.manifest.symlink_to(moved)
        self.assert_denied();self.manifest.unlink();moved.rename(self.manifest)
        self.assertEqual(self.invoke("call","status")[0],{"ok":True})
    def test_ticket_status_uses_same_fresh_readiness_lifecycle_lock_and_pinned_release(self):
        device="b"*32; ticket="c"*32+":9"
        unavailable={"v":1,"ok":False,"error":{"code":"UNAVAILABLE"}}
        def invoke(*args, **env):
            self.calls.write_text("")
            r=subprocess.run([str(self.manager),"live-command",*args],env=dict(self.env,**env),capture_output=True,text=True,timeout=5)
            self.assertEqual(r.returncode,0,r.stdout+r.stderr)
            return json.loads(r.stdout),self.calls.read_text().splitlines()
        expected=["readiness","engine /dev/null --json command status "+device+" "+ticket]
        self.assertEqual(invoke("status",device,ticket),({"ok":True},expected))
        self.assertEqual(invoke("status",device,"invalid"),(unavailable,[]))
        self.assertEqual(invoke("send",device,"pause","0","malicious"),(unavailable,[]))
        with self.lock.open("r+") as f:
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            self.assertEqual(invoke("status",device,ticket),(unavailable,[]))
        self.assertEqual(invoke("status",device,ticket,SHIFT_CURRENT="1"),({"ok":True},expected))
        self.assertEqual(invoke("status",device,ticket),(unavailable,["readiness"]))

    def test_no_arbitrary_command_or_current_path(self):
        self.assertEqual(self.invoke("call","exec"),({"error":"SponsorBlockTV Core unavailable"},[]))
        self.assertEqual(self.invoke("call","status","extra"),({"devices":[]},[]))
        self.current.unlink();self.current.symlink_to(self.release)
        self.assert_denied();self.current.unlink();self.current.symlink_to("releases/"+self.id)
        self.release.chmod(0o755);self.assert_denied();self.release.chmod(0o700)
        self.assertEqual(self.invoke("call","status",SHIFT_CURRENT="1"),({"ok":True},["readiness","engine /dev/null rpcd call status"]))
        self.assert_denied()  # next call sees the changed current; no cache

if __name__ == '__main__': unittest.main()
