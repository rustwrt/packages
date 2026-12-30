"""Exercise the real worker scheduling in an isolated virtual-clock shell."""
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKER = ROOT / "utils/sponsorblocktv/files/core/sponsorblocktv-auto-worker"


class OrdinaryUpdateCompletionBackoff(unittest.TestCase):
    def run_worker(self, target, duration, rc, hint=1, step=60):
        shell = os.environ.get("SBTV_TEST_SHELL") or shutil.which("sh")
        if not shell:
            self.skipTest("POSIX shell unavailable")
        with tempfile.TemporaryDirectory(prefix="sbtv-worker-clock-") as tmp:
            d = Path(tmp)
            starts, uptime = d / "starts", d / "uptime"
            uptime.write_bytes(b"0.0 0.0\n")
            q = lambda p: shlex.quote(p.as_posix())
            manager = d / "manager"
            manager.write_bytes((
                "#!/bin/sh\n"
                "measure() {\n"
                f" read -r up _ < {q(uptime)}; now=${{up%%.*}}\n"
                f" echo \"$now\" >> {q(starts)}\n"
                f" printf '%s.0 0.0\\n' \"$((now+{duration}))\" > {q(uptime)}\n"
                f" exit {rc}\n"
                "}\n"
                'case "$1" in\n'
                " first-install-needed) exit 1;;\n"
                " auto-enabled) exit 0;;\n"
                f" auto) [ {target} != auto ] || measure; exit 0;;\n"
                f" auto-pending-status) exit {hint};;\n"
                f" auto-apply) [ {target} = auto-apply ] || exit 98; measure;;\n"
                " *) exit 99;;\n"
                "esac\n"
            ).encode())
            source = WORKER.read_text()
            source = source.replace(
                "manager=/usr/sbin/sponsorblocktv-core", f"manager={q(manager)}"
            ).replace("/proc/uptime", q(uptime))
            self.assertNotIn("/usr/sbin/sponsorblocktv-core", source)
            self.assertNotIn("/proc/uptime", source)
            source = source.replace("while :; do", f"""iterations=0
sleep() {{
 if [ -f {q(starts)} ] && [ "$(wc -l < {q(starts)} | tr -d ' ')" -ge 2 ]; then exit 0; fi
 iterations=$((iterations+1)); [ "$iterations" -lt 250 ] || exit 91
 read -r up _ < {q(uptime)}; now=${{up%%.*}}
 printf '%s.0 0.0\\n' "$((now+{step}))" > {q(uptime)}
}}
while :; do""", 1)
            worker = d / "worker"
            worker.write_bytes(source.encode())
            result = subprocess.run(
                [shell, "-c", f"chmod +x {q(manager)}; sh {q(worker)}"],
                capture_output=True, text=True, timeout=90,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            times = [int(t) for t in starts.read_text().splitlines()]
            self.assertEqual(len(times), 2, times)
            return times[1] - times[0] - duration

    def test_long_auto_failure_backoff_after_completion(self):
        delay = self.run_worker("auto", duration=360, rc=1)
        self.assertGreaterEqual(delay, 300)
        self.assertLessEqual(delay, 360)

    def test_long_auto_success_does_not_recheck_immediately(self):
        delay = self.run_worker("auto", duration=1900, rc=0)
        self.assertGreaterEqual(delay, 1800)
        self.assertLessEqual(delay, 1860)

    def test_long_auto_apply_failure_backoff_after_completion(self):
        delay = self.run_worker("auto-apply", duration=360, rc=1, hint=0)
        self.assertGreaterEqual(delay, 300)
        self.assertLessEqual(delay, 360)

    def test_long_successful_legacy_apply_does_not_retry_immediately(self):
        delay = self.run_worker("auto-apply", duration=120, rc=0, hint=76, step=15)
        self.assertGreaterEqual(delay, 60)
        self.assertLessEqual(delay, 75)


if __name__ == "__main__":
    unittest.main()
