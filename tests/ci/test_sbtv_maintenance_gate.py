"""Exercise actual package shell entry guards in isolated synthetic paths."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[2]
FILES=ROOT/"utils/sponsorblocktv/files"
SH=os.environ.get("SBTV_TEST_SH") or shutil.which("sh")
MARK="/etc/sponsorblocktv/maintenance.lock"

@unittest.skipUnless(SH,"POSIX shell required")
class MaintenanceBarrier(unittest.TestCase):
    def run_shell(self, text, args=(), env=None):
        return subprocess.run([SH,"-s","--",*args],input=text,text=True,capture_output=True,timeout=10,env=env)

    def test_init_boot_reload_start_refuse_marker_without_submit(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker=(Path(tmp)/"maintenance");marker.mkdir()
            text=(FILES/"sponsorblocktv.init").read_text(encoding="utf8").replace(MARK,marker.as_posix())
            for verb in ("boot","reload_service","start_service"):
                r=self.run_shell(text+"\nrunning(){ return 1; }\nconfig_load(){ echo BAD_CONFIG; return 91; }\nprocd_close_service(){ echo BAD_SUBMIT; }\n"+verb)
                self.assertNotEqual(r.returncode,0,verb)
                self.assertNotIn("BAD_CONFIG",r.stdout)
                self.assertNotIn("BAD_SUBMIT",r.stdout)

    def test_engine_refuses_durable_marker_before_runtime_access(self):
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp);marker=base/"maintenance";marker.mkdir()
            text=(FILES/"core/sponsorblocktv-engine").read_text(encoding="utf8").replace(MARK,marker.as_posix()).replace("/var/run/sponsorblocktv-core",(base/"runtime").as_posix())
            r=self.run_shell(text,["fixture"])
            self.assertEqual(r.returncode,75,r.stderr)
            self.assertFalse((base/"runtime").exists())

    def test_engine_rechecks_after_activation_wait(self):
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp);marker=base/"maintenance"
            # Test actual branch order with a synthetic successful lock waiter.
            text=(FILES/"core/sponsorblocktv-engine").read_text(encoding="utf8").replace(MARK,marker.as_posix()).replace("/var/run/sponsorblocktv-core",(base/"runtime").as_posix())
            a='flock -s -w 5 6 || exit 75'
            self.assertEqual(text.count(a),1)
            # Replace only setup through flock: simulate a marker appearing while waiting.
            start=text.index("run=");end=text.index(a)+len(a)
            text=text[:start]+"mkdir '"+marker.as_posix()+"'\n"+text[end:]
            r=self.run_shell(text,["fixture"])
            self.assertEqual(r.returncode,75,r.stderr)
            self.assertTrue(marker.is_dir())

    def test_auto_worker_and_canonical_manager_refuse_mutation(self):
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp);marker=base/"maintenance";marker.mkdir()
            worker=(FILES/"core/sponsorblocktv-auto-worker").read_text(encoding="utf8").replace(MARK,marker.as_posix())
            self.assertEqual(self.run_shell(worker).returncode,75)
            text=(FILES/"core/sponsorblocktv-core").read_text(encoding="utf8").replace(MARK,marker.as_posix())
            # Guard must reject before lifecycle lock and network/install work.
            text=text.replace("/var/run/sponsorblocktv-lifecycle.lock",(base/"lifecycle").as_posix()).replace("/var/run/sponsorblocktv-core",(base/"runtime").as_posix())
            for verb in ("ready","ensure","check","check-now","update","first-install","first-install-needed","auto","auto-request","auto-apply","auto-on","auto-off","runtime-config-apply"):
                r=self.run_shell(text,[verb]);self.assertEqual(r.returncode,75,(verb,r.stderr))
                self.assertFalse((base/"lifecycle").exists());self.assertFalse((base/"runtime").exists())

    def test_auto_init_refuses_marker_and_upgrade_remains_noop(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker=(Path(tmp)/"maintenance");marker.mkdir()
            text=(FILES/"sponsorblocktv-auto.init").read_text(encoding="utf8").replace(MARK,marker.as_posix())
            fixture="\nrunning(){ return 1; }\nprocd_open_instance(){ echo BAD_SUBMIT; }\nstart_service; service_started"
            for upgrade,rc in (("0",1),("1",0)):
                r=self.run_shell(text+fixture,env=dict(os.environ,PKG_UPGRADE=upgrade))
                self.assertEqual(r.returncode,rc,r.stderr);self.assertNotIn("BAD_SUBMIT",r.stdout)
