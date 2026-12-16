from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))

from site_release import normalized_package_name


class NativeNamingTests(unittest.TestCase):
    def test_ipk_standard_name(self):
        self.assertEqual(
            normalized_package_name({
                "package": "rustwrt-pkgmgr",
                "format": "ipk",
                "control": {"Version": "0.1.0-r19", "Architecture": "all"},
                "firmware": "25.12.6",
            }),
            "rustwrt-pkgmgr_0.1.0-r19_all_openwrt-25.12.ipk",
        )

    def test_apk_uses_the_same_field_order(self):
        self.assertEqual(
            normalized_package_name({
                "package": "sponsorblocktv",
                "format": "apk",
                "control": {"Version": "0.2.0-r2", "Architecture": "x86_64"},
                "firmware": "25.12.6",
            }),
            "sponsorblocktv_0.2.0-r2_x86_64_openwrt-25.12.apk",
        )

    def test_name_never_depends_on_checksum_or_sdk_patch(self):
        record = {
            "package": "sponsorblocktv",
            "format": "apk",
            "control": {"Version": "0.2.0-r2", "Architecture": "mipsel_24kc"},
            "firmware": "25.12.6",
        }
        self.assertEqual(
            normalized_package_name(record, "a" * 64),
            normalized_package_name(record, "b" * 64),
        )
        record["firmware"] = "25.12.7"
        self.assertEqual(
            normalized_package_name(record),
            "sponsorblocktv_0.2.0-r2_mipsel_24kc_openwrt-25.12.apk",
        )

    def test_formats_differ_only_by_extension(self):
        record = {
            "package": "luci-app-warp",
            "format": "ipk",
            "control": {"Version": "0.1.0-r2", "Architecture": "all"},
            "firmware": "25.12.6",
        }
        ipk = normalized_package_name(record)
        record["format"] = "apk"
        apk = normalized_package_name(record)
        self.assertEqual(ipk.removesuffix(".ipk"), apk.removesuffix(".apk"))


if __name__ == "__main__":
    unittest.main()
