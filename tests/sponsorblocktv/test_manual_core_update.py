"""Exercise the actual LuCI installer wrapper, isolated from router state."""
import os
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
INSTALLER = ROOT / "luci/luci-app-sponsorblocktv/root/usr/sbin/sponsorblocktv-install-deps"


class ManualCoreUpdate(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.d = Path(self.tmp.name)
        self.log = self.d / "calls"
        self.manager = self.d / "manager"
        self.manager.write_text(
            '#!/bin/sh\n'
            'printf "%s\\n" "$1" >> "$TEST_CALLS"\n'
            'case "$1" in\n'
            ' auto-enabled) exit "$TEST_PREF";;\n'
            ' auto-request|first-install) exit "$TEST_RC";;\n'
            ' update|check-now) exit "$TEST_RC";;\n'
            ' status) echo "{\\\"state\\\":\\\"ready\\\"}";;\n'
            ' *) exit 2;;\n'
            'esac\n'
        )
        self.manager.chmod(0o755)
        source = INSTALLER.read_text()
        for old, new in {
            "/var/run/sponsorblocktv-installer": self.d / "installer",
            "/var/run/sponsorblocktv-lifecycle.lock": self.d / "lifecycle",
            "/var/run/sponsorblocktv-uninstall": self.d / "uninstall",
            "/usr/sbin/sponsorblocktv-core": self.manager,
        }.items():
            source = source.replace(old, str(new))
        for mode in (600, 700):
            source = source.replace(f"= 0:{mode}", f"= {os.getuid()}:{mode}")
        self.installer = self.d / "wrapper"
        self.installer.write_text(source)

    def invoke(self, action="update", pref=0, result=0):
        env = dict(os.environ, TEST_CALLS=str(self.log), TEST_PREF=str(pref), TEST_RC=str(result))
        def run(cmd):
            return subprocess.run(["sh", str(self.installer), cmd], env=env,
                                  capture_output=True, text=True, timeout=5)
        start = run(action)
        self.assertEqual(start.returncode, 0, start.stderr)
        for _ in range(100):
            status = run("status").stdout.splitlines()[0]
            if not status.startswith("RUN "):
                return status, self.log.read_text().splitlines()
            time.sleep(0.02)
        self.fail("Installer did not complete")

    def test_opted_in_manual_update_uses_existing_hot_handoff(self):
        self.assertEqual(self.invoke(), ("DONE", ["auto-enabled", "auto-request"]))

    def test_deferred_is_not_failure(self):
        self.assertEqual(self.invoke(result=76), ("DEFERRED", ["auto-enabled", "auto-request"]))

    def test_busy_is_not_failure(self):
        self.assertEqual(self.invoke(result=75), ("BUSY", ["auto-enabled", "auto-request"]))

    def test_verification_failure_reports_failure(self):
        self.assertEqual(self.invoke(result=1), ("FAIL", ["auto-enabled", "auto-request", "status"]))

    def test_opt_out_is_never_changed(self):
        self.assertEqual(self.invoke(pref=1), ("DONE", ["auto-enabled", "update"]))

    def test_first_provision_does_not_consult_or_change_update_pref(self):
        self.assertEqual(self.invoke(action="first",pref=1), ("DONE", ["first-install"]))

    def test_first_provision_reports_failed_verification(self):
        self.assertEqual(self.invoke(action="first",pref=1,result=1), ("FAIL", ["first-install","status"]))

    def test_check_keeps_previous_discovery_path(self):
        self.assertEqual(self.invoke(action="check-now"), ("DONE", ["check-now"]))


if __name__ == "__main__":
    unittest.main()
