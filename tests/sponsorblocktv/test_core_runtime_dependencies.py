"""Guard against missing runtime tools on minimal OpenWrt firmware."""
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]


class CoreRuntimeDependencies(unittest.TestCase):
    def test_required_core_verification_tools_are_package_dependencies(self):
        recipe = (ROOT / "utils/sponsorblocktv/Makefile").read_text(encoding="utf-8")
        logical = recipe.replace(chr(92) + chr(10), " ")
        deps = re.search(r"^PKG_DEPENDS:=(.*)$", logical, re.M)
        self.assertIsNotNone(deps)
        for package in ("coreutils-od", "coreutils-timeout"):
            self.assertIn("+" + package, deps.group(1).split())
        self.assertRegex(recipe, r"(?m)^\s*DEPENDS:=\$\(PKG_DEPENDS\)$")
        self.assertRegex(recipe, r"(?m)^\s*PKGARCH:=all$")
