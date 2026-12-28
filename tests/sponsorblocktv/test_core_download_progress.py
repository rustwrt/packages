"""Exercise real status shell against a private synthetic stage, never router state."""
try:
    import fcntl
except ImportError:
    fcntl=None
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[2]
SCRIPT=ROOT/"utils/sponsorblocktv/files/core/sponsorblocktv-core"

@unittest.skipUnless(fcntl, "requires POSIX file locking")
class DownloadProgress(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        d=Path(self.temp.name)
        self.root=d/"core";self.root.mkdir(mode=0o700)
        self.run=d/"run";self.run.mkdir(mode=0o700)
        self.stage=self.root/".stage.Ab12Cd";self.stage.mkdir(mode=0o700)
        self.archive=self.stage/"core.tar.gz"
        self.record=self.run/"download-progress"
        self.record.write_text(".stage.Ab12Cd 1000\n")
        (self.run/"state").write_text("downloading\n")
        (self.run/"operation").write_text("ensure\n")
        release=d/"openwrt_release";release.write_text("DISTRIB_ARCH='x86_64'\n")
        text=SCRIPT.read_text().replace("ROOT=/usr/lib/sponsorblocktv-core","ROOT="+str(self.root)).replace("RUNTIME=/var/run/sponsorblocktv-core","RUNTIME="+str(self.run)).replace("LIFECYCLE=/var/run/sponsorblocktv-lifecycle.lock","LIFECYCLE="+str(d/"lifecycle.lock")).replace("REMOVING=/var/run/sponsorblocktv-uninstall","REMOVING="+str(d/"removing")).replace("= 0:600","= "+str(os.getuid())+":600").replace("/etc/openwrt_release",str(release)).replace("= 0:700","= "+str(os.getuid())+":700")
        self.manager=d/"manager";self.manager.write_text(text)
        self.lock=(self.run/"lock").open("w")
        self.addCleanup(self.lock.close)
        fcntl.flock(self.lock,fcntl.LOCK_EX)
    def status(self):
        r=subprocess.run(["sh",str(self.manager),"status"],capture_output=True,text=True,timeout=5)
        self.assertEqual(r.returncode,0,r.stderr)
        return json.loads(r.stdout)
    def assertUnknown(self):
        r=self.status();self.assertNotIn("download_bytes",r);self.assertNotIn("download_total",r)
    def test_growing_file_actual_bytes(self):
        self.assertEqual(self.status()["download_bytes"],0)
        self.archive.write_bytes(b"x"*250)
        r=self.status();self.assertEqual((r["download_bytes"],r["download_total"]),(250,1000))
        with self.archive.open("ab") as f:f.write(b"y"*750)
        self.assertEqual(self.status()["download_bytes"],1000)
        with self.archive.open("ab") as f:f.write(b"z")
        self.assertUnknown()
    def test_stale_and_unrelated_operation(self):
        self.archive.write_bytes(b"x")
        (self.run/"operation").write_text("check\n");self.assertUnknown()
        (self.run/"operation").write_text("ensure\n")
        (self.run/"state").write_text("verifying\n");self.assertUnknown()
        (self.run/"state").write_text("downloading\n")
        fcntl.flock(self.lock,fcntl.LOCK_UN)
        self.assertEqual(self.status()["state"],"failed");self.assertUnknown()
    def test_invalid_metadata_and_symlinks(self):
        for record in ["../not-stage 1000", ".stage.Ab12Cd 0001", ".stage.Ab12Cd 67108865", ".stage.Ab12Cd 1000 extra"]:
            self.record.write_text(record+"\n");self.assertUnknown()
        self.record.write_text(".stage.Ab12Cd 1000\n")
        outside=self.root/"other";outside.write_bytes(b"secret")
        self.archive.symlink_to(outside);self.assertUnknown()
    def test_update_reports_same_progress(self):
        (self.run/"operation").write_text("update\n")
        self.archive.write_bytes(b"x"*123)
        self.assertEqual(self.status()["download_bytes"],123)

if __name__=="__main__":unittest.main()
