"""Explicit manual selection is validated and never publishes."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))
import detect_changes
import discover_packages

PKGS = [
    {"name": "core", "path": "net/core", "local_dependencies": []},
    {"name": "frontend", "path": "luci/frontend", "local_dependencies": ["core"]},
    {"name": "translation", "path": "luci/translation", "local_dependencies": ["frontend"]},
    {"name": "independent", "path": "net/independent", "local_dependencies": []},
]


class ExplicitBuildSelectionTests(unittest.TestCase):
    def test_exact_names_dedupe_and_transitive_reverse_dependencies(self):
        result = detect_changes.resolve_explicit("core, core", PKGS)
        self.assertEqual(result["explicit_packages"], ["core"])
        self.assertEqual(result["packages"], ["core","frontend","translation"])
        self.assertFalse(result["global_change"])
        self.assertEqual(result["files"], [])

    def test_does_not_expand_upstream_dependencies_as_outputs(self):
        self.assertEqual(detect_changes.resolve_explicit("frontend", PKGS)["packages"],
                         ["frontend","translation"])

    def test_normal_diff_uses_same_reverse_closure(self):
        self.assertEqual(detect_changes.resolve(["net/core/Makefile"], PKGS)["packages"],
                         detect_changes.resolve_explicit("core", PKGS)["packages"])

    def test_empty_segments_rejected(self):
        for raw in ("", " ", ",", "core,", ",core", "core,,frontend", "core, "):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                detect_changes.resolve_explicit(raw, PKGS)

    def test_invalid_and_unknown_values_rejected(self):
        for raw in ("unknown", "core,unknown", "core;echo", "core\nfrontend",
                    "core\t", "--full", "$(core)", "core/Makefile", "core\x00", "*"*4097):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                detect_changes.resolve_explicit(raw, PKGS)

    def test_cli_rejects_full_with_explicit_selection(self):
        with tempfile.TemporaryDirectory() as temporary:
            data = Path(temporary)/"packages.json";output = Path(temporary)/"changes.json"
            data.write_text(json.dumps({"packages":PKGS}))
            proc = subprocess.run([sys.executable,"-B",str(ROOT/"ci/detect_changes.py"),
                "--packages",str(data),"--base","HEAD","--full","--select-packages=core",
                "--output",str(output)],capture_output=True,text=True)
            self.assertNotEqual(proc.returncode,0)
            self.assertIn("cannot be combined",proc.stderr)
            self.assertFalse(output.exists())

    def test_actual_universal_selection_stays_five(self):
        packages=discover_packages.discover(ROOT)
        universal=sorted(p["name"] for p in packages if p["kind"]=="universal")
        result=detect_changes.resolve_explicit(",".join(universal),packages)
        self.assertEqual(result["packages"],universal)
        self.assertEqual(len(universal),5)

    def test_workflow_explicit_mode_build_only_guard_and_safe_env(self):
        workflow=(ROOT/".github/workflows/build-packages.yml").read_text()
        self.assertIn("      build_packages:\n",workflow)
        self.assertIn('BUILD_PACKAGES: ${{ inputs.build_packages || \'\' }}',workflow)
        self.assertIn('--select-packages="$BUILD_PACKAGES"',workflow)
        self.assertIn('"$FULL_REBUILD" == true || "$PUBLISH_STABLE" == true || "$CLEANUP" == true',workflow)
        self.assertEqual(workflow.count("inputs.publish_stable == true && inputs.build_packages == ''"),2)


if __name__ == "__main__":
    unittest.main()
