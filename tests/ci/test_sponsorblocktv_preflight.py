"""Exercise the source preflight contract without building or starting a service."""

import importlib.util
from pathlib import Path
import shutil
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "sponsorblocktv_preflight", ROOT / "ci/run_sponsorblocktv_preflight.py"
)
PREFLIGHT = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PREFLIGHT)


class SourceOnlyGateTests(unittest.TestCase):
    def test_ucode_baseline_declaration_guard(self):
        for source in ("let [a,b]=args;", "let /*c*/\n [a]=args;", "const//c\r\n {a}=args;", "for(let [x,y] in {}){}"):
            with self.subTest(source=source):
                self.assertTrue(PREFLIGHT.ucode_declaration_violations(source))
        for source in ("let a=args[0], b=args[1];", "let a=[1,2]; const o={x:1};", "outlet [x]"):
            with self.subTest(source=source):
                self.assertFalse(PREFLIGHT.ucode_declaration_violations(source))
        self.assertGreaterEqual(PREFLIGHT.ucode_declaration_gate(ROOT), 38)

    def test_explicit_inventory_fails_missing_or_unclassified(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            for name in PREFLIGHT.SOURCE | PREFLIGHT.BROWSER:
                (path / name).touch()
            source, browser = PREFLIGHT.inventory(path)
            self.assertEqual(set(source), PREFLIGHT.SOURCE)
            self.assertEqual(set(browser), PREFLIGHT.BROWSER)
            victim = path / source[0]
            victim.unlink()
            with self.assertRaisesRegex(ValueError, "missing="):
                PREFLIGHT.inventory(path)
            victim.touch()
            (path / "test_new_unclassified.cjs").touch()
            with self.assertRaisesRegex(ValueError, "unclassified="):
                PREFLIGHT.inventory(path)
            (path / "test_new_unclassified.cjs").unlink()
            (path / "nested").mkdir()
            (path / "nested/test_extra.mjs").touch()
            with self.assertRaisesRegex(ValueError, "nested/test_extra.mjs"):
                PREFLIGHT.inventory(path)

    def test_real_node_pass_failure_silent_exit_and_skip(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node is required, never skip this test")
        cases = {
            "console.log('verified PASS')": True,
            "new Promise(() => {})": False,
            "console.log('PASS'); process.exitCode = 1": False,
            "console.log('SKIPPED: dependency absent'); console.log('PASS')": False,
            "Promise.reject(new Error('late failure')); console.log('PASS')": False,
        }
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "case.cjs"
            for script, expected in cases.items():
                with self.subTest(script=script):
                    path.write_text(script, encoding="utf-8")
                    self.assertEqual(PREFLIGHT.run_suite(node, path)[0], expected)
            path.write_text("setInterval(() => {}, 1000)", encoding="utf-8")
            self.assertFalse(PREFLIGHT.run_suite(node, path, timeout=0.5)[0])


if __name__ == "__main__":
    unittest.main()

# Native shell fixture for package-maintenance interruption guard.
from test_sbtv_maintenance_gate import MaintenanceBarrier

from test_sbtv_package_parity import SponsorBlockPackageParity

from test_sbtv_parity_ci import ExactSBTVArtifactParity
