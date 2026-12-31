"""Regression checks for package hook idempotence and genuine error reporting."""
import os
from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[2]
RECIPE = ROOT / "utils/sponsorblocktv/Makefile"
INIT = ROOT / "utils/sponsorblocktv/files/sponsorblocktv.init"
SH = os.environ.get("SBTV_TEST_SH") or shutil.which("sh")


@unittest.skipUnless(SH, "requires POSIX shell")
class ServiceHooks(unittest.TestCase):
    def invoke(self, script):
        return subprocess.run([SH, "-s"], input=INIT.read_text(encoding="utf-8")+"\n"+script,
                              capture_output=True, text=True, timeout=15)

    def test_already_stopped_does_not_delete(self):
        r=self.invoke("""
ubus() { printf '{}'; }
procd_kill(){ echo deleted; return 9; }
stop_service
procd_kill sponsorblocktv ''
""")
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertNotIn("deleted",r.stdout)

    def test_real_stop_remains_visible(self):
        for query in ("""printf '%s' '{"sponsorblocktv":{}}'""", "return 1"):
            r=self.invoke("ubus() { "+query+"; }\nprocd_kill(){ echo deleted; return 9; }\nstop_service\nprocd_kill sponsorblocktv ''\n")
            self.assertEqual(r.returncode,9)
            self.assertIn("deleted",r.stdout)

    def test_success_is_logged_not_stderr(self):
        r=self.invoke("""
write_fixture(){ echo 'INFO wrote 1 device' >&2; return 0; }
logger(){ echo "$*"; }
WRITE_CONFIG=write_fixture
write_runtime_config /unused
""")
        self.assertEqual(r.returncode,0)
        self.assertEqual(r.stderr,"")
        self.assertIn("INFO wrote 1 device",r.stdout)

    def test_real_config_error_not_hidden(self):
        r=self.invoke("""
write_fixture(){ echo 'ERROR invalid config' >&2; return 1; }
logger(){ echo "$*"; }
WRITE_CONFIG=write_fixture
write_runtime_config /unused
""")
        self.assertNotEqual(r.returncode,0)
        self.assertIn("ERROR invalid config",r.stderr)


class PackageHooks(unittest.TestCase):
    def test_default_openwrt_hooks_own_stop_start(self):
        s=RECIPE.read_text(encoding="utf-8")
        for block in ("postinst","prerm"):
            hook=s.split("define Package/sponsorblocktv/"+block+"\n",1)[1].split("endef",1)[0]
            self.assertNotIn("/etc/init.d/sponsorblocktv stop",hook)
            if block == "prerm":
                self.assertNotIn("/etc/init.d/sponsorblocktv start",hook)
            else:
                self.assertEqual(hook.count("PKG_UPGRADE=0 /etc/init.d/sponsorblocktv start"),1)
                self.assertIn('if ! /etc/init.d/sponsorblocktv running; then',hook)
        self.assertNotIn("define Package/sponsorblocktv/conffiles",s)
        self.assertIn("/usr/share/sponsorblocktv/default.config",s)
        self.assertIn("/lib/upgrade/keep.d/sponsorblocktv-config",s)
