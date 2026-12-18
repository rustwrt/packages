"""Assert raw bytes emitted by the assembler match native OpenWrt IPKs."""
import io
import os
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ci"))
from assemble_abi import repack_ipk, write_control
from package_formats import inspect_ipk, unpack_ipk


class NativeIpkTests(unittest.TestCase):
    def test_outer_archive_control_payload_and_reproducibility(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            control = root / "control"
            data = root / "data"
            control.mkdir()
            data.mkdir()
            fields = {
                "Package": "luci-i18n-sponsorblocktv-vi", "Version": "0.2.0-r4",
                "Architecture": "all", "Depends": "luci-app-sponsorblocktv (>=0.2.0-r4)",
                "Description": "First line\r\n continued",
            }
            write_control(control / "control", fields)
            (data / "catalog.json").write_bytes(b'{"vi":true}\n')
            (data / "helper").write_bytes(b"#!/bin/sh\n")
            (control / "postinst").write_bytes(b"#!/bin/sh\n")
            data_modes = {"catalog.json": 0o666, "helper": 0o755}
            control_modes = {"control": 0o666, "postinst": 0o666}
            a = root / "a.ipk"
            b = root / "b.ipk"
            with patch.dict(os.environ, {"SOURCE_DATE_EPOCH": "12345"}):
                repack_ipk(control, data, a, control_modes=control_modes, data_modes=data_modes)
                repack_ipk(control, data, b, control_modes=control_modes, data_modes=data_modes)
            self.assertEqual(a.read_bytes(), b.read_bytes())
            self.assertTrue(a.read_bytes().startswith(b"\x1f\x8b"))
            with tarfile.open(a, "r:gz") as outer:
                self.assertEqual(outer.getnames(), ["./debian-binary", "./control.tar.gz", "./data.tar.gz"])
                self.assertEqual(outer.extractfile("./debian-binary").read(), b"2.0\n")
                self.assertTrue(all(m.uid == m.gid == 0 and m.mtime == 12345 for m in outer))
                with tarfile.open(fileobj=io.BytesIO(outer.extractfile("./control.tar.gz").read())) as inner:
                    raw_control = inner.extractfile("./control").read()
                    self.assertEqual(inner.getmember("./postinst").mode, 0o755)
                    self.assertEqual(inner.getmember("./control").mode, 0o644)
                    self.assertNotIn(b"\r", raw_control)
                    self.assertIn(b"Architecture: all\n", raw_control)
                with tarfile.open(fileobj=io.BytesIO(outer.extractfile("./data.tar.gz").read())) as inner:
                    self.assertEqual(inner.getmember("./catalog.json").mode, 0o644)
                    self.assertEqual(inner.getmember("./helper").mode, 0o755)
            self.assertEqual(inspect_ipk(a)["fields"]["Version"], "0.2.0-r4")
            _, payload = unpack_ipk(a, root / "extracted")
            self.assertEqual((payload / "catalog.json").read_bytes(), (data / "catalog.json").read_bytes())
