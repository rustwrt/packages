"""Run the actual updater shell in a private synthetic tree, never router state."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
MANAGER = ROOT / "utils/sponsorblocktv/files/core/sponsorblocktv-core"

class AutoUpdate(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.d = Path(self.tmp.name)
        self.pref = self.d / "preference"
        self.runtime = self.d / "runtime"
        self.core = self.d / "core"
        self.service = self.d / "service"
        self.service.write_text("{}")
        self.bin = self.d / "bin"; self.bin.mkdir()
        self.shell("ubus", f'#!/bin/sh\ncat "{self.service}"\n')
        self.shell("curl", f'#!/bin/sh\ntouch "{self.d}/network-called"\nexit 1\n')
        self.shell("usign", "#!/bin/sh\nexit 1\n")
        self.release = self.d / "release"
        self.release.write_text("DISTRIB_ARCH='x86_64'\n")
        s = MANAGER.read_text()
        for a,b in {
            "/usr/lib/sponsorblocktv-core":self.core,
            "/var/run/sponsorblocktv-core":self.runtime,
            "/var/run/sponsorblocktv-lifecycle.lock":self.d/"lifecycle",
            "/var/run/sponsorblocktv-uninstall":self.d/"uninstall",
            "/etc/sponsorblocktv-core-auto-update":self.pref,
            "/etc/.sponsorblocktv-core-auto-update.XXXXXX":self.d/".pref.XXXXXX",
            "/etc/openwrt_release":self.release,
        }.items(): s=s.replace(a,str(b))
        for mode in (600,700,644,755): s=s.replace(f"= 0:{mode}",f"= {os.getuid()}:{mode}")
        self.script=self.d/"manager";self.script.write_text(s)
        self.env={**os.environ,"PATH":str(self.bin)+":"+os.environ["PATH"]}
    def shell(self,name,body):
        f=self.bin/name;f.write_text(body);f.chmod(0o755)
    def run_manager(self,command):
        return subprocess.run(["sh",str(self.script),command],env=self.env,capture_output=True,text=True,timeout=10)
    def status(self):
        r=self.run_manager("status");self.assertEqual(r.returncode,0,r.stderr);return json.loads(r.stdout)
    def test_default_on_persistent_off_on(self):
        self.assertTrue(self.status()["auto_update"])
        self.assertEqual(self.run_manager("auto-off").returncode,0)
        self.assertEqual(self.pref.read_text(),"0\n")
        self.assertEqual(self.pref.stat().st_mode & 0o777,0o600)
        self.assertFalse(self.status()["auto_update"])
        self.assertEqual(self.run_manager("auto-on").returncode,0)
        self.assertTrue(self.status()["auto_update"])
    def test_invalid_pref_fails_closed(self):
        self.pref.write_text("not a value\n");self.pref.chmod(0o600)
        self.assertFalse(self.status()["auto_update"])
        self.assertEqual(self.run_manager("auto").returncode,0)
        self.assertFalse((self.d/"network-called").exists())
    def test_symlink_pref_rejected(self):
        other=self.d/"other";other.write_text("1\n");other.chmod(0o600)
        self.pref.symlink_to(other)
        self.assertFalse(self.status()["auto_update"])
        self.assertNotEqual(self.run_manager("auto-off").returncode,0)
        self.assertEqual(other.read_text(),"1\n")
    def test_disabled_apply_no_network(self):
        self.assertEqual(self.run_manager("auto-off").returncode,0)
        self.assertEqual(self.run_manager("auto-apply").returncode,0)
        self.assertFalse((self.d/"network-called").exists())
    def test_no_pending_is_noop_even_if_service_is_running_or_unknown(self):
        # No candidate exists: r5 exits before inspecting the service. A real
        # signed pending candidate's refusal is covered by external_core_contract.
        for content in ['{"sponsorblocktv":{"instances":{"instance1":{"running":true}}}}','not json','']:
            self.service.write_text(content)
            r=self.run_manager("auto-apply")
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertFalse((self.d/"network-called").exists())
        self.shell("ubus","#!/bin/sh\nexit 1\n")
        self.assertEqual(self.run_manager("auto-apply").returncode,0)
        self.assertFalse((self.d/"network-called").exists())
    def test_absent_service_no_pending_is_noop(self):
        self.assertEqual(self.run_manager("auto-apply").returncode,0)
        self.assertFalse((self.d/"network-called").exists())
    def test_pending_display_requires_valid_private_directory(self):
        self.runtime.mkdir(mode=0o700);self.core.mkdir(mode=0o700)
        releases=self.core/"releases";releases.mkdir(mode=0o700)
        pending=self.runtime/"auto-pending";pending.write_text("../outside\n");pending.chmod(0o600)
        self.assertFalse(self.status()["auto_update_waiting"])
        candidate="a"*64;pending.write_text(candidate+"\n");(releases/candidate).mkdir(mode=0o700)
        self.assertTrue(self.status()["auto_update_waiting"])
        self.assertEqual(self.run_manager("auto-off").returncode,0)
        self.assertFalse(self.status()["auto_update_waiting"])
    def test_pending_readiness_hint_is_advisory_no_download(self):
        self.assertEqual(self.run_manager("auto-pending-status").returncode,1)
        self.runtime.mkdir(mode=0o700);self.core.mkdir(mode=0o700)
        rel=self.core/"releases";rel.mkdir(mode=0o700)
        old=rel/("b"*64);old.mkdir(mode=0o700)
        new=rel/("a"*64);new.mkdir(mode=0o700)
        (self.core/"current").symlink_to("releases/"+old.name)
        pending=self.runtime/"auto-pending";pending.write_text(new.name+"\n");pending.chmod(0o600)
        self.assertEqual(self.run_manager("auto-pending-status").returncode,0) # stopped
        self.service.write_text('{"sponsorblocktv":{}}')
        self.shell("jsonfilter",'''#!/bin/sh
python3 -c 'import json,sys; v=json.load(sys.stdin).get("result",{}).get("handoff_ready_hint"); print(str(v).lower() if v is not None else "")'
''')
        for hint,expected in [(False,76),(None,2),(True,0)]:
            exe=old/"sponsorblocktv-engine"
            exe.write_text("#!/bin/sh\nprintf '%s\\n' '"+json.dumps({"ok":True,"result":{"handoff_ready_hint":hint}})+"'\n")
            exe.chmod(0o755)
            self.assertEqual(self.run_manager("auto-pending-status").returncode,expected)
        self.assertEqual(self.run_manager("auto-off").returncode,0)
        self.assertEqual(self.run_manager("auto-pending-status").returncode,1)
        self.assertFalse((self.d/"network-called").exists())
    def test_preference_lock_failure_is_not_saved(self):
        self.assertEqual(self.run_manager("auto-off").returncode,0)
        lock=self.runtime/"preference.lock"
        with lock.open("r+") as f:
            fcntl.flock(f,fcntl.LOCK_EX)
            self.assertEqual(self.run_manager("auto-on").returncode,75)
        self.assertFalse(self.status()["auto_update"])

if __name__=="__main__": unittest.main()
