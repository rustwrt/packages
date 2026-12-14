from __future__ import annotations

import io
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ci"))

import detect_changes  # noqa: E402
import build_sdk  # noqa: E402
import discover_architectures  # noqa: E402
import discover_packages  # noqa: E402
import package_formats  # noqa: E402
import resolve_build_matrix  # noqa: E402


class PackageDiscoveryTests(unittest.TestCase):
    def test_repository_classification(self) -> None:
        packages = {item["name"]: item for item in discover_packages.discover(ROOT)}
        self.assertEqual(packages["warp"]["kind"], "universal")
        self.assertEqual(packages["luci-app-sponsorblocktv"]["kind"], "universal")
        self.assertEqual(packages["sponsorblocktv"]["kind"], "native")
        self.assertIn("sponsorblocktv", packages["luci-app-sponsorblocktv"]["local_dependencies"])

    def test_reverse_dependencies_are_affected(self) -> None:
        packages = discover_packages.discover(ROOT)
        result = detect_changes.resolve(["utils/sponsorblocktv/rust/src/main.rs"], packages)
        self.assertIn("sponsorblocktv", result["packages"])
        self.assertIn("luci-app-sponsorblocktv", result["packages"])
        self.assertIn("luci-i18n-sponsorblocktv-vi", result["packages"])
        self.assertNotIn("warp", result["packages"])


class ArchitectureTests(unittest.TestCase):
    def test_latest_patch_release_is_selected(self) -> None:
        index = '<a href="25.12.5/">25.12.5</a><a href="25.12.6/">25.12.6</a>'
        with mock.patch.object(discover_architectures, "fetch_text", return_value=index):
            self.assertEqual(discover_architectures.latest_release("https://example.test/releases", "25.12"), "25.12.6")

    def test_checksum_parser(self) -> None:
        digest = "a" * 64
        self.assertEqual(discover_architectures.checksum_for(f"{digest} *sdk.tar.zst\n", "sdk.tar.zst"), digest)

    def test_derived_track_reuses_one_sdk_inventory(self) -> None:
        sdk = {
            "sdk_id": "x86-generic", "architecture": "x86_64", "target": "x86", "subtarget": "generic",
            "sdk_url": "https://example.test/sdk.tar.zst", "sdk_sha256": "b" * 64,
        }
        config = {
            "discovery_base_url": "https://example.test/releases",
            "build_shards": 4,
            "tracks": [
                {"id": "apk-25", "series": "25.12", "manager": "apk", "format": "apk"},
                {"id": "ipk-25", "derive_from": "apk-25", "manager": "opkg", "format": "ipk"},
            ],
        }
        discovered = {"id": "apk-25", "series": "25.12", "release": "25.12.6", "manager": "apk",
                      "format": "apk", "release_url": "https://example.test/25.12.6", "sdks": [sdk]}
        with mock.patch.object(discover_architectures, "discover_track", return_value=discovered) as call:
            result = discover_architectures.discover(config)
        self.assertEqual(call.call_count, 1)
        self.assertEqual([track["id"] for track in result["tracks"]], ["apk-25", "ipk-25"])
        self.assertEqual(result["tracks"][1]["release"], "25.12.6")
        self.assertEqual(result["tracks"][1]["manager"], "opkg")
        self.assertIsNot(result["tracks"][0]["sdks"], result["tracks"][1]["sdks"])


class SdkDownloadTests(unittest.TestCase):
    class Response(io.BytesIO):
        def __init__(self, payload: bytes):
            super().__init__(payload)
            self.status = 200
            self.headers = {"Content-Length": str(len(payload)), "Content-Type": "application/octet-stream"}

    def test_valid_download_passes_without_retry(self) -> None:
        payload = b"sdk-test-payload"
        expected = hashlib.sha256(payload).hexdigest()
        with tempfile.TemporaryDirectory() as temporary:
            destination = Path(temporary) / "sdk.tar"
            with mock.patch.object(build_sdk.urllib.request, "urlopen", return_value=self.Response(payload)) as fetch:
                build_sdk.download("https://downloads.openwrt.org/releases/test/sdk.tar", destination, expected)
            self.assertEqual(destination.read_bytes(), payload)
            fetch.assert_called_once()

    def test_mismatch_uses_archive_and_keeps_verified_bytes(self) -> None:
        good = b"verified-sdk"
        expected = hashlib.sha256(good).hexdigest()
        with tempfile.TemporaryDirectory() as temporary:
            destination = Path(temporary) / "sdk.tar"
            with mock.patch.object(build_sdk.urllib.request, "urlopen", side_effect=[
                self.Response(b"bad-data"), self.Response(good),
            ]) as fetch:
                build_sdk.download("https://downloads.openwrt.org/releases/test/sdk.tar", destination, expected)
            self.assertEqual(destination.read_bytes(), good)
            self.assertEqual(fetch.call_count, 2)
            self.assertEqual(
                fetch.call_args_list[1].args[0].full_url,
                "https://archive.openwrt.org/releases/test/sdk.tar",
            )

    def test_all_mismatches_fail_and_delete_archive(self) -> None:
        expected = hashlib.sha256(b"verified-sdk").hexdigest()
        with tempfile.TemporaryDirectory() as temporary:
            destination = Path(temporary) / "sdk.tar"
            with mock.patch.object(build_sdk.urllib.request, "urlopen", side_effect=[
                self.Response(b"bad-1"), self.Response(b"bad-2"), self.Response(b"bad-3"),
            ]) as fetch:
                with self.assertRaisesRegex(RuntimeError, "failed verification after retries"):
                    build_sdk.download("https://downloads.openwrt.org/releases/test/sdk.tar", destination, expected)
            self.assertEqual(fetch.call_count, 3)
            self.assertFalse(destination.exists())


