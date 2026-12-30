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
    def test_first_install_requires_proven_absence(self):
        self.assertEqual(self.run_manager("auto-off").returncode,0)
        self.assertTrue(self.status()["first_install"])
        self.assertEqual(self.run_manager("first-install-needed").returncode,0)
        # Broken current, retained metadata or an immutable release are each
        # evidence of earlier installation/repair, not fresh absence.
        for name in ("current","previous","highwater","update-history"):
            p=self.core/name
            p.symlink_to(self.d/"nonexistent")
            self.assertFalse(self.status()["first_install"])
            self.assertEqual(self.status()["state"],"update_required")
            self.assertNotEqual(self.run_manager("first-install").returncode,0)
            self.assertFalse((self.d/"network-called").exists())
            p.unlink()
        hidden=self.core/"releases"/".retained"
        hidden.mkdir(mode=0o700)
        self.assertFalse(self.status()["first_install"])
        self.assertNotEqual(self.run_manager("first-install").returncode,0)
        self.assertFalse((self.d/"network-called").exists())
        hidden.rmdir()
        self.assertTrue(self.status()["first_install"])

    def test_first_install_bounds_unresponsive_procd_query(self):
        self.assertEqual(self.run_manager("auto-off").returncode,0)
        self.shell("ubus","#!/bin/sh\nsleep 30\n")
        r=self.run_manager("first-install")
        self.assertEqual(r.returncode,76,r.stderr)
        self.assertEqual(self.status()["state"],"failed")
        self.assertFalse((self.d/"network-called").exists())
        self.assertFalse((self.core/"current").exists())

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

class FirstProvisionWorker(unittest.TestCase):
    def run_worker(self, rc, absent=True, operation_seconds=0):
        """Execute actual worker scheduling with a bounded virtual clock."""
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp)
            calls=d/"calls"; starts=d/"starts"; uptime=d/"uptime"; uptime.write_text("0.0 0.0\n")
            missing=d/"missing"
            if absent: missing.touch()
            fake=d/"manager"
            fake.write_text(
                "#!/bin/sh\n"
                f"echo \"$1\" >> '{calls}'\n"
                "case \"$1\" in\n"
                f" first-install-needed) [ -e '{missing}' ];;\n"
                f" first-install) read -r up _ < '{uptime}'; now=${{up%%.*}}; echo \"$now\" >> '{starts}'; "
                f"printf '%s.0 0.0\\n' \"$((now+{operation_seconds}))\" > '{uptime}'; "
                f"if [ {rc} = 0 ]; then rm -f '{missing}'; fi; exit {rc};;\n"
                " auto-enabled) exit 1;;\n"
                " *) exit 2;;\n"
                "esac\n"
            )
            fake.chmod(0o755)
            source=(MANAGER.parent/"sponsorblocktv-auto-worker").read_text()
            source=source.replace("/usr/sbin/sponsorblocktv-core",str(fake)).replace("/proc/uptime",str(uptime))
            # Advance 60 s per sleep and stop after 25 iterations. No real
            # clock waits or background process survives this test.
            source=source.replace("while :; do",f"""ticks=0
sleep() {{
    ticks=$((ticks+1))
    [ "$ticks" -lt 25 ] || exit 0
    read -r up _ < '{uptime}'
    now=${{up%%.*}}
    printf '%s.0 0.0\n' "$((now+60))" > '{uptime}'
}}
while :; do""",1)
            worker=d/"worker";worker.write_text(source)
            r=subprocess.run(["sh",str(worker)],capture_output=True,text=True,timeout=5)
            self.assertEqual(r.returncode,0,r.stderr)
            return calls.read_text().splitlines(), ([int(x) for x in starts.read_text().splitlines()] if starts.exists() else [])

    def test_missing_core_installs_once_with_optout(self):
        calls,_=self.run_worker(0)
        self.assertEqual(calls.count("first-install"),1)
        self.assertIn("auto-enabled",calls)
        self.assertNotIn("auto",calls)
        self.assertNotIn("auto-on",calls)

    def test_failed_first_install_is_bounded_and_does_not_fall_through_to_auto(self):
        calls,_=self.run_worker(1)
        self.assertEqual(calls.count("first-install"),3)
        self.assertNotIn("auto",calls)
        self.assertNotIn("auto-enabled",calls)

    def test_existing_core_optout_does_not_install(self):
        calls,_=self.run_worker(0,absent=False)
        self.assertNotIn("first-install",calls)
        self.assertIn("auto-enabled",calls)
        self.assertNotIn("auto",calls)

    def test_long_failed_operation_cannot_consume_retry_backoff(self):
        calls,starts=self.run_worker(1,operation_seconds=360)
        self.assertEqual(calls.count("first-install"),3)
        self.assertEqual(len(starts),3)
        self.assertTrue(all(b-a>=660 for a,b in zip(starts,starts[1:])),starts)
        self.assertNotIn("auto",calls)

if __name__=="__main__": unittest.main()
