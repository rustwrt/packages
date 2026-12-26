"""Regressions for the WARP LuCI theme and scoped Vietnamese catalog."""
import ast
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RESOURCES = ROOT / "luci/luci-app-warp/files/www/luci-static/resources"
STATUS = RESOURCES / "view/status/warp.js"
PO = ROOT / "luci/luci-i18n-warp-vi/po/vi/warp.po"


class StatusUI(unittest.TestCase):
    def test_all_scoped_strings_have_vietnamese_translation(self):
        # These three LuCI modules pass a fixed named context for own strings.
        # The catalog must use the same context (po2lmo keys include it).
        messages = set()
        for js in RESOURCES.rglob("*.js"):
            for pattern in (r"\btr\(('(?:\\.|[^'\\])*')\)", r"\b_\(('(?:\\.|[^'\\])*'),\s*'luci-app-warp'\)"):
                messages.update(ast.literal_eval(value) for value in re.findall(pattern, js.read_text(encoding="utf-8")))
        catalog = {}
        for stanza in PO.read_text(encoding="utf-8").split("\n\n"):
            pair = re.search(r'^msgid (".*")\nmsgstr (".*")$', stanza, re.MULTILINE)
            if not pair:
                continue
            msg, translated = map(ast.literal_eval, pair.groups())
            if not msg:  # header
                continue
            if msg not in messages:
                continue  # stale/unused catalog entries are outside this regression
            self.assertIn('msgctxt "luci-app-warp"', stanza, msg)
            self.assertNotIn(msg, catalog, msg)
            self.assertTrue(translated, msg)
            catalog[msg] = translated
        self.assertGreaterEqual(len(messages), 100)
        self.assertEqual(messages - catalog.keys(), set())
        for msg in ("Account Plan", "Connection Mode", "Free"):
            self.assertNotEqual(catalog[msg], msg)

    def test_status_card_does_not_override_theme_background(self):
        status = STATUS.read_text(encoding="utf-8")
        header = re.search(r"'class': 'warp-status-header', style: '([^']+)'", status).group(1)
        self.assertIn("background:transparent", header)
        self.assertIn("color:inherit", header)
        self.assertIn("flex-wrap:wrap", header)
        for light_color in ("#f3f4f5", "#d1d5db", "#e5e7eb"):
            self.assertNotIn(light_color, status)


if __name__ == "__main__":
    unittest.main()
