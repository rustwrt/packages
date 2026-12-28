"""Ensure live RPC uses exactly one guarded readiness check."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
LIVE = ROOT / "utils/sponsorblocktv/files/sponsorblocktv.live"

class LiveRpcReadiness(unittest.TestCase):
    def test_single_check_and_fail_closed(self):
        with tempfile.TemporaryDirectory() as td:
            t = Path(td)
            ready = t / "ready"
            engine = t / "engine"
            calls = t / "calls"
            ready.write_text("#!/bin/sh\nprintf 'ready\\n' >> \"$CALLS\"\nexit \"$READY\"\n")
            engine.write_text("#!/bin/sh\nprintf '%s\\n' \"$OPENSSL_CONF\" \"$@\" >> \"$CALLS\"\nprintf '{\"ok\":true}\\n'\n")
            for p in (ready, engine):
                p.chmod(0o755)
            script = LIVE.read_text().replace("/usr/sbin/sponsorblocktv-core", str(ready)).replace("/usr/lib/sponsorblocktv-core/current/sponsorblocktv-engine", str(engine))
            for args, ready_state, expected, invoked in (
                (["list"], "0", None, []),
                (["call", "status"], "0", {"ok": True}, ["ready", "/dev/null", "rpcd", "call", "status"]),
                (["call", "status"], "1", {"devices": []}, ["ready"]),
                (["call", "control"], "1", {"error": "SponsorBlockTV Core unavailable"}, ["ready"]),
            ):
                calls.write_text("")
                r = subprocess.run(["/bin/sh", "-c", script, "live", *args], env={**os.environ, "CALLS": str(calls), "READY": ready_state}, capture_output=True, text=True, timeout=5)
                self.assertEqual(r.returncode, 0, r.stderr)
                if expected is not None:
                    self.assertEqual(json.loads(r.stdout), expected)
                else:
                    self.assertIn("status", json.loads(r.stdout))
                self.assertEqual(calls.read_text().splitlines(), invoked)