class SdkConfigurationTests(unittest.TestCase):
    def test_kconfig_disabled_boolean_syntax(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            config = Path(temporary) / ".config"
            config.write_text("CONFIG_USE_APK=y\n", encoding="utf-8")
            build_sdk.set_config(config, "CONFIG_USE_APK", "n")
            self.assertEqual(
                config.read_text(encoding="utf-8"),
                "# CONFIG_USE_APK is not set\n",
            )

    def test_disabled_config_replaces_prior_comment(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            config = Path(temporary) / ".config"
            config.write_text("# CONFIG_USE_APK is not set\n", encoding="utf-8")
            build_sdk.set_config(config, "CONFIG_USE_APK", "y")
            self.assertEqual(config.read_text(encoding="utf-8"), "CONFIG_USE_APK=y\n")


class KwrtBuildSequenceTests(unittest.TestCase):
    def test_feeds_cannot_reenable_apk_after_kwrt_selection(self) -> None:
        # Feed installation runs a Kconfig refresh, which previously silently
        # changed the requested IPK build back to the SDK's default APK.
        with tempfile.TemporaryDirectory() as temporary:
            sdk = Path(temporary) / "sdk"
            sdk.mkdir()
            (sdk / "feeds.conf.default").write_text("", encoding="utf-8")
            (sdk / ".config").write_text("CONFIG_USE_APK=y\n", encoding="utf-8")
            (sdk / "Config-build.in").write_text(
                "config USE_APK\n\tbool\n\tdefault y\n", encoding="utf-8"
            )
            (sdk / "scripts").mkdir()
            (sdk / "scripts" / "ipkg-build").write_text("", encoding="utf-8")
            events = []

            def fake_live(command, cwd, env=None):
                events.append(tuple(command))
                if command[:3] == ["./scripts/feeds", "install", "-p"]:
                    (sdk / ".config").write_text("CONFIG_USE_APK=y\n", encoding="utf-8")
                elif command == ["make", "defconfig"]:
                    # SDK rejects the synthetic recipe, but must retain IPK.
                    config = sdk / ".config"
                    config.write_text(
                        config.read_text(encoding="utf-8").replace("CONFIG_PACKAGE_sample=m\n", ""),
                        encoding="utf-8",
                    )

            entry = {
                "sdk_mode": "kwrt-opkg",
                "sdk_url": "https://example.invalid/sdk.tar",
                "sdk_sha256": "0" * 64,
                "format": "ipk",
                "packages": [{"name": "sample"}],
            }
            with mock.patch.object(build_sdk, "download"), \
                 mock.patch.object(build_sdk, "extract_sdk", return_value=sdk), \
                 mock.patch.object(build_sdk, "live", side_effect=fake_live):
                result = build_sdk.build(entry, ROOT, Path(temporary) / "result")
            self.assertEqual(result["built"], [])
            self.assertEqual(len(result["unsupported"]), 1)
            self.assertIn("# CONFIG_USE_APK is not set", (sdk / ".config").read_text(encoding="utf-8"))
            self.assertIn(("./scripts/feeds", "install", "-p", "rustwrt", "sample"), events)
            self.assertIn(("make", "defconfig"), events)


class KwrtKconfigTests(unittest.TestCase):
    def test_switches_sdk_default_without_changing_other_settings(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            sdk = Path(temporary)
            config = sdk / "Config-build.in"
            config.write_text(
                "config FOO\n\tbool\n\tdefault y\n\n"
                "config USE_APK\n\tbool\n\tdefault y\n\n"
                "config BAR\n\tbool\n\tdefault y\n",
                encoding="utf-8",
            )
            build_sdk.set_sdk_package_manager_default(sdk, False)
            self.assertEqual(config.read_text(encoding="utf-8"),
                "config FOO\n\tbool\n\tdefault y\n\n"
                "config USE_APK\n\tbool\n\tdefault n\n\n"
                "config BAR\n\tbool\n\tdefault y\n")

    def test_missing_or_duplicate_switch_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            sdk = Path(temporary)
            config = sdk / "Config-build.in"
            config.write_text("config FOO\n\tbool\n", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "0 USE_APK"):
                build_sdk.set_sdk_package_manager_default(sdk, False)
            config.write_text("config USE_APK\n\tbool\n\tdefault y\n\n" * 2, encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "2 USE_APK"):
                build_sdk.set_sdk_package_manager_default(sdk, False)


class KwrtSdkModeTests(unittest.TestCase):
    def test_kwrt_mode_selects_ipk_without_patching_sdk_makefile(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            sdk = Path(temporary)
            (sdk / "package").mkdir()
            (sdk / ".config").write_text("CONFIG_USE_APK=y\n", encoding="utf-8")
            (sdk / "Config-build.in").write_text("config USE_APK\n\tbool\n\tdefault y\n", encoding="utf-8")
            (sdk / "scripts").mkdir()
            (sdk / "scripts" / "ipkg-build").write_text("", encoding="utf-8")
            makefile = sdk / "package" / "Makefile"
            makefile.write_text("$(curdir)/compile: $(curdir)/prepare\n", encoding="utf-8")
            build_sdk.prepare_sdk_mode(sdk, {"sdk_mode": "kwrt-opkg"})
            self.assertIn("# CONFIG_USE_APK is not set", (sdk / ".config").read_text(encoding="utf-8"))
            self.assertNotIn("package/opkg/host/compile", makefile.read_text(encoding="utf-8"))


class PackageFormatTests(unittest.TestCase):
    def test_apk_metadata_is_normalized(self) -> None:
        fields = package_formats.normalize_apk_metadata({
            "packages": [{
                "name": "warp",
                "version": "0.1.0-r2",
                "arch": "noarch",
                "depends": ["ucode", "curl"],
            }]
        })
        self.assertEqual(fields["Package"], "warp")
        self.assertEqual(fields["Architecture"], "noarch")
        self.assertEqual(fields["Depends"], "ucode, curl")

    def test_apk_payload_paths_are_read_from_adb_metadata(self) -> None:
        files = package_formats.apk_payload_files({
            "paths": [{
                "name": "usr/sbin",
                "files": [{"name": "sponsorblocktv-engine", "hash": "ab"}],
            }]
        })
        self.assertEqual(files, ["usr/sbin/sponsorblocktv-engine"])


class MatrixTests(unittest.TestCase):
    def setUp(self) -> None:
        self.packages = {"schema": 1, "packages": discover_packages.discover(ROOT)}
        self.architectures = {
            "schema": 1,
            "tracks": [{
                "id": "test-25-apk", "vendor": "test", "series": "25.12", "release": "25.12.6",
                "manager": "apk", "format": "apk", "sdks": [{
                    "sdk_id": "x86-generic", "architecture": "x86_64", "target": "x86", "subtarget": "generic",
                    "sdk_url": "https://example.test/sdk.tar.zst", "sdk_sha256": "b" * 64,
                }],
            }],
        }
        self.changes = {"packages": [item["name"] for item in self.packages["packages"]], "files": [], "global_change": True}

    def test_first_plan_builds_and_second_plan_reuses(self) -> None:
        first = resolve_build_matrix.resolve(ROOT, self.packages, self.architectures, None, self.changes, False)
        self.assertTrue(first["matrix"]["include"])
        previous = {"entries": {
            key: {**value, "status": "built", "assets": [key.replace("|", "-") + ".apk"]}
            for key, value in first["expected"].items()
        }}
        second = resolve_build_matrix.resolve(ROOT, self.packages, self.architectures, previous, {"packages": [], "files": []}, False)
        self.assertEqual(second["matrix"]["include"], [])
        self.assertEqual(set(second["reused"]), set(first["expected"]))

    def test_unsupported_state_is_reused(self) -> None:
        first = resolve_build_matrix.resolve(ROOT, self.packages, self.architectures, None, self.changes, False)
        previous = {"entries": {
            key: {**value, "status": "unsupported", "assets": [], "reason": "test"}
            for key, value in first["expected"].items()
        }}
        second = resolve_build_matrix.resolve(ROOT, self.packages, self.architectures, previous, {"packages": [], "files": []}, False)
        self.assertEqual(second["matrix"]["include"], [])

    def test_sdk_entries_are_balanced_into_bounded_shards(self) -> None:
        sdks = []
        for index in range(5):
            sdks.append({
                "sdk_id": f"target-{index}", "architecture": f"arch_{index}",
                "target": "test", "subtarget": str(index),
                "sdk_url": f"https://example.test/sdk-{index}.tar.zst",
                "sdk_sha256": f"{index + 1:x}" * 64,
            })
        base = {
            "vendor": "test", "series": "25.12", "release": "25.12.6",
            "abi_family": "25.x", "sdks": sdks,
        }
        architectures = {
            "schema": 1,
            "build_shards": 3,
            "tracks": [
                {**base, "id": "apk-25", "manager": "apk", "format": "apk"},
                {**base, "id": "ipk-25", "manager": "opkg", "format": "ipk", "sdk_mode": "kwrt-opkg"},
            ],
        }
        result = resolve_build_matrix.resolve(ROOT, self.packages, architectures, None, self.changes, False)
        shards = result["matrix"]["include"]
        self.assertEqual(len(shards), 3)
        packed = [entry["id"] for shard in shards for entry in shard["entries"]]
        self.assertEqual(len(packed), result["build_entry_count"])
        self.assertEqual(len(packed), len(set(packed)))


if __name__ == "__main__":
    unittest.main()
