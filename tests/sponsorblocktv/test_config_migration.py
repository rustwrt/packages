"""Check the actual migration scripts on synthetic, isolated filesystem roots."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
FILES = ROOT / "utils/sponsorblocktv/files"
RECIPE = ROOT / "utils/sponsorblocktv/Makefile"
SH = os.environ.get("SBTV_TEST_SH") or shutil.which("sh")
USER_CONFIG = b"config sponsorblocktv 'main'\n\toption enabled '1'\nconfig device 'tv'\n\toption screen_id 'fixture'\n"

@unittest.skipUnless(SH, "requires POSIX shell")
class MigrationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.cfg = self.root / "etc/config/sponsorblocktv"
        self.saved = self.root / "etc/sponsorblocktv/.uci-upgrade-backup"
        self.template = self.root / "usr/share/sponsorblocktv/default.config"
        self.cfg.parent.mkdir(parents=True)
        self.template.parent.mkdir(parents=True)
        self.template.write_bytes((FILES / "sponsorblocktv.config").read_bytes())
        recipe = RECIPE.read_text(encoding="utf-8")
        self.pre = recipe.split("define Package/sponsorblocktv/preinst\n",1)[1].split("\nendef",1)[0].replace("$$","$")
        self.pre = self.pre.replace("/etc/",str(self.root)+"/etc/")
        assert "sync || exit 1" in self.pre
        self.pre = self.pre.replace("sync || exit 1",":")

    def backup(self):
        return subprocess.run([SH,"-s"],input=self.pre,text=True,capture_output=True,timeout=15)

    def ensure(self):
        return subprocess.run([SH,str(FILES/"sponsorblocktv-ensure-config"),str(self.root)],text=True,capture_output=True,timeout=15)

    def ok(self,result):
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(result.stderr,"")

    def test_fresh_then_idempotent(self):
        self.ok(self.backup())
        self.ok(self.ensure())
        self.assertEqual(self.cfg.read_bytes(),self.template.read_bytes())
        self.cfg.write_bytes(USER_CONFIG)
        self.ok(self.backup())
        self.ok(self.ensure())
        self.assertEqual(self.cfg.read_bytes(),USER_CONFIG)
        self.assertFalse(self.saved.exists())

    def test_legacy_prune_restores_exact_bytes(self):
        self.cfg.write_bytes(USER_CONFIG)
        self.ok(self.backup())
        self.assertEqual(self.saved.read_bytes(),USER_CONFIG)
        sidecar = self.cfg.with_name("sponsorblocktv-opkg")
        sidecar.write_bytes(b"old sidecar")
        self.cfg.unlink()  # opkg removes obsolete package-owned config
        self.ok(self.ensure())
        self.assertEqual(self.cfg.read_bytes(),USER_CONFIG)
        self.assertFalse(self.saved.exists())
        self.assertEqual(self.cfg.stat().st_mode & 0o777,0o600)
        self.assertEqual(sidecar.read_bytes(),b"old sidecar")

    def test_apk_retains_existing_config(self):
        self.cfg.write_bytes(USER_CONFIG)
        self.ok(self.backup())
        self.ok(self.ensure())
        self.assertEqual(self.cfg.read_bytes(),USER_CONFIG)
        self.assertFalse(self.saved.exists())

    def test_interrupt_retry_does_not_reset(self):
        self.cfg.write_bytes(USER_CONFIG)
        self.ok(self.backup())
        self.cfg.unlink()
        self.ok(self.backup())
        self.ok(self.ensure())
        self.assertEqual(self.cfg.read_bytes(),USER_CONFIG)

    def test_stale_backup_conflict_fails_closed(self):
        self.cfg.write_bytes(USER_CONFIG)
        self.ok(self.backup())
        self.cfg.write_bytes(USER_CONFIG+b"# newer\n")
        self.assertNotEqual(self.backup().returncode,0)
        self.assertEqual(self.saved.read_bytes(),USER_CONFIG)
        self.ok(self.ensure())
        self.assertEqual(self.cfg.read_bytes(),USER_CONFIG+b"# newer\n")
        self.assertEqual(self.saved.read_bytes(),USER_CONFIG)

    def test_symlink_refused(self):
        self.cfg.symlink_to(self.template)
        self.assertNotEqual(self.backup().returncode,0)
        self.assertNotEqual(self.ensure().returncode,0)
        self.assertTrue(self.cfg.is_symlink())
        self.assertFalse(self.saved.exists())

    def test_missing_template_fails_without_empty_config(self):
        self.template.unlink()
        self.assertNotEqual(self.ensure().returncode,0)
        self.assertFalse(self.cfg.exists())
