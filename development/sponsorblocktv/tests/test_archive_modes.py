"""Exercise payload validation using the native OpenWrt IPK container layout."""
import io
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest

check_ipk = runpy.run_path(str(Path(__file__).resolve().parents[1] /
                               "scripts/check-archive-modes.py"))["check_ipk"]


class ArchiveModeTests(unittest.TestCase):
    def check_member(self, name, mode, kind, uid=0, gid=0):
        with tempfile.TemporaryDirectory() as scratch:
            compressed = io.BytesIO()
            with tarfile.open(fileobj=compressed, mode="w:gz") as data:
                entry = tarfile.TarInfo(name)
                entry.mode, entry.type, entry.uid, entry.gid = mode, kind, uid, gid
                data.addfile(entry)
            package = Path(scratch) / "test.ipk"
            with tarfile.open(package, "w:gz") as outer:
                payload = tarfile.TarInfo("./data.tar.gz")
                payload.size = compressed.tell()
                compressed.seek(0)
                outer.addfile(payload, compressed)
            check_ipk(package)

    def test_expected_permissions(self):
        for name, mode, kind in [
            ("./etc", 0o755, tarfile.DIRTYPE),
            ("./etc/sponsorblocktv/data", 0o700, tarfile.DIRTYPE),
            ("./etc/config/sponsorblocktv", 0o600, tarfile.REGTYPE),
            ("./usr/sbin/sponsorblocktv-run", 0o755, tarfile.REGTYPE),
            ("./www/style.css", 0o644, tarfile.REGTYPE),
        ]:
            with self.subTest(name=name):
                self.check_member(name, mode, kind)

    def test_unsafe_members_rejected(self):
        for args in [
            ("./etc", 0o777, tarfile.DIRTYPE),
            ("./www", 0o775, tarfile.DIRTYPE),
            ("./etc/config/sponsorblocktv", 0o644, tarfile.REGTYPE),
            ("./usr/lib/module.uc", 0o644, tarfile.REGTYPE, 1000, 0),
            ("./usr/lib/module.uc", 0o644, tarfile.REGTYPE, 0, 1000),
            ("./usr/lib/link", 0o644, tarfile.SYMTYPE),
            ("../outside", 0o644, tarfile.REGTYPE),
            ("./usr/lib/cache.pyc", 0o644, tarfile.REGTYPE),
        ]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.check_member(*args)
